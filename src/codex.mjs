import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { uuid } from './store.mjs';
import { codexPath } from './binary.mjs';
import {cutoutSpec} from './images.mjs';
import { projectTool,specs } from './project.mjs';

export const remoteModel='gpt-6.3-astra',remoteEffort='xhigh';
const rules=[
  '你在收到本机用户授权的远程项目中工作。仅处理本项目内的任务，不转发给其他设备。',
  '不要读取项目外的私人资料和凭据，不要调用远程代理插件，不要自行对外发送内容。',
  '需要交付的文件放到当前项目的 LAN-Output 子目录。',
  '抠图时优先使用 project_cutout 按主体轮廓生成透明 PNG。若没有该工具或执行失败，说明原因，绝不把文本伪装为图片或声称已保存。图像轮廓无法补画遮挡区域。',
  '只对本次要交付的文件，在最终答复末尾每行写 LAN_FILE: LAN-Output/文件名，使用实际相对路径，不加引号或反引号。'
].join('\n');

export class AppServer {
  constructor(root,options={}) {
    this.seq=0;
    this.pending=new Map();
    this.child=spawn(options.binary||codexPath(),['app-server','--stdio'],{
      shell:false, windowsHide:true,cwd:root,env:options.env||process.env,stdio:['pipe','pipe','pipe']
    });
    this.child.stderr.resume();
    this.child.stdin.on('error',()=>{});
    this.child.on('error',()=>this.fail(Error('未能启动 Codex CLI，请先检查 codex --version')));
    this.child.on('exit',()=>this.fail(Error('Codex 进程已退出')));
    const reader=createInterface({input:this.child.stdout});
    reader.on('line',line=>{
      try { this.receive(JSON.parse(line)); } catch(e) { this.fail(e); }
    });
  }
  fail(err) {
    this.dead=err;
    for(const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.onFail?.(err);
  }
  receive(msg) {
    if(msg.method && msg.id!=null) {
      if(msg.method==='item/tool/call'&&this.projectCall){
        this.toolResult(msg).catch(e=>this.fail(e));
        return;
      }
      // This bridge never grants extra permissions or auto-answers interactive prompts.
      if(msg.method.endsWith('/requestApproval') && !msg.method.includes('/permissions/'))
        this.send({id:msg.id,result:{decision:'decline'}});
      else this.send({id:msg.id,error:{code:-32601,message:'Requires local approval on the host'}});
      this.onBlock?.();
    } else if(msg.id!=null) {
      const call=this.pending.get(msg.id);
      if(!call) return;
      this.pending.delete(msg.id);
      if(msg.error) call.reject(Error(msg.error.message));
      else call.resolve(msg.result);
    } else this.onEvent?.(msg.method,msg.params);
  }
  async toolResult(msg){
    let text,success=true;
    try{text=await this.projectCall(msg.params);}
    catch{
      success=false;
      text=msg.params.tool==='project_cutout'?'未能生成图片，请核对编号、原件和轮廓。':'操作被拒绝。仅支持已授权的项目文件和工具。';
    }
    this.send({id:msg.id,result:{success,contentItems:[{type:'inputText',text}]}});
  }
  send(obj){ this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\n'); }
  call(method,params={}) {
    if(this.dead) return Promise.reject(this.dead);
    return new Promise((resolve,reject)=>{
      const id=++this.seq;
      const timeout=setTimeout(()=>{this.pending.delete(id);reject(Error('Codex 响应超时 '+method));},60000);
      this.pending.set(id,{resolve:r=>{clearTimeout(timeout);resolve(r);},reject:e=>{clearTimeout(timeout);reject(e);}});
      this.send({id,method,params});
    });
  }
  async init(){
    await this.call('initialize',{clientInfo:{name:'lan_agent',version:'0.7.2'},capabilities:{experimentalApi:true}});
    this.send({method:'initialized'});
  }
  async checkLogin(){
    const {account}=await this.call('account/read',{refreshToken:false});
    if(account?.type!=='chatgpt') throw Error('请在被控端通过 ChatGPT 登录 Codex CLI。为避免意外计费，不使用 API Key。');
    return 'chatgpt';
  }
  async checkRemoteModel(){
    const {data}=await this.call('model/list',{includeHidden:true,limit:200});
    const model=data.find(item=>item.model===remoteModel||item.id===remoteModel);
    if(!model?.supportedReasoningEfforts?.some(item=>item.reasoningEffort===remoteEffort))
      throw Error('被控端无法启用 GPT-6.3 Astra · 极高，请检查本机 Codex 版本与账号。');
  }
  async visibleHistory(root,id) {
    const threadId=uuid(id);
    const {thread}=await this.call('thread/read',{threadId});
    if(realpathSync.native(thread.cwd)!==realpathSync.native(root))
      throw Error('该会话不属于当前项目目录，未导出。');
    const out=[];
    let cursor;
    do {
      const page=await this.call('thread/turns/list',{threadId,itemsView:'full',limit:25,sortDirection:'asc',cursor});
      for(const turn of page.data){
        if(turn.status==='inProgress') continue;
        for(const item of turn.items){
          if(item.type==='userMessage'){
            const text=item.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
            if(text) out.push({role:'user',text});
          } else if(item.type==='agentMessage' && item.text)
            out.push({role:item.phase==='commentary'?'progress':'agent',text:item.text});
        }
      }
      cursor=page.nextCursor;
    } while(cursor);
    return out;
  }
  async close(){
    if(this.child.exitCode!==null || this.child.signalCode) return;
    const completed=once(this.child,'exit').catch(()=>{});
    this.child.stdin.end();
    const timer=setTimeout(()=>this.child.kill(),2500);
    await Promise.race([completed,new Promise(r=>setTimeout(r,3000).unref())]);
    clearTimeout(timer);
  }
}

export async function runCodex({root,write,history=[],prompt,inputs=[],cutout,emit,signal},options={}) {
  const api=new AppServer(root,options);
  try {
    await api.init();
    if(!options.fixture){await api.checkLogin();await api.checkRemoteModel();}
    const response=await api.call('thread/start',{
      isolatedDynamicTools:true,ephemeral:true,environments:[],selectedCapabilityRoots:[],
      modelProvider:options.fixture?'fixture':'openai',allowProviderModelFallback:false,
      model:remoteModel,config:{model_reasoning_effort:remoteEffort},
      dynamicTools:write&&cutout?[...specs(write),cutoutSpec]:specs(write),baseInstructions:'你是项目助手。使用已提供的文件工具处理用户的请求。',developerInstructions:rules});
    if(response.isolatedDynamicTools!==true||response.sandbox?.type!=='readOnly'||
       response.sandbox.networkAccess!==false||response.instructionSources?.length)
      throw Error('当前 Codex 无法确认工具隔离，已拒绝执行，请更新客户端。');
    if(response.model!==remoteModel||response.reasoningEffort!==remoteEffort)
      throw Error('被控端无法启用 GPT-6.3 Astra · 极高，任务已停止。');
    const {thread}=response;
    api.projectCall=p=>{
      if(p.threadId!==thread.id)throw Error('会话不匹配');
      if(write&&cutout&&p.tool==='project_cutout')return cutout(p.arguments);
      return projectTool(root,write,p.tool,p.arguments);
    };
    const items=[];
    let budget=60000;
    for(const msg of history.slice(-60).reverse()){
      if(msg.text.length>budget)break;
      budget-=msg.text.length;
      const user=msg.role==='user';
      items.unshift({type:'message',role:user?'user':'assistant',content:[{type:user?'input_text':'output_text',text:msg.text}]});
    }
    if(items.length)await api.call('thread/inject_items',{threadId:thread.id,items});
    emit('thread',uuid(thread.id));
    signal.throwIfAborted();
    let activeId, timer, cancelTimer, done, fail;
    const finished=new Promise((resolve,reject)=>{done=resolve;fail=reject;});
    finished.catch(()=>{});
    api.onFail=fail;
    api.onBlock=()=>emit('progress','有操作需要在被控端本地批准，本次未授权。');
    const cancel=()=>{
      if(activeId) api.call('turn/interrupt',{threadId:thread.id,turnId:activeId}).catch(()=>{});
      cancelTimer=setTimeout(()=>fail(Error('已请求停止')),3500);
    };
    const recorded=new Set();
    api.onEvent=(method,p)=>{
      if(!p||p.threadId!==thread.id) return;
      if(method==='item/agentMessage/delta'&&typeof p.delta==='string')emit('delta',p.delta);
      if(method==='turn/started') activeId=p.turn.id;
      if(method==='item/completed'&&p.item.type==='agentMessage'&& !recorded.has(p.item.id)){
        recorded.add(p.item.id);
        emit(p.item.phase==='commentary'?'progress':'agent',p.item.text);
      }
      if(method==='turn/completed' && (!activeId||activeId===p.turn.id)){
        if(p.turn.status==='completed') done();
        else fail(Error(p.turn.status==='interrupted'?'已停止':'Codex 未完成本轮任务，请在被控端查看。'));
      }
    };
    try {
      const {turn}=await api.call('turn/start',{
        threadId:thread.id,model:remoteModel,effort:remoteEffort,input:[{type:'text',text:prompt,text_elements:[]},...inputs],
        environments:[]
      });
      activeId=turn.id;
      signal.addEventListener('abort',cancel,{once:true});
      if(signal.aborted) cancel();
      timer=setTimeout(()=>fail(Error('本轮执行超过两小时，已停止等待')),7200000);
      await finished;
    } finally {
      signal.removeEventListener('abort',cancel);
      clearTimeout(timer);clearTimeout(cancelTimer);
    }
  } finally { await api.close(); }
}
