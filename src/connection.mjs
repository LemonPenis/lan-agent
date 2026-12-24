import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {transport} from './client.mjs';
import {request} from './net.mjs';
import {onlineFor} from './devices.mjs';

function issue(code,message){return Object.assign(Error(message),{code});}
function guidance(error){
  switch(error.code){
    case 'EPEERAUTH':return '配对验证失败。请核对被控端的授权列表，原配对已被移除时需重新配对。';
    case 'ECONNREFUSED':return '被控端未接受连接。请检查接收窗口和 TCP 47661。';
    case 'ETIMEDOUT':return '连接超时。请检查局域网、任务端口和被控端地址。';
    case 'EPEERSCOPE':return '被控端不支持当前项目隔离，请升级两端。';
    case 'ENETUNREACH':case 'EHOSTUNREACH':return '网络不可达。请检查两台电脑是否在同一局域网。';
    default:return '暂时无法验证连接。请检查被控端接收状态，地址有变时点“修复地址”。';
  }
}

// One monitor per desktop worker. The timer runs independently of WPF, chat
// storage, sync, uploads, the current page and the local receiver's login.
export class Connection {
  constructor(app){
    this.app=app;
    this.window=randomUUID();
    this.generation=0;
    this.reset();
  }
  reset(){
    this.generation++;
    this.key=null;
    this.paused=false;
    this.last=0;
    this.pending=null;
    this.result=null;
    this.lastError='';
  }
  snapshot(peer){
    if(!peer||peer.key!==this.key)return null;
    return {state:'checking',reason:'',...this.result,paused:this.paused};
  }
  start(interval=5000){
    if(this.timer)return;
    this.timer=setInterval(()=>this.kick(),interval);
    this.timer.unref();
    this.kick();
  }
  kick(){
    if(!this.pending&&!this.app.closing&&!this.app.pairClient.socket)
      this.probe().catch(()=>{});
  }
  pause(){
    const peer=this.app.peer;
    if(!peer||this.app.pairClient.socket)throw Error('请先完成配对。');
    this.reset();this.key=peer.key;this.paused=true;
    this.kick();
  }
  async probe(manual=false){
    const app=this.app,peer=app.peer;
    if(!peer){
      if(this.key)this.reset();
      if(!manual)return;
      throw issue('ENOTPAIRED','没有保存的配对，请先在被控端添加操控端。');
    }
    if(app.pairClient.socket)throw Error('请先完成新配对。');
    if(this.key!==peer.key){this.reset();this.key=peer.key;}
    if(!manual&&this.pending)return this.pending;
    const generation=++this.generation;
    const valid=()=>generation===this.generation&&!app.closing&&!app.pairClient.socket&&app.peer?.key===peer.key;
    const phase=manual?'reconnect':this.paused?'paused':'active';
    const started=Date.now();
    const check=async()=>{
      const cmd={op:'info',window:this.window,phase};
      let info;
      try{
        info=await transport(app.home,peer,valid)(cmd);
      }catch(error){
        // The listener may still be starting. After address discovery retry
        // the original endpoint once, and only for a manual, read-only probe.
        if(!manual||!error.beforeConnect||!valid()||error.code==='EPEERAUTH')throw error;
        await sleep(450);
        if(!valid())throw error;
        info=await request(app.peer,{...cmd,deviceName:app.name},2800);
      }
      if(!valid())throw Error('配对已变化，请重新检查。');
      if(info.protocol!==1||info.scope!=='project-files-v1')throw issue('EPEERSCOPE',guidance({code:'EPEERSCOPE'}));
      const changed=peer.ip!==app.peer.ip;
      if(this.result?.state!=='online'||changed)
        app.log.record(this.last&&!manual?'autoReconnect':'online',{online:true,direct:!!info.direct,changed,durationMs:Date.now()-started});
      this.last=Date.now();
      this.lastError='';
      if(manual)this.paused=false;
      this.result={state:'online',direct:!!info.direct,busy:!!info.busy,mode:info.mode,reason:''};
      return info;
    };
    const task=check().catch(error=>{
      if(valid()){
        const elapsed=Date.now()-this.last;
        const state=!manual&&this.last&&elapsed>=0&&elapsed<onlineFor?'retrying':'offline';
        const reason=guidance(error);
        if(this.result?.state!==state||reason!==this.lastError)
          app.log.record('heartbeat',{error,online:false,durationMs:Date.now()-started});
        this.lastError=reason;
        this.result={state,reason};
        if(manual)throw issue(error.code,reason+' 原配对和会话记录已保留。');
      }
      throw error;
    }).finally(()=>{
      if(generation===this.generation)this.pending=null;
    });
    this.pending=task;
    return task;
  }
  async leave(stop=true){
    if(stop){clearInterval(this.timer);this.timer=null;}
    const old=this.key;
    this.reset();
    const peer=this.app.peer;
    if(!peer||old!==peer.key)return;
    await Promise.race([request(peer,{op:'info',window:this.window,phase:'closing'},500).catch(()=>{}),sleep(650,undefined,{ref:false})]);
  }
}
