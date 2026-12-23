import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { base, config, putConfig, Store, uuid } from './store.mjs';
import { Client, peerFolder } from './client.mjs';
import { ProjectArchive,downloadProject } from './archive.mjs';
import {stageUpdate,applyUpdate,acknowledge} from './update.mjs';
import {authorized,folderId,permission,responder,restoreAddress} from './direct.mjs';
import { Host } from './host.mjs';
import { AppServer } from './codex.mjs';
import { request, serve, addresses, newKey, pairingCode, parsePair } from './net.mjs';
import {sampleVideo} from './video.mjs';
import { download } from './files.mjs';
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
async function installPlugin(){
  const child=fork(fileURLToPath(new URL('../scripts/install.mjs',import.meta.url)),[],{
    silent:true,windowsHide:true,execArgv:[]
  });
  child.stdout.resume();
  child.stderr.resume();
  return new Promise((resolve,reject)=>{
    child.on('error',reject);
    child.on('exit',code=>code===0?resolve(true):reject(Error('安装失败，请检查 Codex 是否已安装并可用。')));
  });
}
export class Desktop {
  constructor(home=base,event=()=>{},options={}){
    this.home=home;
    this.event=event;
    this.options=options;
    this.grants=new Set();
    this.jobs=new Map();
    this.live=new Map();
    this.pairClient=new PairClient(home,event);
  }
  get peer(){return config(this.home,'peer');}
  get active(){return this.receiver?.host.active||this.receiver?.archive.active;}
  state(){
    const previous=config(this.home,'host');
    const receiver=this.receiver;
    const direct=authorized(previous),peer=this.peer;
    const plugin=config(path.join(this.home,'lan-marketplace','plugins','lan-agent','.codex-plugin'),'plugin');
    return {
      ips:(this.options.addresses||addresses)(),root:receiver?.root||previous?.root||'',
      ip:receiver?.scope.ip||previous?.ip||'',legacy:!!previous&&!previous.scoped,hasController:!!previous?.paired,trusted:!!this.trustDevice||this.grants.size>0,
      direct,controller:previous?.controller||'',discovering:!!this.offer,
      receiving:!!receiver,write:receiver?receiver.host.write:direct&&previous.direct.write,
      peer:peer?.ip||'',peerId:peer?path.basename(peerFolder(this.home,'mirror',peer.key)):'',
      plugin:plugin?.version||'',task:this.active?.id||''
    };
  }
  approve({id,prompt,signal,archive=false}){
    if(!archive&&(this.grants.has(id)||this.trustDevice))return true;
    return new Promise(resolve=>{
      const token=randomUUID();
      const finish=choice=>{
        signal.removeEventListener('abort',abort);
        if(archive&&choice!=='once')choice='deny';
        if(choice==='session')this.grants.add(id);
        this.pending=null;
        resolve(choice==='once'||choice==='session');
        this.event('dismiss',{token});
      };
      const abort=()=>finish('deny');
      this.pending={token,finish};
      signal.addEventListener('abort',abort,{once:true});
      this.event('confirm',{token,id,prompt,archive,write:this.receiver.host.write});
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
  listenForReconnect(r){
    if(r.discovery)return;
    r.discovery=responder(r.scope,()=>{
      if(this.receiver===r)this.event('warning',{message:'地址变更检测不可用，仍可使用当前地址直连。'});
    });
  }
  setDirect(enabled){
    const r=this.receiver;
    const saved=config(this.home,'host');
    if(enabled&&(!r||!saved?.paired||saved.key!==r.scope.key||r.id!==folderId(r.root)||this.pairPending||this.pending))
      throw Error('请先在本机确认配对并检查项目目录。');
    if(saved){
      if(enabled)saved.direct=permission(saved,r.host.write,this.options.adapter);
      else delete saved.direct;
      putConfig(this.home,'host',saved);
    }
    this.grants.clear();
    this.trustDevice=enabled;
    if(r){
      r.direct=enabled;
      if(enabled)this.listenForReconnect(r);
      else {r.discovery?.close();r.discovery=null;}
    }
    return this.state();
  }
  async invite(){
    const r=this.receiver;
    if(!r||this.active||this.pending)throw Error('请先开始接收并等待当前任务结束。');
    if(config(this.home,'host')?.paired)throw Error('已有可信设备。要换电脑，请先点“重新配对”。');
    if(this.inviting)return false;
    this.offer?.close();
    this.inviting=true;
    try{
      this.offer=await advertise(r.scope.ip,({name,ip,match,signal})=>new Promise(resolve=>{
        if(this.receiver!==r||this.pending||this.active)return resolve(null);
        const token=randomUUID();
        const abort=()=>finish('deny');
        const finish=choice=>{
          signal.removeEventListener('abort',abort);
          this.pairPending=null;
          this.event('dismiss',{token});
          if(!['once','session','direct'].includes(choice)||this.receiver!==r||signal.aborted)return resolve(null);
          try{
            const saved=config(this.home,'host');
            if(saved.key!==r.scope.key||saved.paired||r.id!==folderId(r.root))throw Error('项目或配对已变化。');
            saved.paired=true;saved.controller=name;
            if(choice==='direct')saved.direct=permission(saved,r.host.write,this.options.adapter);
            putConfig(this.home,'host',saved);
          }catch{
            this.event('warning',{message:'无法保存配对，请检查项目目录和本机配置。'});
            return resolve(null);
          }
          r.direct=choice==='direct';
          this.trustDevice=r.direct||choice==='session';
          if(r.direct)this.listenForReconnect(r);
          resolve(r.scope);
        };
        this.pairPending={token,finish};
        signal.addEventListener('abort',abort,{once:true});
        this.event('pairConfirm',{name,ip,match,token,write:r.host.write});
      }),()=>{this.offer=null;this.event('inviteEnd',{});},this.options.pairOptions);
      if(this.receiver!==r)this.offer.close();
      return true;
    }finally{this.inviting=false;}
  }
  async start({folder,ip,write,rotate,share,trust,direct=false},restore=null){
    if(this.receiver||this.starting)throw Error('被控端已启动，请勿重复操作。');
    this.starting=true;
    let server,db,watcher;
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
      const automatic=!!restore||direct===true;
      const scope={ip,port:this.options.port??47661,key};
      const grants=this.grants;
      grants.clear();
      let host;
      const archive=new ProjectArchive(root,this.home,x=>this.approve(x),
        (text,done=false)=>this.event('zipActivity',{text,done}));
      server=await serve(scope,cmd=>{
        if(this.receiver?.server!==server)throw Error('本机已停止接收。');
        let unchanged=false;
        try{unchanged=folderId(root)===id;}catch{}
        if(!unchanged)throw Error('被控端项目目录已变化，请检查原项目。');
        if(cmd.op==='info')return {...host.handle(cmd),projectZip:1,busy:!!this.active,
          direct:this.receiver.direct,trusted:!!this.trustDevice};
        if((cmd.op==='ask'||cmd.op==='zipStart')&&(this.pairPending||archive.active))
          throw Error('请先处理配对或项目传输请求。');
        if(cmd.op==='zipStart'&&host.active)throw Error('请等当前任务完成再下载项目。');
        if(['zipStart','zipStatus','zipRead','zipEnd'].includes(cmd.op))return archive.handle(cmd);
        const r=host.handle(cmd);
        if(cmd.op==='ask')this.event('activity',{id:r.id,status:r.status});
        return r;
      });
      scope.port=server.address().port;
      if(this.closing)throw Error('窗口已关闭');
      db=new Store(peerFolder(this.home,'inbox',key));
      host=new Host({db,root,write:write===true,execute:this.options.execute,
        approve:x=>this.approve(x),log:detail=>this.event('activity',{detail})});
      if(share){
        watcher=new AppServer(root);
        await watcher.init();
        host.exportNative(share,await watcher.visibleHistory(root,share));
      }
      if(this.closing)throw Error('窗口已关闭');
      if(folderId(root)!==id)throw Error('项目文件夹已改变，接收未启动。');
      const saved={key,ip,root,folder:id,desktop:true,scoped:true,paired};
      if(paired)saved.controller=prev.controller;
      if(restore){
        const latest=config(this.home,'host');
        if(!authorized(latest)||latest.key!==key||latest.direct.binding!==restore.direct.binding)
          throw Error('直连授权已撤回。');
        saved.direct=restore.direct;
      }else if(automatic)saved.direct=permission(saved,host.write,this.options.adapter);
      putConfig(this.home,'host',saved);
      this.trustDevice=automatic||(trust===true&&paired);
      const state=this.receiver={scope,root,id,server,host,db,watcher,archive,direct:automatic};
      if(automatic)this.listenForReconnect(state);
      if(watcher){
        let reading=false;
        state.interval=setInterval(async()=>{
          if(reading)return;
          reading=true;
          try{
            const msgs=await watcher.visibleHistory(root,share);
            if(this.receiver===state)host.exportNative(share,msgs);
          }catch{if(this.receiver===state)this.event('warning',{message:'原生会话更新失败，请检查原生会话与项目。'});}
          finally{reading=false;}
        },10000);
      }
      return this.state();
    } catch(e){
      server?.close();server?.disconnect();
      await watcher?.close();db?.close();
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
    clearInterval(r.interval);r.discovery?.close();
    r.server.close();r.server.disconnect();
    this.grants.clear();
    await r.archive.close();
    await r.host.shutdown();
    await r.watcher?.close();
    r.db.close();
  }
  async useClient(fn){
    if(this.pairClient.socket)throw Error('正在等待新配对，暂不连接原设备。');
    const client=new Client(this.home);
    client.onPartial=(id,text)=>{if(text)this.live.set(id,text);else this.live.delete(id);};
    try {return await fn(client);} finally{client.close();}
  }
  // Only local archive handles are accepted by the desktop. No caller-supplied paths.
  folders(kind){
    if(!['inbox','mirror'].includes(kind))throw Error('未知记录类型');
    const p=path.join(this.home,kind);
    const current=kind==='inbox'?config(this.home,'host'):this.peer;
    const active=current&&peerFolder(this.home,kind,current.key);
    if(!fs.existsSync(p))return [];
    return fs.readdirSync(p,{withFileTypes:true}).filter(e=>e.isDirectory()&&/^[a-f0-9]{20}$/.test(e.name))
      .map(e=>path.join(p,e.name)).filter(d=>fs.existsSync(path.join(d,'history.sqlite')))
      .map(dir=>({dir,archive:path.basename(dir),current:dir===active}));
  }
  local(kind,archive,fn){
    const folder=this.folders(kind).find(f=>f.archive===archive);
    if(!folder)throw Error('未找到记录');
    const db=new Store(folder.dir);
    try{return fn(db,folder);}finally{db.close();}
  }
  list(kind){
    return this.folders(kind).flatMap(({archive})=>this.local(kind,archive,(db,{current})=>
      db.list().map(item=>({...item,archive,current})))).sort((a,b)=>b.updated.localeCompare(a.updated));
  }
  async handle(op,p={}){
    switch(op){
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
        if(this.receiver?.archive.active)await this.receiver.archive.close();
        else this.active?.controller.abort();
        return true;
      case 'revoke':return this.setDirect(false);
      case 'pair':{
        const peer=parsePair(p.code);
        if(this.receiver?.scope.key===peer.key)throw Error('这是本机的配对码，请使用另一台电脑的配对码。');
        const info=await request(peer,{op:'info'});
        if(info.protocol!==1)throw Error('两端的通信版本不一致。');
        putConfig(this.home,'peer',peer);
        return this.state();
      }
      case 'forget':{
        this.pairClient.cancel();
        const f=path.join(this.home,'peer.json');
        if(fs.existsSync(f))fs.unlinkSync(f);
        return this.state();
      }
      case 'install':await installPlugin();return this.state();
      case 'deepseek':{
        const {prepareDeepSeek,installDesktop}=await import('../scripts/install.mjs');
        installDesktop(this.home);
        return prepareDeepSeek(this.home);
      }
      case 'status':return this.useClient(c=>c.action('remote_status'));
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
      case 'read':return this.local(p.kind,p.archive,(db,{current})=>{
        const chat=db.read(p.id);
        if(!chat)throw Error('记录不存在。');
        return {id:chat.id,status:chat.status,updated:chat.updated,current,
          partial:current&&chat.status==='running'?(p.kind==='mirror'?this.live.get(chat.id):this.active?.id===chat.id?this.active.partial:'')||'':'',
          messages:chat.messages.map(({role,text,files,media,at})=>({role,text,at,media:media||[],files:(files||[]).map(({id,name,size})=>({id,name,size}))}))};
      });
      case 'ask':
      case 'cancelRemote':
      case 'download':{
        if(p.id){
          const item=this.folders('mirror').find(x=>x.archive===p.archive&&x.current);
          if(!item)throw Error('该会话属于此前的配对，只可在本机查看。');
        }
        return this.useClient(async c=>{
          if(op==='ask'){
            if(this.sending)throw Error('正在发送。');
            const controller=this.sending=new AbortController();
            try{
              return await c.action('remote_ask',{prompt:p.prompt,id:p.id||undefined,wait:0,
                media:p.media,originals:p.originals,sources:p.sources,signal:controller.signal,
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
    await app.handle('abortSend');
    await app.handle('cancelDownloads');
    await app.stop();
    if(app.update)await applyUpdate(app.update);
    process.exit(0);
  });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))run();
