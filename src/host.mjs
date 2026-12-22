import { randomUUID } from 'node:crypto';
import { uuid } from './store.mjs';
import { publish, readChunk } from './files.mjs';
import { runCodex } from './codex.mjs';

const running=['confirming','running'];
export class Host {
  constructor({db,root,write=false,approve,execute=runCodex,log=()=>{}}) {
    Object.assign(this,{db,root,write,approve,execute,log});
    for(const {id,status} of db.list()) if(running.includes(status)){
      const chat=db.read(id);
      chat.status='interrupted';
      chat.messages.push({role:'error',text:'接收端上次运行中断，未自动重发。',at:new Date().toISOString()});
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
      case 'info':return {protocol:1,scope:'project-files-v1',mode:this.write?'workspace-write':'read-only',busy:!!this.active};
      case 'list':return this.db.list();
      case 'sync':{
        const chat=this.get(req.id);
        const since=Number.isSafeInteger(req.since)&&req.since>=0 ? req.since : 0;
        const page=[];
        let size=0;
        for (const m of chat.messages.slice(since)){
          size+=Buffer.byteLength(JSON.stringify(m));
          if(size>5_000_000 && page.length) break;
          const {original, ...visible}=m;
          page.push(visible);
        }
        return {id:chat.id,title:chat.title,updated:chat.updated,rev:chat.rev,status:chat.status,
          start:since,total:chat.messages.length,messages:page};
      }
      case 'file':return readChunk(this.root,this.get(req.id),req.file,req.offset);
      case 'stop':{
        const chat=this.get(req.id);
        if(this.active?.id===chat.id) this.active.controller.abort();
        return {id:chat.id,status:chat.status};
      }
      case 'ask':return this.ask(req);
      default:throw Error('不支持的操作');
    }
  }
  ask({id,requestId,prompt,create}) {
    uuid(id);uuid(requestId);
    if(typeof prompt!=='string'||!prompt.trim()||prompt.length>32000) throw Error('消息应为 1 至 32000 个字符');
    let chat=this.db.read(id);
    const previous=chat?.messages.find(m=>m.requestId===requestId);
    if(previous){
      if(previous.text!==prompt) throw Error('重复编号对应的内容不一致');
      return {id,status:chat.status,replayed:true};
    }
    if(this.active) throw Error('执行端忙，请稍后再发，已发送的任务可继续同步。');
    if(create && chat) throw Error('会话编号已被使用');
    if(!create&&!chat) throw Error('续聊未找到原会话，未新建');
    if(!chat) chat={id,rev:0,title:prompt.trim().slice(0,64),messages:[]};
    if(chat.origin==='native') throw Error('原生会话副本仅供查阅，请在原生项目中继续对话。');
    chat.status='confirming';
    chat.messages.push({role:'user',text:prompt,at:new Date().toISOString(),requestId});
    this.db.commit(chat);
    const controller=new AbortController();
    this.active={id,controller};
    this.active.job=this.run(chat,prompt,controller.signal).catch(e=>this.log(e.message))
      .finally(()=>{this.active=null;});
    return {id,status:chat.status};
  }
  async run(chat,prompt,signal){
    const emit=(role,content)=>{
      if(role==='thread') chat.threadId=uuid(content);
      else {
        const text=String(content).slice(0,500000);
        const data=role==='agent'?publish(this.root,chat,text):{text};
        chat.messages.push({role,...data,at:new Date().toISOString()});
      }
      this.db.commit(chat);
    };
    try {
      if(!await this.approve({id:chat.id,prompt,signal})){
        chat.status=signal.aborted?'stopped':'declined';
        emit('system',signal.aborted?'已停止':'执行端未同意本轮任务。');
        return;
      }
      signal.throwIfAborted();
      chat.messages.at(-1).approved=true;
      chat.status='running';
      this.db.commit(chat);
      const index=chat.messages.length;
      const history=chat.messages.slice(0,index-1).filter(m=>m.role==='agent'||(m.role==='user'&&m.approved));
      await this.execute({root:this.root,write:this.write,threadId:chat.threadId,history,prompt,emit,signal});
      if(!signal.aborted&&!chat.messages.slice(index).some(m=>m.role==='agent'))
        throw Error('执行端没有返回最终回复');
      chat.status=signal.aborted?'stopped':'completed';
    } catch(e) {
      chat.status=signal.aborted?'stopped':'failed';
      this.log('任务中止 '+e.message);
      emit('error',signal.aborted?'本轮已停止':'本轮执行失败，请查看执行端接收窗口。');
    } finally { this.db.commit(chat); this.log(chat.id+' '+chat.status); }
  }
  async shutdown(){
    this.active?.controller.abort();
    await this.active?.job;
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
