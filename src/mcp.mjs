import { createInterface } from 'node:readline';
import { Client } from './client.mjs';
import { config } from './store.mjs';
import { PairClient } from './pair.mjs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { existsSync } from 'node:fs';

const uuid={type:'string',format:'uuid'};
const wait={type:'integer',minimum:0,maximum:30,description:'最长等待秒数，待确认或运行中可稍后继续同步'};
const defs=[
  ['remote_discover','仅在用户要连接时，接收主动邀请的 LAN Agent 设备广播，返回临时的候选编号。',{},[]],
  ['remote_pair','用户选中被控端后发起配对。立即向用户展示 match 供两端核对。对方确认后再查 remote_status。',{id:uuid},['id']],
  ['remote_panel','用户要求打开本机窗口时使用。若本机曾开启在线直连，打开后会恢复已授权项目。',{},[]],
  ['remote_status','已配对时直接检查在线状态、项目模式和直连权限，无需再查找或邀请，不发起模型请求',{},[]],
  ['remote_list','列出当前配对下的会话。offline 为 true 时读取本机副本',{offline:{type:'boolean'}},[]],
  ['remote_ask','仅当用户明确要求向被控端发送消息时使用。逐字转发，返回会话 id。续聊必须沿用同一个 id。连接超时后不要重复发送。',{prompt:{type:'string',maxLength:32000},id:uuid,requestId:uuid,wait},['prompt']],
  ['remote_sync','增量同步到本机，返回最近消息及完整 Markdown 记录路径。不会重新发送任务。',{id:uuid,wait},['id']],
  ['remote_history','离线读取已同步的消息',{id:uuid,limit:{type:'integer',minimum:1,maximum:50}},['id']],
  ['remote_stop','在用户要求时停止指定会话当前任务',{id:uuid},['id']],
  ['remote_download','仅下载用户明确选中的文件。id 为会话编号，file 为对应的文件编号。不会打开或执行。',{id:uuid,file:uuid},['id','file']]
];
export const tools=defs.map(([name,description,properties,required])=>({
  name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
  annotations:{readOnlyHint:['remote_status','remote_list','remote_history'].includes(name),
    destructiveHint:['remote_ask','remote_stop'].includes(name)}
}));

// A failed attempt must not route work to the old device. A desktop pairing
// can replace it while this MCP process is still running.
const attempts=new WeakMap();
export async function callTool(home,name,args,pairClient){
  const def=tools.find(t=>t.name===name);
  if(!def) throw Error('未知工具');
  const {properties,required}=def.inputSchema;
  if(!args||Object.keys(args).some(k=>!Object.hasOwn(properties,k))||required.some(k=>!Object.hasOwn(args,k))) throw Error('工具参数有误');
  if(name==='remote_panel'){
    const exe=join(home,'LAN-Agent.exe');
    if(!existsSync(exe))throw Error('请从本地安装目录打开 LAN-Agent.exe。');
    await new Promise((resolve,reject)=>{
      const p=spawn(exe,[],{shell:false,detached:true,stdio:'ignore'});
      p.once('error',reject);p.once('spawn',()=>{p.unref();resolve();});
    });
    return {opened:true};
  }
  if(name==='remote_discover')return pairClient.find();
  if(pairClient?.socket){
    if(name==='remote_status')return {paired:false,pending:true};
    throw Error('正在等待对方确认，不会向旧设备发送任务。');
  }
  const peer=config(home,'peer');
  if(name==='remote_pair'){
    const attempt={previous:peer?.key};
    attempts.set(pairClient,attempt);
    try{return await pairClient.begin(args.id);}
    catch(error){
      // Invalid or expired invitations can fail before a socket exists.
      if(attempts.get(pairClient)===attempt&&!pairClient.socket)pairClient.failed=true;
      throw error;
    }
  }
  const offline=name==='remote_history'||(name==='remote_list'&&args.offline===true);
  const recover=pairClient?.failed&&!offline;
  const attempt=recover&&attempts.get(pairClient);
  if(recover){
    if(name!=='remote_status')throw Error('配对未成功，不会向原设备发送任务。请完成新配对，再用 remote_status 检查连接。');
    if(!attempt||!peer?.key||peer.key===attempt.previous)
      return {paired:false,pending:false,failed:true,help:'刚才的配对未成功。原有设置保留，请重新配对。'};
  }
  if(name==='remote_status'&&!peer) return {paired:false,help:'首次请让对方开始接收，再查找电脑。'};
  const client=new Client(home,peer);
  try {
    const result=await client.action(name,args);
    if(recover){
      if(result.protocol!==1||result.scope!=='project-files-v1'||attempts.get(pairClient)!==attempt||
          pairClient.socket||config(home,'peer')?.key!==peer.key)
        throw Error('尚未确认新配对，请重新检查连接。');
      pairClient.failed=false;
      attempts.delete(pairClient);
    }
    return result;
  }
  finally {client.close();}
}
export async function mcp(home){
  const pairClient=new PairClient(home);
  const lines=createInterface({input:process.stdin});
  // A long-running turn should not need repeated model calls to save its reply.
  const following=new Map();
  function follow(id){
    if(following.has(id))return;
    const client=new Client(home);
    let failures=0;
    const poll=async()=>{
      let more=false;
      try {
        const chat=await client.sync(id);
        more=['confirming','running'].includes(chat.status);
        failures=0;
      } catch {more=++failures<20;}
      if(more && following.has(id)) following.set(id,setTimeout(poll,failures?15000:3000).unref());
      else {client.close();following.delete(id);}
    };
    following.set(id,setTimeout(poll,3000).unref());
  }
  lines.on('close',()=>{pairClient.cancel();for(const timer of following.values())clearTimeout(timer);following.clear();});
  const send=obj=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\n');
  lines.on('line',async line=>{
    let message;
    try {message=JSON.parse(line);}catch{send({id:null,error:{code:-32700,message:'invalid JSON'}});return;}
    const {id,method,params}=message||{};
    if(id==null) return;
    if(method==='initialize') send({id,result:{protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(params?.protocolVersion)?params.protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'lan-agent',version:'0.7.4'}}});
    else if(method==='ping') send({id,result:{}});
    else if(method==='tools/list') send({id,result:{tools}});
    else if(method==='tools/call'){
      try {
        const out=await callTool(home,params.name,params.arguments??{},pairClient);
        if(['remote_ask','remote_sync'].includes(params.name)&&['running','confirming','uploading'].includes(out.status)) follow(out.id);
        send({id,result:{content:[{type:'text',text:JSON.stringify(out)}]}});
      } catch(e) {send({id,result:{isError:true,content:[{type:'text',text:e.message}]}});}
    } else send({id,error:{code:-32601,message:'method not found'}});
  });
}
