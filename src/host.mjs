import { randomUUID } from 'node:crypto';
import { uuid } from './store.mjs';
import { publish, readChunk } from './files.mjs';
import {validateMedia,mediaCards,receiveOriginals} from './media.mjs';
import {Pictures} from './images.mjs';
import {renderPublished} from './thumbnail.mjs';
import { runCodex,remoteModel,remoteEffort } from './codex.mjs';

const running=['confirming','uploading','running'];
export class Host {
  constructor({db,root,write=false,approve,execute=runCodex,log=()=>{},diagnose=()=>{}}) {
    Object.assign(this,{db,root,write,approve,execute,log,diagnose});
    this.pictures=new Pictures(root,write,diagnose);
    for(const {id,status} of db.list()) if(running.includes(status)){
      const chat=db.read(id);
      chat.status='interrupted';
      chat.messages.push({role:'error',text:'被控端上次运行中断，未自动重发。',at:new Date().toISOString()});
      db.commit(chat);
    }
  }
  get(id){
    const chat=this.db.read(id);
    if(!chat) throw Error('没有该远程会话');
    return chat;
  }
  handle(req){
    switch(req.op){
      case 'info':return {protocol:1,scope:'project-files-v1',media:1,imageFollowup:1,selectOriginals:1,model:remoteModel,effort:remoteEffort,mode:this.write?'workspace-write':'read-only',busy:!!this.active};
      case 'list':return this.db.list();
      case 'sync':{
        const chat=this.get(req.id);
        const since=Number.isSafeInteger(req.since)&&req.since>=0 ? req.since : 0;
        const page=[];
        let size=0;
        for (const m of chat.messages.slice(since)){
          size+=Buffer.byteLength(JSON.stringify(m));
          if(size>5_000_000 && page.length) break;
          const {original,inputFolder,...visible}=m;
          if(visible.files)visible.files=visible.files.map(({id,name,size})=>({id,name,size}));
          page.push(visible);
        }
        return {id:chat.id,title:chat.title,updated:chat.updated,rev:chat.rev,status:chat.status,
          partial:this.active?.id===chat.id?this.active.partial:'',start:since,total:chat.messages.length,messages:page};
      }
      case 'uploadStatus':
      case 'cancelUpload':
      case 'upload':{
        const job=this.active;
        if(!job||job.id!==req.id||job.requestId!==req.requestId){
          if(req.op==='uploadStatus')return {ready:false,pending:false};
          throw Error('上传已结束。');
        }
        if(req.op==='cancelUpload'){
          if(job.waiting||job.upload)job.controller.abort();
          return {};
        }
        if(req.op==='uploadStatus')return {ready:!!job.upload,pending:job.waiting};
        if(!job.upload)throw Error('尚未批准上传。');
        return job.upload(req);
      }
      case 'file':return readChunk(this.root,this.get(req.id),req.file,req.offset);
      case 'previewImage':return renderPublished(this.root,this.get(req.id),req.file);
      case 'stop':{
        const chat=this.get(req.id);
        if(this.active?.id===chat.id) this.active.controller.abort();
        return {id:chat.id,status:chat.status};
      }
      case 'ask':return this.ask(req);
      default:throw Error('不支持的操作');
    }
  }
  ask({id,requestId,prompt,create,media:raw,originals=false,saveKind=''}) {
    uuid(id);uuid(requestId);
    if(typeof prompt!=='string'||!prompt.trim()||prompt.length>32000) throw Error('消息应为 1 至 32000 个字符');
    let chat=this.db.read(id);
    const previous=chat?.messages.find(m=>m.requestId===requestId);
    if(previous){
      if(previous.text!==prompt) throw Error('重复编号对应的内容不一致');
      return {id,status:chat.status,replayed:true};
    }
    const media=validateMedia(raw,originals,saveKind);
    if(originals&&!this.write)throw Error('被控端为只读。请取消原件传输，仅发送分析画面。');
    if(this.active) throw Error('被控端忙，请稍后再发，已发送的任务可继续同步。');
    if(create && chat) throw Error('会话编号已被使用');
    if(!create&&!chat) throw Error('续聊未找到原会话，未新建');
    if(!chat) chat={id,rev:0,title:prompt.trim().slice(0,64),messages:[]};
    if(chat.origin==='native') throw Error('原生会话副本仅供查阅，请在原生项目中继续对话。');
    chat.status='confirming';
    chat.messages.push({role:'user',text:prompt,media:mediaCards(media,originals,saveKind),at:new Date().toISOString(),requestId});
    this.db.commit(chat);
    const controller=new AbortController();
    this.active={id,requestId,controller,partial:'',waiting:originals};
    this.active.job=this.run(chat,prompt,controller.signal,media,originals,saveKind).catch(e=>this.log(e.message))
      .finally(()=>{this.active=null;});
    return {id,status:chat.status};
  }
  async run(chat,prompt,signal,media,originals,saveKind){
    let images;
    const emit=(role,content,extra={})=>{
      if(role==='delta'){
        this.active.partial=(this.active.partial+content).slice(0,50000);
        return;
      }
      this.active.partial='';
      if(role==='thread') chat.threadId=uuid(content);
      else {
        let text=String(content).slice(0,500000);
        if(role==='agent'&&images?.outputs?.length){
          for(const file of images.outputs.splice(0))
            if(!text.split(/\r?\n/).some(x=>x.trim()==='LAN_FILE: '+file))text+='\nLAN_FILE: '+file;
        }
        const data=role==='agent'?publish(this.root,chat,text):{text};
        chat.messages.push({role,...data,...extra,at:new Date().toISOString()});
      }
      this.db.commit(chat);
    };
    try {
      const selected=media.filter(m=>originals&&(!saveKind||m.kind===saveKind));
      const details=media.map(m=>m.name+' · '+(m.kind==='video'?m.frames.length+' 帧':'图片')+' · '+Math.ceil(m.size/1024)+' KB · '+(selected.includes(m)?'保存原件':'仅预览')).join('\n');
      const label=originals?'将原件写入项目 LAN-Input，并发送分析画面':'仅发送预览，不保存原件。图片在本次接收期间可供同一会话追问';
      if(!await this.approve({id:chat.id,prompt:details?label+'\n'+details+'\n\n'+prompt:prompt,signal})){
        chat.status=signal.aborted?'stopped':'declined';
        emit('system',signal.aborted?'已停止':'被控端未同意本轮任务。');
        return;
      }
      signal.throwIfAborted();
      const job=this.active;
      let paths=[];
      if(originals){
        chat.status='uploading';this.db.commit(chat);
        let saved;
        try{saved=await receiveOriginals(this.root,selected,job,signal);}
        catch(error){this.diagnose('saveOriginal',{error});throw error;}
        this.diagnose('saveOriginal');
        job.waiting=false;signal.throwIfAborted();
        emit('system','已将原件保存到被控端项目\n'+saved.join('\n'),{inputFolder:saved[0].split('/')[1]});
        // Keep model attachment indices stable when only a subset was uploaded.
        paths=media.map(m=>saved[selected.indexOf(m)]);
        job.hashes=media.map(m=>job.hashes[selected.indexOf(m)]);
      }
      chat.messages.find(m=>m.requestId===job.requestId).approved=true;
      if(media.length){
        this.pictures.remember(chat,media,paths,job);
        if(media.some((m,i)=>m.kind==='image'&&!paths[i])){
          this.diagnose('previewOnly');
          emit('system','已接收图片预览，可在本次接收期间继续追问。原件未保存，抠图请在项目可写时重新添加并勾选“图片原件”。');
        }
      }
      chat.status='running';
      this.db.commit(chat);
      const index=chat.messages.length;
      const history=chat.messages.filter(m=>m.role==='agent'||(m.role==='user'&&m.approved&&m.requestId!==job.requestId))
        .map(m=>m.media?.length?{...m,text:m.text+'\n之前的附件（可用画面以本轮输入为准） '+m.media.map(x=>x.name).join('、')}:m);
      images=await this.pictures.context(chat,media,paths,job,signal);
      signal.throwIfAborted();
      await this.execute({root:this.root,write:this.write,threadId:chat.threadId,history,prompt,inputs:images.inputs,cutout:images.cutout,emit,signal});
      if(!signal.aborted&&!chat.messages.slice(index).some(m=>m.role==='agent'))
        throw Error('被控端没有返回最终回复');
      chat.status=signal.aborted?'stopped':'completed';
    } catch(e) {
      chat.status=signal.aborted?'stopped':'failed';
      this.log('任务中止 '+e.message);
      emit('error',signal.aborted?'本轮已停止':this.active.waiting?'原件未保存，请检查项目权限、文件格式和磁盘空间。':e.message?.startsWith('被控端无法启用')?e.message:'本轮执行失败，请查看被控端接收窗口。');
    } finally { this.db.commit(chat); this.log(chat.id+' '+chat.status); }
  }
  async shutdown(){
    this.active?.controller.abort();
    await this.active?.job;
    this.pictures.cache.clear();
  }
  // A locally selected native thread is read-only on the peer. Publish only user-visible text.
  exportNative(threadId, messages) {
    const existing=this.db.list().map(c=>this.db.read(c.id)).find(c=>c.origin==='native'&&c.threadId===threadId);
    const chat=existing||{id:randomUUID(),origin:'native',threadId,rev:0,messages:[]};
    const old=chat.messages;
    const previousCount=old.length;
    if(!messages.length) throw Error('未找到可供分享的消息');
    const digest=m=>JSON.stringify([m.role,m.original??m.text]);
    if(old.some((m,i)=>!messages[i]||digest(m)!==digest(messages[i]))) throw Error('历史已变更，取消增量导出');
    chat.status='native';
    chat.title='[原生] '+messages[0].text.slice(0,56);
    for(const {role,text} of messages.slice(old.length)){
      const data=role==='agent'?publish(this.root,chat,text):{text};
      chat.messages.push({role,...data,original:text,at:new Date().toISOString()});
    }
    if(chat.messages.length!==previousCount) this.db.commit(chat);
    return chat.id;
  }
}
