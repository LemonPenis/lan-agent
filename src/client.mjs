import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store, config, uuid, putConfig } from './store.mjs';
import {localName,displayName} from './devices.mjs';
import {acceptReceiver,archiveId,identity} from './identity.mjs';
import {locate} from './direct.mjs';
import { request } from './net.mjs';
import {validateMedia,sendOriginals} from './media.mjs';
import { download } from './files.mjs';

export function peerFolder(home,role,peer){
  return join(home,role,archiveId(peer));
}
// Shared by the window heartbeat and the normal chat client. A status probe
// must not open the local chat database or depend on its availability.
export function transport(home,peer,valid=()=>true){
  // An already authenticated 0.7.2 pairing can adopt both profile identities
  // during a normal status check, without moving its database or downloads.
  let local;
  const infoCommand=()=>{
    const cmd={op:'info',deviceName:localName(home)};
    if(!peer.device){
      local??=identity(home);
      cmd.proof=local.prove('controller',['upgrade',peer.key]);
    }
    return cmd;
  };
  const remember=({proof,tag,...info})=>{
    const name=displayName(info.deviceName);
    const current=config(home,'peer');
    if(valid()&&current?.key===peer.key){
      const upgrade=local&&!current.device&&proof!==undefined;
      if(upgrade)acceptReceiver(home,local,current,{proof,tag},['upgrade',peer.key],true);
      if(upgrade||name&&current.name!==name)putConfig(home,'peer',{...current,name:name||current.name});
    }
    return info;
  };
  return async cmd=>{
    // Never replay a task, upload or approval after a transport error.
    if(!['info','list','sync'].includes(cmd.op))return request(peer,cmd);
    const probe=()=>({...infoCommand(),...(cmd.op==='info'?cmd:{})});
    try{return cmd.op==='info'?remember(await request(peer,probe(),2800)):await request(peer,cmd,2800);}
    catch(error){
      if(!error.beforeConnect||!valid())throw error;
      const found=await locate(peer);
      if(!found||!valid())throw error;
      found.identity=peer.identity;
      const info=await request(found,probe(),2800);
      const current=config(home,'peer');
      if(!valid()||current?.key!==peer.key||info.direct!==true||info.scope!=='project-files-v1'||info.protocol!==1)throw error;
      if(current.ip===peer.ip&&current.port===peer.port)putConfig(home,'peer',{...current,ip:found.ip});
      peer=found;
      return cmd.op==='info'?remember(info):request(peer,cmd);
    }
  };
}

export class Client {
  constructor(home,peer=config(home,'peer')){
    if(!peer) throw Error('请先在 LAN Agent 的“连接电脑”页面配对。');
    this.db=new Store(peerFolder(home,'mirror',peer));
    this.request=transport(home,peer);
  }
  close(){this.db.close();}
  async sync(id) {
    const cache=this.db.read(uuid(id));
    const messages=cache?.messages.slice()||[];
    let result;
    do {
      result=await this.request({op:'sync',id,since:messages.length});
      if(result.id!==id||result.start!==messages.length||result.total<messages.length||
        !Number.isSafeInteger(result.rev)||!Number.isSafeInteger(result.total)||
        (!result.messages.length && messages.length!==result.total)) throw Error('同步记录不连续');
      messages.push(...result.messages);
    } while(messages.length<result.total);
    if(messages.length!==result.total) throw Error('同步条数错误');
    const {title,status,updated,rev}=result;
    const chat=this.db.mirror({id,title,status,updated,rev,messages});
    if(this.onPartial)this.onPartial(id,typeof result.partial==='string'?result.partial.slice(0,50000):'');
    return chat;
  }
  summary(chat,limit=6){
    const msgs=chat.messages.slice(-limit);
    return {id:chat.id,status:chat.status,total:chat.messages.length,mirror:this.db.transcript(chat.id),
      messages:msgs.map(({role,text,files,media,at})=>({role,text,at,media:media?.map(({name,size,kind,count})=>({name,size,kind,count})),files:files?.map(({id,name,size})=>({id,name,size}))}))};
  }
  async action(tool,args={}){
    switch(tool){
      case 'remote_status':return this.request({op:'info'});
      case 'remote_list':return args.offline?this.db.list():this.request({op:'list'});
      case 'remote_history':{
        const chat=this.db.read(args.id);
        if(!chat) throw Error('未在本机同步此会话');
        return this.summary(chat,Math.min(Math.max(Number(args.limit)||10,1),50));
      }
      case 'remote_ask':{
        const info=await this.request({op:'info'});
        if(info.protocol!==1||info.scope!=='project-files-v1')throw Error('被控端未提供项目文件隔离。请将被控端升级到 0.4.0 或更高版本，消息未发送。');
        if(info.model!=='gpt-6.3-astra'||info.effort!=='xhigh')
          throw Error('被控端未确认 GPT-6.3 Astra · 极高。请更新到 0.4.0 并启动新版接收窗口。');
        const originals=args.originals??false;
        const saveKind=args.saveKind??'';
        const media=validateMedia(args.media,originals,saveKind);
        if(saveKind&&info.selectOriginals!==1)throw Error('被控端版本较旧，请分开发送图片和视频，或升级被控端。');
        if(media.length&&info.media!==1)throw Error('被控端不支持媒体，请在两端使用 0.4.0 或更新版本。');
        if(originals&&info.mode!=='workspace-write')throw Error('被控端是只读模式。取消勾选图片和视频原件后可直接分析画面。');
        const requestId=uuid(args.requestId??randomUUID());
        const id=uuid(args.id??requestId);
        try {
          const state=await this.request({op:'ask',prompt:args.prompt,create:!args.id,id,requestId,media,originals,saveKind});
          if(originals&&!state.replayed){
            const selected=media.flatMap((m,i)=>!saveKind||m.kind===saveKind?[i]:[]);
            await sendOriginals(this.request,id,requestId,selected.map(i=>media[i]),selected.map(i=>args.sources[i]),args.signal,args.progress);
          }
        } catch(e){throw Error(e.message+' 请先核对会话 '+id+'，不要重复下发。请求号 '+requestId);}
        return this.wait(id,args.wait);
      }
      case 'remote_sync':return this.wait(uuid(args.id),args.wait??0);
      case 'remote_stop':return this.request({op:'stop',id:uuid(args.id)});
      case 'remote_download':{
        const chat=await this.sync(args.id);
        return download(this.db.dir,chat,uuid(args.file),this.request);
      }
      default:throw Error('未知操作');
    }
  }
  async wait(id,wait=15) {
    const until=Date.now()+Math.min(30,Math.max(0,Number(wait)||0))*1000;
    try {
      let chat=await this.sync(id);
      while(['confirming','uploading','running'].includes(chat.status) && Date.now()<until){
        await sleep(650);
        chat=await this.sync(id);
      }
      return this.summary(chat);
    } catch(e){throw Error('已发送或查阅 '+id+'，同步暂时失败。请用 remote_sync 恢复，不要重发。'+e.message);}
  }
  async syncAll(){
    const results=[];
    for(const {id,updated,status} of await this.action('remote_list')){
      const prior=this.db.read(id);
      if(status!=='running'&&prior?.updated===updated && prior.status===status){
        results.push({id,status,count:prior.messages.length});
        continue;
      }
      const chat=await this.sync(id);
      results.push({id,status:chat.status,count:chat.messages.length});
    }
    return results;
  }
}
