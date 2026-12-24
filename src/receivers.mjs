import {newKey} from './net.mjs';
import {Store} from './store.mjs';
import {Host} from './host.mjs';
import {ProjectArchive} from './archive.mjs';
import {peerFolder} from './client.mjs';
import {folderId,permission,responder} from './direct.mjs';
import {primary,displayName,makeDevice,writeDevices} from './devices.mjs';

// One project per window. Each authenticated controller owns its own history,
// attachment handles and permissions. Only the project files are shared.
export class Receivers{
  constructor(app,scope,root,id,write,saved){
    Object.assign(this,{app,scope,root,id,write,saved});
    this.clients=new Map();
  }
  get activeClient(){
    return [...this.clients.values()].find(c=>c.host.active||c.archive.active);
  }
  get active(){const c=this.activeClient;return c?.host.active||c?.archive.active;}
  get records(){return [...this.clients.values()].filter(c=>!c.placeholder).map(c=>c.record);}
  get main(){return this.clients.get(primary)||this.clients.values().next().value;}
  get host(){return this.main?.host;}
  get archive(){return this.activeClient?.archive||this.main?.archive;}
  get direct(){return this.records.some(x=>x.auto);}
  get temporary(){return [...this.clients.values()].some(x=>x.temporary||x.grants.size);}
  get trusted(){return this.direct||this.temporary;}
  add(record,placeholder=false){
    const {app,root,write}=this;
    const db=new Store(peerFolder(app.home,'inbox',record.key));
    const client={record,placeholder,db,seen:0,windows:new Map(),activity:0,temporary:false,grants:new Set()};
    const approve=x=>app.approve(x,client);
    client.host=new Host({db,root,write,execute:app.options.execute,approve,
      diagnose:(name,details)=>app.log.record(name,{...details,index:this.records.indexOf(client.record)+1}),
      log:detail=>app.event('activity',{detail,device:client.record.name})});
    client.archive=new ProjectArchive(root,app.home,approve,
      (text,done=false)=>app.event('zipActivity',{text:client.record.name+' · '+text,done}));
    this.clients.set(record.id,client);
    return client;
  }
  refreshDiscovery(){
    if(!this.direct){this.discovery?.close();this.discovery=null;return;}
    if(this.discovery)return;
    this.discovery=responder(this.scope,()=>{
      if(this.app.receiver===this)this.app.event('warning',{message:'地址变更检测不可用，仍可使用当前地址直连。'});
    },()=>this.records.filter(c=>c.auto).map(c=>c.key));
  }
  save(records,rotate=false){
    const saved={...this.saved};
    if(rotate)saved.key=newKey();
    if(records.some(c=>c.auto)&&(!saved.direct||rotate)){
      const identify=saved.direct?()=>this.saved.direct.adapter:this.app.options.adapter;
      saved.direct=permission(saved,this.write,identify);
      if(saved.direct.folder!==this.id)throw Error('项目文件夹已变化，请停止接收并检查项目。');
    }
    writeDevices(this.app.home,saved,records);
    this.saved=saved;
  }
  enroll(name,ip,choice){
    if(folderId(this.root)!==this.id)throw Error('项目目录已改变。');
    const record=makeDevice(this.saved,name,ip);
    record.auto=choice==='direct';
    const before=this.records;
    const existing=this.clients.get(record.id);
    const client=existing||this.add(record);
    try{this.save([...before,record]);}
    catch(e){
      if(!existing){this.clients.delete(record.id);client.db.close();}
      throw e;
    }
    client.record=record;client.placeholder=false;client.temporary=choice==='session';
    this.refreshDiscovery();
    return {...this.scope,key:record.key,identity:record.id};
  }
  async manage(id,action){
    if(this.active||this.app.pending||this.app.pairPending)throw Error('请先结束当前任务或配对。');
    const client=this.clients.get(id);
    if(!client||client.placeholder)throw Error('没有找到已授权的操控端。');
    if(action==='remove'){
      if(this.watcher&&this.main===client)throw Error('请先停止接收，再移除正在同步原生会话的设备。');
      const remaining=this.records.filter(x=>x.id!==id);
      // Retire the original credential before the primary slot is reused.
      this.save(remaining,id===primary);
      this.clients.delete(id);
      await client.archive.close();await client.host.shutdown();client.db.close();
    }else{
      if(action!=='direct'&&action!=='confirm')throw Error('无效的授权方式。');
      if(action==='direct'&&folderId(this.root)!==this.id)throw Error('项目文件夹已变化，请重新配对。');
      const record={...client.record,auto:action==='direct'};
      this.save(this.records.map(x=>x.id===id?record:x));
      client.record=record;client.temporary=false;client.grants.clear();
    }
    if(id===primary)this.app.trustDevice=false;
    this.refreshDiscovery();
  }
  handle(cmd,identity,ip){
    const {app}=this,client=this.clients.get(identity);
    if(app.receiver!==this||!client)throw Error('本机已停止接收或配对已失效。');
    let unchanged=false;
    try{unchanged=folderId(this.root)===this.id;}catch{}
    if(!unchanged)throw Error('被控端项目目录已变化，请检查原项目。');
    const {host,archive,record}=client;
    const at=Date.now();
    if(cmd.op==='info'&&typeof cmd.window==='string'&&/^[a-f0-9-]{36}$/.test(cmd.window)){
      client.windows.delete(cmd.window);
      if(cmd.phase!=='closing'){
        if(client.windows.size>=8)client.windows.delete(client.windows.keys().next().value);
        client.windows.set(cmd.window,{at,paused:cmd.phase==='paused'});
        if(cmd.phase==='reconnect')app.log.record('inboundReconnect',{
          index:this.records.indexOf(record)+1,direct:record.auto,online:true,busy:!!this.active
        });
        client.seen=at;
      }else if(!client.windows.size)client.activity=0;
    }else client.seen=client.activity=at;
    const name=cmd.op==='info'&&typeof cmd.deviceName==='string'?displayName(cmd.deviceName):'';
    if(!client.placeholder&&(record.ip!==ip||(name&&record.name!==name))){
      if(record.ip!==ip)app.log.record('presence',{index:this.records.indexOf(record)+1,changed:!!record.ip,online:true});
      record.ip=ip;if(name)record.name=name;
      writeDevices(app.home,this.saved,this.records);
    }
    if(cmd.op==='info')return {...host.handle(cmd),projectZip:1,busy:!!this.active,
      deviceName:app.name,direct:record.auto,trusted:!!(record.auto||client.temporary)};
    if((cmd.op==='ask'||cmd.op==='zipStart')&&(app.pairPending||this.activeClient&&this.activeClient!==client))
      throw Error('被控端忙，正在处理其他操控端的请求，请稍后再试。');
    if(cmd.op==='ask'&&archive.active||cmd.op==='zipStart'&&host.active)throw Error('请先等待当前任务或传输结束。');
    if(['zipStart','zipStatus','zipRead','zipEnd'].includes(cmd.op))return archive.handle(cmd);
    const result=host.handle(cmd);
    if(cmd.op==='ask'){
      app.log.record('presence',{index:this.records.indexOf(record)+1,busy:true,online:true,direct:record.auto});
      app.event('activity',{id:result.id,status:result.status,device:record.name});
    }
    return result;
  }
  async close(){
    clearInterval(this.interval);
    this.discovery?.close();
    this.server?.close();this.server?.disconnect();
    await this.watcher?.close();
    for(const c of this.clients.values()){
      await c.archive.close();await c.host.shutdown();c.db.close();
    }
    this.clients.clear();
  }
}
