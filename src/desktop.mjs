import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { base, config, putConfig, Store, uuid } from './store.mjs';
import {Diagnostics} from './diagnostics.mjs';
import {Connection} from './connection.mjs';
import { Client, peerFolder } from './client.mjs';
import {inputDirectory} from './images.mjs';
import {previewImage} from './thumbnail.mjs';
import {downloadProject} from './archive.mjs';
import {stageUpdate,applyUpdate,acknowledge} from './update.mjs';
import {authorized,folderId,permission,restoreAddress} from './direct.mjs';
import {Receivers} from './receivers.mjs';
import {identity,displayId} from './identity.mjs';
import {devices,displayName,localName,rename,primary,presence,writeDevices} from './devices.mjs';
import { AppServer } from './codex.mjs';
import { localIP,request, serve, addresses, newKey, pairingCode, parsePair } from './net.mjs';
import {sampleVideo} from './video.mjs';
import { download,downloaded,fileInfo,imageFolder,saveImage } from './files.mjs';
import { PairClient,advertise } from './pair.mjs';

function project(input,home) {
  if(!input || !path.isAbsolute(input))throw Error('请先选择项目文件夹。');
  let root;
  try {root=fs.realpathSync.native(input);}catch{throw Error('项目文件夹不存在或无法访问。');}
  function contains(a,b) {
    const p=path.relative(a,b);
    return !path.isAbsolute(p)&&p!=='..'&&!p.startsWith('..'+path.sep);
  }
  if(!fs.statSync(root).isDirectory()||contains(root,home)||contains(home,root)||path.dirname(root)===root)
    throw Error('请选择专用的项目子文件夹，不能使用整个磁盘、用户目录或配对目录。');
  return root;
}
async function login(root) {
  const api=new AppServer(root);
  try{await api.init();await api.checkLogin();await api.checkRemoteModel();}finally{await api.close();}
}
async function installPlugin(check=false){
  const child=fork(fileURLToPath(new URL('../scripts/install.mjs',import.meta.url)),check?['check']:[],{
    silent:true,windowsHide:true,execArgv:[]
  });
  child.stdout.resume();child.stderr.resume();
  return new Promise((resolve,reject)=>{
    let reply;
    child.on('message',msg=>{reply=msg;});
    child.once('error',()=>reject(Error('无法启动插件安装器，请完整解压便携包后重试。')));
    child.once('close',code=>code===0&&reply?.result?resolve(reply.result):
      reject(Error(reply?.error||'安装器异常退出（'+code+'），请完整解压新版便携包后重试。')));
  });
}
export class Desktop {
  constructor(home=base,event=()=>{},options={}){
    this.home=home;
    this.log=new Diagnostics(home);
    this.event=(name,data)=>{
      if(name==='paired'||name==='pairFailed'||name==='warning'||name==='inviteEnd')
        this.log.record(name,{error:name==='pairFailed'?'配对失败':name==='warning'?data.message:undefined});
      if(name==='paired'){this.connection.reset();if(this.connection.timer)this.connection.kick();}
      event(name,data);
    };
    this.options=options;
    this.name=localName(home);
    this.identity=identity(home);
    this.jobs=new Map();
    this.live=new Map();
    this.pairClient=new PairClient(home,this.event);
    this.connection=new Connection(this);
  }
  get peer(){return config(this.home,'peer');}
  get active(){return this.receiver?.active;}
  state(){
    const previous=config(this.home,'host');
    const receiver=this.receiver;
    const direct=authorized(previous),peer=this.peer;
    const records=receiver?.records||devices(previous);
    const controllers=presence(records,receiver,direct);
    if(receiver)controllers.forEach((row,i)=>{
      const c=receiver.clients.get(row.id);
      if(!c||!c.seen||row.online===c.lastOnline)return;
      this.log.record(row.online?'online':'offline',{index:i+1,online:row.online,direct:row.auto,busy:row.busy});
      c.lastOnline=row.online;
    });
    const plugin=config(path.join(this.home,'lan-marketplace','plugins','lan-agent','.codex-plugin'),'plugin');
    return {
      ips:(this.options.addresses||addresses)(),root:receiver?.root||previous?.root||'',
      ip:receiver?.scope.ip||previous?.ip||'',legacy:!!previous&&!previous.scoped,hasController:!!previous?.paired,trusted:!!receiver?.trusted,temporary:!!receiver?.temporary,
      name:this.name,node:process.versions.node,peerName:peer?.name||'',controllers,connection:this.connection.snapshot(peer),pairing:!!this.pairClient.socket,
      deviceId:displayId(this.identity.device),peerDeviceId:displayId(peer?.device),
      direct,controller:previous?.controller||'',discovering:!!this.offer,
      receiving:!!receiver,write:receiver?receiver.write:direct&&previous.direct.write,
      peer:peer?.ip||'',peerId:peer?path.basename(peerFolder(this.home,'mirror',peer)):'',
      plugin:plugin?.version||'',task:this.active?.id||''
    };
  }
  approve({id,prompt,signal,archive=false},client){
    const {record,grants}=client;
    if(!archive&&(grants.has(id)||record.auto||client.temporary||(record.id===primary&&this.trustDevice)))return true;
    return new Promise(resolve=>{
      const token=randomUUID();
      const finish=choice=>{
        signal.removeEventListener('abort',abort);
        if(archive&&choice!=='once')choice='deny';
        if(choice==='session')grants.add(id);
        this.pending=null;
        resolve(choice==='once'||choice==='session');
        this.event('dismiss',{token});
      };
      const abort=()=>finish('deny');
      this.pending={token,finish};
      signal.addEventListener('abort',abort,{once:true});
      this.event('confirm',{token,id,prompt:record.name+'  ·  '+(record.ip||'已配对')+'\n\n'+prompt,archive,write:this.receiver.write});
    });
  }
  async resume(){
    const saved=config(this.home,'host');
    if(!authorized(saved))return this.state();
    const ip=restoreAddress(saved,(this.options.addresses||addresses)(),this.options.adapter);
    if(this.receiver){
      if(!this.receiver.direct||this.active||this.receiver.scope.ip===ip)return this.state();
      await this.stop();
    }
    return this.start({ip,folder:saved.root,write:saved.direct.write},saved);
  }
  async manage(id,action){
    if(this.receiver)await this.receiver.manage(id,action);
    else{
      const saved=config(this.home,'host'),all=devices(saved);
      if(!all.some(row=>row.id===id)||!['confirm','remove'].includes(action))
        throw Error('请先启动项目接收，再开启直连。');
      const remaining=action==='remove'?all.filter(row=>row.id!==id):all.map(row=>row.id===id?{...row,auto:false}:row);
      if(action==='remove'&&id===primary){
        const permit=authorized(saved);
        saved.key=newKey();
        if(permit&&remaining.some(x=>x.auto)){
          const next=permission(saved,saved.direct.write,()=>saved.direct.adapter);
          if(next.folder!==saved.direct.folder)throw Error('原项目文件夹已变化，请先关闭所有直连。');
          saved.direct=next;
        }
      }
      writeDevices(this.home,saved,remaining);
    }
    return this.state();
  }
  async setDirect(enabled){
    const list=devices(config(this.home,'host'));
    if(enabled){
      if(list.length!==1)throw Error('请选择要开启直连的操控端。');
      return this.manage(list[0].id,'direct');
    }
    this.clearTemporary();
    for(const device of list)if(device.auto)await this.manage(device.id,'confirm');
    return this.state();
  }
  clearTemporary(){
    if(this.receiver){
      for(const client of this.receiver.clients.values()){
        client.grants.clear();client.temporary=false;
      }
    }
    this.trustDevice=false;
  }
  async invite(add=false){
    const r=this.receiver;
    if(!r||this.active||this.pending)throw Error('请先开始接收并等待当前任务结束。');
    if(!add&&r.records.length)throw Error('已有可信设备。请点“添加操控端”。');
    if(this.inviting)return false;
    this.offer?.close();
    this.inviting=true;
    try{
      this.offer=await advertise(r.scope.ip,({name,ip,match,signal,multi,device})=>new Promise(resolve=>{
        if(this.receiver!==r||this.pending||this.active)return resolve(null);
        if(r.records.length&&!multi){this.event('warning',{message:'添加其他操控端要求其升级到 0.7.0。'});return resolve(null);}
        if(r.records.length>=32&&!r.recognized(device)){
          this.event('warning',{message:'当前项目最多保存 32 台操控端，请先移除不用的电脑。'});return resolve(null);
        }
        const restored=!!(r.recognized(device)||r.history(device)?.archive);
        const token=randomUUID();
        const abort=()=>finish('deny');
        const finish=choice=>{
          signal.removeEventListener('abort',abort);
          this.pairPending=null;
          this.event('dismiss',{token});
          if(!['once','session','direct'].includes(choice)||this.receiver!==r||signal.aborted)return resolve(null);
          try{resolve(r.enroll(name,ip,choice,device));}
          catch(e){
            this.event('warning',{message:'无法保存配对，请检查项目目录和本机配置。'});
            resolve(null);
          }
        };
        this.pairPending={token,finish};
        signal.addEventListener('abort',abort,{once:true});
        this.event('pairConfirm',{name,ip,match,token,write:r.write,deviceId:displayId(device),restored});
      }),()=>{this.offer=null;this.event('inviteEnd',{});},{...this.options.pairOptions,name:()=>this.name,identity:this.identity});
      if(this.receiver!==r)this.offer.close();
      return true;
    }finally{this.inviting=false;}
  }
  async start({folder,ip,write,rotate,share,trust,direct=false,device},restore=null){
    if(this.receiver||this.starting)throw Error('被控端已启动，请勿重复操作。');
    this.starting=true;
    let group;
    try{
      const root=project(folder,this.home);
      const id=folderId(root);
      if(restore&&(root!==restore.root||id!==restore.direct.folder))
        throw Error('原项目文件夹已被移动或替换，未自动接收。请重新选择并配对。');
      if(!(this.options.addresses||addresses)().includes(ip))throw Error('请从列表选择当前可用的局域网地址。');
      if(share)uuid(share);
      await (this.options.login||login)(root);
      if(this.closing)throw Error('窗口已关闭');
      const prev=config(this.home,'host');
      if(prev&&!prev.scoped&&!rotate)throw Error('需要升级旧版配对。');
      if(folderId(root)!==id)throw Error('项目文件夹已改变，请重新选择。');
      if(restore&&(!authorized(prev)||prev.key!==restore.key||prev.direct.binding!==restore.direct.binding))
        throw Error('直连授权发生变化，已停止恢复。');
      const same=!rotate&&prev?.scoped&&prev.root===root&&(!prev.folder||prev.folder===id);
      const key=same?prev.key:newKey();
      const paired=!!same&&prev.paired===true;
      if(direct&&!paired)throw Error('当前项目还没有配对，请先开始接收并完成首次配对。');
      const records=paired?devices(prev):[];
      if(direct&&!records.some(x=>x.id===(device||primary)))throw Error('请先选择已配对的操控端。');
      if(share&&records.length>1)throw Error('多台操控端时请留空原生会话编号，以免分享给错误的设备。');
      const scope={ip,port:this.options.port??47661,key};
      const saved={key,ip,root,folder:id,desktop:true,scoped:true,paired};
      if(restore)saved.direct=restore.direct;
      else if(direct)saved.direct=permission(saved,write===true,this.options.adapter);
      group=new Receivers(this,scope,root,id,write===true,saved);
      for(const record of records){
        record.auto=restore?record.auto===true:direct===true&&record.id===(device||primary);
        const c=group.add(record);
        c.temporary=trust===true&&records.length===1;
      }
      if(!records.length)group.add({id:primary,key,name:'操控端',ip:'',auto:false},true);
      group.server=await serve(scope,(...args)=>group.handle(...args),identity=>group.clients.get(identity)?.record.key,
        error=>this.log.record('incoming',{error}));
      scope.port=group.server.address().port;
      if(this.closing)throw Error('窗口已关闭');
      const host=group.host;
      if(share){
        const api=group.watcher=new AppServer(root);
        await api.init();
        host.exportNative(share,await api.visibleHistory(root,share));
      }
      if(this.closing||folderId(root)!==id)throw Error('项目文件夹已改变，接收未启动。');
      if(restore){
        const latest=config(this.home,'host');
        if(!authorized(latest)||latest.key!==key||latest.direct.binding!==restore.direct.binding||
          JSON.stringify(devices(latest))!==JSON.stringify(records))throw Error('直连授权已更改。');
      }
      writeDevices(this.home,saved,records);
      this.trustDevice=false;
      this.receiver=group;
      group.refreshDiscovery();
      const state=group,watcher=group.watcher;
      if(watcher){
        let reading=false;
        state.interval=setInterval(async()=>{
          if(reading)return;
          reading=true;
          try{
            const msgs=await watcher.visibleHistory(root,share);
            if(this.receiver===state)state.host.exportNative(share,msgs);
          }catch{if(this.receiver===state)this.event('warning',{message:'原生会话更新失败，请检查原生会话与项目。'});}
          finally{reading=false;}
        },10000);
      }
      return this.state();
    } catch(e){
      if(this.receiver===group)this.receiver=null;
      await group?.close();
      if(e.code==='EADDRINUSE')throw Error('接收端口正被占用。请先关闭旧版接收窗口，再点开始接收。');
      throw e;
    } finally {this.starting=false;}
  }
  async stop(){
    const r=this.receiver;
    if(!r)return;
    this.receiver=null;
    this.offer?.close();
    this.trustDevice=false;
    await r.close();
  }
  async useClient(fn){
    if(this.pairClient.socket)throw Error('正在等待新配对，暂不连接原设备。');
    if(this.connection.snapshot(this.peer)?.paused)throw Error('本窗口已暂时断开。请点“一键续连”。');
    const client=new Client(this.home);
    client.onPartial=(id,text)=>{if(text)this.live.set(id,text);else this.live.delete(id);};
    try {return await fn(client);} finally{client.close();}
  }
  // Only local archive handles are accepted by the desktop. No caller-supplied paths.
  folders(kind){
    if(!['inbox','mirror'].includes(kind))throw Error('未知记录类型');
    const p=path.join(this.home,kind);
    const current=kind==='inbox'?config(this.home,'host'):this.peer;
    const peers=kind==='inbox'&&current?.paired?devices(current):current?[current]:[];
    const active=peers.map(peer=>peerFolder(this.home,kind,peer));
    if(!fs.existsSync(p))return [];
    return fs.readdirSync(p,{withFileTypes:true}).filter(e=>e.isDirectory()&&/^[a-f0-9]{20}$/.test(e.name))
      .map(e=>path.join(p,e.name)).filter(d=>fs.existsSync(path.join(d,'history.sqlite')))
      .map(dir=>({dir,archive:path.basename(dir),current:active.includes(dir)}));
  }
  local(kind,archive,fn){
    const folder=this.folders(kind).find(f=>f.archive===archive);
    if(!folder)throw Error('未找到记录');
    const db=new Store(folder.dir);
    try{return fn(db,folder);}finally{db.close();}
  }
  list(kind){
    const sources=new Map(kind==='inbox'?devices(config(this.home,'host')).map(c=>[path.basename(peerFolder(this.home,kind,c)),c.name]):[]);
    // The combined rail asks for both directions. Enumerate each folder once.
    return this.folders(kind).flatMap(({dir,archive,current})=>{
      const db=new Store(dir);
      try{return db.list().map(item=>({...item,archive,current,source:sources.get(archive)||''}));}
      finally{db.close();}
    }).sort((a,b)=>b.updated.localeCompare(a.updated));
  }
  async handle(op,p={}){
    const start=Date.now();
    const index=op==='manage'?devices(config(this.home,'host')).findIndex(x=>x.id===p.id)+1:undefined;
    try{
      const result=await this.dispatch(op,p);
      if(!['network','state','read','list','sync','recordsFolder'].includes(op))
        this.log.record(op,{durationMs:Date.now()-start,index,action:p.action,direct:result?.direct});
      return result;
    }catch(error){
      this.log.record(op,{error,index,action:p.action,durationMs:Date.now()-start});
      throw error;
    }
  }
  async dispatch(op,p){
    switch(op){
      case 'export':{
        const state=this.state();
        return this.log.report({...state,peerOnline:!state.connection?undefined:state.connection.state==='online',peerDirect:state.connection?.direct,peerPaused:state.connection?.paused});
      }
      case 'pausePeer':
        if(this.sending||this.jobs.size||this.sampling)throw Error('请先完成当前发送或传输。');
        this.connection.pause();
        return this.state();
      case 'reconnect':
        await this.connection.probe(true);
        return this.state();
      case 'queueUpdate':
        if(this.update||this.receiver||this.starting||this.pairClient.socket||this.sending||this.sampling||this.jobs.size)
          throw Error('请先结束接收、配对和传输。');
        this.update=stageUpdate(process.env.LAN_AGENT_UI,this.home,p);
        return true;
      case 'updateReady':{
        const id=process.env.LAN_AGENT_RESTART_ID;
        if(!id)throw Error('没有待确认的更新。');
        delete process.env.LAN_AGENT_RESTART_ID;
        acknowledge(this.home,id);
        this.syncAfterUpdate=true;
        return true;
      }
      case 'updatePlugins':{
        if(!this.syncAfterUpdate)throw Error('没有待同步的更新。');
        this.syncAfterUpdate=false;
        const messages=[];
        if(this.state().plugin){
          try{await installPlugin();messages.push('请重启 Codex。');}
          catch{messages.push('请在插件管理中重新安装 Codex 插件。');}
        }
        if(fs.existsSync(path.join(this.home,'deepseek-bundle','package.json'))){
          try{await this.handle('deepseek');messages.push('请重启 Harness 并核对插件版本。');}
          catch{messages.push('请重新生成 DeepSeek 插件。');}
        }
        return messages.join(' ');
      }
      case 'state':return this.state();
      case 'resume':return this.resume();
      case 'network':{
        if(this.receiver){
          const r=this.receiver;
          if(!r.direct||this.active)return null;
          if((this.options.addresses||addresses)().includes(r.scope.ip))return null;
          await this.stop();
        }
        return this.resume();
      }
      case 'rename':this.name=rename(this.home,p.name);return this.state();
      case 'manage':return this.manage(p.id,p.action);
      case 'addController':return this.invite(true);
      case 'enableDirect':return this.setDirect(true);
      case 'start':return this.start(p);
      case 'stop':await this.stop();return this.state();
      case 'invite':return this.invite();
      case 'endInvite':this.offer?.close();return true;
      case 'discover':return (await this.pairClient.find()).filter(item=>item.id!==this.offer?.id);
      case 'connect':return this.pairClient.begin(p.id);
      case 'cancelPair':this.pairClient.cancel();return true;
      case 'decide':
        if(this.pairPending&&p.token===this.pairPending.token){this.pairPending.finish(p.choice);return true;}
        if(!this.pending||p.token!==this.pending.token)throw Error('这条请求已失效。');
        this.pending.finish(p.choice);return true;
      case 'cancelLocal':
        if(this.receiver?.archive?.active)await this.receiver.archive.close();
        else this.active?.controller.abort();
        return true;
      case 'clearTemporary':this.clearTemporary();return this.state();
      case 'revoke':return this.setDirect(false);
      case 'pair':{
        const peer=parsePair(p.code);
        if(this.receiver&&[...this.receiver.clients.values()].some(c=>c.record.key===peer.key))throw Error('这是本机的配对码，请使用另一台电脑的配对码。');
        const info=await request(peer,{op:'info'});
        if(info.protocol!==1)throw Error('两端的通信版本不一致。');
        putConfig(this.home,'peer',peer);
        return this.state();
      }
      case 'forget':{
        this.pairClient.cancel();
        const leaving=this.connection.leave(false).catch(()=>{});
        const f=path.join(this.home,'peer.json');
        if(fs.existsSync(f))fs.unlinkSync(f);
        await leaving;
        return this.state();
      }
      case 'diagnose':
      case 'install':{
        const result=await installPlugin(op==='diagnose');
        return {...this.state(),...result};
      }
      case 'deepseek':{
        const {prepareDeepSeek,installDesktop}=await import('../scripts/install.mjs');
        installDesktop(this.home);
        return prepareDeepSeek(this.home);
      }
      case 'repair':{
        const current=this.peer;
        if(!current||this.pairClient.socket||this.sending||this.jobs.size)throw Error('请先完成配对或当前传输。');
        if(!localIP(p.ip))throw Error('请填写被控端当前的局域网 IPv4 地址。');
        const next={...current,ip:p.ip};
        let info;
        try{info=await request(next,{op:'info',deviceName:this.name},5000);}
        catch{throw Error('无法验证该地址的被控端。请检查项目配对、接收状态和 TCP 47661，已保留原地址。');}
        if(info.protocol!==1||info.scope!=='project-files-v1'||this.peer?.key!==current.key)
          throw Error('被控端与原配对不一致，已保留原地址。');
        next.name=displayName(info.deviceName)||current.name;
        putConfig(this.home,'peer',next);
        this.connection.reset();
        if(this.connection.timer)this.connection.kick();
        return this.state();
      }
      case 'status':
        if(!this.peer)throw Object.assign(Error('请先在 LAN Agent 的“连接电脑”页面配对。'),{code:'ENOTPAIRED'});
        return this.connection.probe();
      case 'video':{
        if(this.sampling)throw Error('请等待当前视频处理完成。');
        const controller=this.sampling=new AbortController();
        try{return await sampleVideo(p.file,controller.signal);}finally{this.sampling=null;}
      }
      case 'abortSend':this.sampling?.abort();this.sending?.abort();return true;
      case 'sync':return this.useClient(async c=>{
        if(p.id){await c.sync(p.id);return true;}
        return c.syncAll();
      });
      case 'list':return this.list(p.kind);
      case 'previewImage':return previewImage(this,p);
      case 'imageFolder':
        try{return imageFolder(this.home,config(this.home,'image-folder')?.path);}catch{return '';}
      case 'saveImage':return this.local('mirror',p.archive,db=>{
        const saved=saveImage(this.home,db.dir,db.read(uuid(p.id)),p.file,p.target);
        try{putConfig(this.home,'image-folder',{path:path.dirname(saved.path)});}catch{ /* Saved even if preferences are read-only. */ }
        return saved;
      });
      case 'downloadDirectory':return this.local('mirror',p.archive,db=>{
        const chat=db.read(uuid(p.id)),file=fileInfo(chat,p.file);
        const target=downloaded(db.dir,chat.id,file);
        if(!target)throw Error('本机文件已移走，请重新打开会话。');
        return path.dirname(target);
      });
      case 'inputDirectory':return this.local('inbox',p.archive,(db,{current})=>{
        if(!current||!this.receiver)throw Error('请在当前项目接收期间查看原件。');
        const msg=db.read(uuid(p.id))?.messages.find(m=>m.role==='system'&&m.inputFolder===p.folder);
        if(!msg)throw Error('没有找到该会话的原件。');
        return inputDirectory(this.receiver.root,msg.inputFolder);
      });
      case 'read':return this.local(p.kind,p.archive,(db,{current})=>{
        const chat=db.read(p.id);
        if(!chat)throw Error('记录不存在。');
        return {id:chat.id,status:chat.status,updated:chat.updated,current,
          partial:current&&chat.status==='running'?(p.kind==='mirror'?this.live.get(chat.id):this.active?.id===chat.id&&this.receiver?.activeClient?.db.dir===db.dir?this.active.partial:'')||'':'',
          messages:chat.messages.map(({role,text,files,media,at,inputFolder})=>({role,text,at,
            inputFolder:p.kind==='inbox'&&current?inputFolder||'':'',media:media||[],
            files:(files||[]).map(f=>({id:f.id,name:f.name,size:f.size,local:p.kind==='mirror'&&!!downloaded(db.dir,chat.id,f)}))}))};
      });
      case 'ask':
      case 'cancelRemote':
      case 'download':{
        if(op==='ask'&&p.peerId!==undefined&&p.peerId!==this.state().peerId)throw Error('配对已切换，请确认被控端后再发送。');
        if(p.id){
          const item=this.folders('mirror').find(x=>x.archive===p.archive&&x.current);
          if(!item)throw Error('该会话属于此前的配对，只可在本机查看。');
        }
        return this.useClient(async c=>{
          if(op==='ask'){
            if(this.sending)throw Error('正在发送。');
            const controller=this.sending=new AbortController();
            try{
              if(p.media?.length)this.log.record(p.originals?'sendOriginal':'sendPreview');
              return await c.action('remote_ask',{prompt:p.prompt,id:p.id||undefined,wait:0,
                media:p.media,originals:p.originals,saveKind:p.saveKind,sources:p.sources,signal:controller.signal,
                progress:(bytes,size,waiting)=>this.event('upload',{bytes,size,waiting})});
            }finally{this.sending=null;}
          }
          if(op==='cancelRemote')return c.action('remote_stop',{id:p.id});
          if(this.jobs.has(p.file))throw Error('文件正在下载。');
          const controller=new AbortController();
          this.jobs.set(p.file,controller);
          try{
            const chat=await c.sync(p.id);
            let last=0;
            return await download(c.db.dir,chat,p.file,cmd=>{
              if(controller.signal.aborted)throw Error('已暂停下载，稍后可以继续。');
              return c.request(cmd);
            },(bytes,size)=>{
              if(Date.now()-last>250||bytes===size){
                last=Date.now();this.event('transfer',{bytes,size});
              }
            });
          }finally{this.jobs.delete(p.file);}
        });
      }
      case 'projectZip':return this.useClient(async c=>{
        const controller=new AbortController();
        if(this.jobs.size)throw Error('请等待当前下载结束。');
        this.jobs.set('zip',controller);
        try{return await downloadProject(c.request,p.target,controller.signal,
          (phase,bytes,size)=>this.event('zipProgress',{phase,bytes,size}));}
        finally{this.jobs.delete('zip');}
      });
      case 'cancelDownloads':for(const j of this.jobs.values())j.abort();return true;
      case 'recordsFolder':{
        const dir=path.join(this.home,p.kind==='inbox'?'inbox':'mirror');
        fs.mkdirSync(dir,{recursive:true});return dir;
      }
      default:throw Error('不支持此操作。');
    }
  }
}
function run(){
  const send=obj=>process.stdout.write(JSON.stringify(obj)+'\n');
  const app=new Desktop(base,(event,data)=>send({event,data}));
  app.log.record('startup');
  app.connection.start();
  const input=createInterface({input:process.stdin});
  input.on('line',async line=>{
    let id;
    try {
      const msg=JSON.parse(line);id=msg.id;
      const data=await app.handle(msg.op,msg.args);
      send({id,data});
    } catch(e) {
      const message=String(e.message).replace(/LA1:\S+/g,'[已隐藏]').slice(0,450);
      send({id,error:message});
    }
  });
  input.on('close',async()=>{
    app.closing=true;
    app.log.record('shutdown');
    const leaving=app.connection.leave().catch(()=>{});
    await app.handle('abortSend');
    await app.handle('cancelDownloads');
    await Promise.all([leaving,app.stop()]);
    if(app.update)await applyUpdate(app.update);
    process.exit(0);
  });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))run();
