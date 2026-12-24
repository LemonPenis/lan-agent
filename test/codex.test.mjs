import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCodex,AppServer } from '../src/codex.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { Host } from '../src/host.mjs';
import { newKey,serve } from '../src/net.mjs';
import { Store,putConfig } from '../src/store.mjs';
import { build } from '../scripts/install.mjs';
import { peerFolder } from '../src/client.mjs';
import { Desktop } from '../src/desktop.mjs';
import { deepSeekTools } from './deepseek.mjs';

test('真实 Codex CLI App Server，隔离账户和本地固定响应，验证新建与续聊',
  {timeout:65000},t=>conversation(t));
const harness=process.env.LAN_AGENT_DSH_ROOT;
test('DeepSeek Harness MCP 客户端到 Codex，验证首条会话位置与续聊',
  {timeout:65000,skip:harness?false:'设置 LAN_AGENT_DSH_ROOT 后运行 Harness 集成测试'},t=>conversation(t,harness));

async function conversation(t,dshRoot){
  const dir=fs.mkdtempSync(join(tmpdir(),'lan-app-test-'));
  const env={HOME:dir,USERPROFILE:dir,CODEX_HOME:dir,LOCALAPPDATA:dir,APPDATA:dir};
  for(const k of ['Path','PATH','SystemRoot','WINDIR','ComSpec','TMP','TEMP','OS','PATHEXT','PROCESSOR_ARCHITECTURE']) if(process.env[k]) env[k]=process.env[k];
  const requests=[];
  let cutoutNext=false;
  const server=http.createServer(async(req,res)=>{
    if(!req.url.endsWith('/responses')) {res.writeHead(404).end();return;}
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const payload=Buffer.concat(chunks).toString();
    requests.push(payload);
    const n=requests.length;
    const cut=cutoutNext;
    cutoutNext=false;
    const item=cut?{id:'fc_cut',type:'function_call',name:'project_cutout',call_id:'call_cut',
      arguments:JSON.stringify({image:1,polygons:[[[0,0],[999,0],[0,999]]]})}:n===1?{id:'fc_1',type:'function_call',name:'project_read',call_id:'call_1',arguments:JSON.stringify({path:'fixture.txt'})}:{id:'msg_'+n,type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'fixed reply '+n}]};
    res.writeHead(200,{'content-type':'text/event-stream'});
    const write=data=>res.write('event: '+data.type+'\ndata: '+JSON.stringify(data)+'\n\n');
    write({type:'response.created',response:{id:'r'+n,status:'in_progress',output:[]}});
    write({type:'response.output_item.added',output_index:0,item:n===1||cut?{...item,arguments:''}:{...item,content:[]}});
    if(n===1||cut)write({type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments});
    else write({type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:item.content[0].text});
    write({type:'response.output_item.done',output_index:0,item});
    write({type:'response.completed',response:{id:'r'+n,status:'completed',output:[item]}});
    res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();});
  fs.writeFileSync(join(dir,'config.toml'),[
    'model_provider = "fixture"','model = "gpt-5.4"','web_search = "disabled"',
    '[model_providers.fixture]','name="local-fixture"','base_url="http://127.0.0.1:'+server.address().port+'/v1"',
    'wire_api="responses"','request_max_retries=0','stream_max_retries=0','supports_websockets=false'
  ].join('\n'));
  fs.writeFileSync(join(dir,'fixture.txt'),'read-this-local-fixture');
  const options={env,fixture:true};
  const api=new AppServer(dir,options);
  try{await api.init();await assert.rejects(api.checkLogin(),/ChatGPT/);}finally{await api.close();}
  const scope={ip:'127.0.0.1',port:0,key:newKey()};
  const receiver=join(dir,'.lan-agent');
  putConfig(receiver,'host',scope);
  const db=new Store(peerFolder(receiver,'inbox',scope.key));
  const host=new Host({root:dir,db,approve:async()=>true,execute:input=>runCodex(input,options),log:console.log});
  const socket=await serve(scope,r=>host.handle(r));
  const a=fs.mkdtempSync(join(tmpdir(),'lan-controller-'));
  const data=join(a,'.lan-agent');
  putConfig(data,'peer',{...scope,port:socket.address().port});
  t.after(async()=>{socket.close();socket.disconnect();await host.shutdown();db.close();});
  const localEnv={...env,HOME:a,USERPROFILE:a,CODEX_HOME:a,APPDATA:a,LOCALAPPDATA:a};
  const call=dshRoot?await deepSeekTools(t,dshRoot,data,localEnv):await codexTools(t,a,data,localEnv);
  assert.equal((await call('remote_status',{})).scope,'project-files-v1');
  assert.deepEqual(await call('remote_list',{}),[]);
  async function ask(prompt,id){
    const answer=await call('remote_ask',{prompt,...(id?{id}:{}),wait:25});
    assert.equal(answer.status,'completed');
    return answer;
  }
  const first=await ask('lan first question 123');
  const threadId=db.read(first.id).threadId;
  assert.equal(new Desktop(data).list('mirror')[0].id,first.id);
  assert.equal(new Desktop(receiver).list('inbox')[0].id,first.id);
  assert.equal(first.mirror,join(peerFolder(data,'mirror',scope.key),first.id+'.md'));
  assert.ok(threadId);
  const second=await ask('lan second question 789',first.id);
  assert.equal(second.id,first.id);
  assert.notEqual(db.read(second.id).threadId,threadId);
  assert.equal((await call('remote_history',{id:first.id})).total,4);
  assert.equal((await call('remote_list',{offline:true})).length,1);
  const check=new AppServer(dir,options);
  try{
    await check.init();
    const {data:threads}=await check.call('thread/list',{limit:50});
    assert.ok(!threads.some(x=>[threadId,db.read(first.id).threadId].includes(x.id)));
  }finally{await check.close();}
  assert.equal(second.total,4);
  assert.deepEqual(second.messages.filter(m=>m.role==='agent').map(m=>m.text),['fixed reply 2','fixed reply 3']);
  assert.ok(second.mirror.startsWith(a));
  assert.match(fs.readFileSync(second.mirror,'utf8'),/fixed reply 3/);
  assert.match(requests[1],/read-this-local-fixture/);
  assert.ok(requests[2].includes('lan first question 123')&&requests[2].includes('fixed reply 2'));
  const body=JSON.parse(requests[0]);
  assert.equal(body.model,'gpt-6.3-astra');
  assert.equal(body.reasoning.effort,'xhigh');
  const groups=[...(body.tools??[]),...body.input.flatMap(i=>i.type==='additional_tools'?i.tools:[])];
  const tools=groups.flatMap(g=>g.type==='namespace'?g.tools:[g]);
  assert.deepEqual(tools.map(t=>t.name).sort(),['project_list','project_read']);
  if(!dshRoot){
    const jpeg='/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAUHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAIAAoAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AmQFZn4AAAAAAAAAD/9k=';
    const ui=new Desktop(data);
    const third=await ui.handle('ask',{prompt:'看图',media:[{name:'teal.jpg',kind:'image',
      size:Buffer.from(jpeg,'base64').length,thumb:jpeg,frames:[{seconds:0,jpeg}]}]});
    await host.active?.job;
    await ui.handle('sync');
    assert.equal(db.read(third.id).status,'completed');
    const visual=JSON.parse(requests[3]);
    assert.equal(visual.reasoning.effort,'xhigh');
    assert.ok(visual.input.some(x=>x.content?.some(c=>c.type==='input_image'&&c.image_url?.startsWith('data:image/'))));
    const row=ui.list('mirror').find(x=>x.id===third.id);
    await ui.handle('ask',{id:third.id,archive:row.archive,prompt:'继续看上一张图片'});
    await host.active?.job;
    assert.equal(db.read(third.id).status,'completed');
    assert.ok(JSON.parse(requests[4]).input.some(x=>x.content?.some(c=>c.type==='input_image')));
    cutoutNext=true;
    let selection;
    await runCodex({root:dir,write:true,prompt:'cut out the foreground',inputs:[{type:'image',url:'data:image/jpeg;base64,'+jpeg}],
      cutout:async args=>{selection=args;return 'LAN-Output/test-transparency.png';},emit:()=>{},signal:new AbortController().signal},options);
    assert.equal(selection?.image,1);
    assert.deepEqual(selection.polygons,[[[0,0],[999,0],[0,999]]]);
    assert.ok(requests[5].includes('project_cutout'));
    assert.ok(requests[6].includes('LAN-Output/test-transparency.png'));
  }
}

async function codexTools(t,a,data,env){
  const market=build(data);
  const spec=JSON.parse(fs.readFileSync(join(market,'plugins','lan-agent','.mcp.json'),'utf8')).mcpServers.lan_agent;
  const plugin=spawn(spec.command,spec.args,{cwd:a,env,windowsHide:true});
  const lines=createInterface({input:plugin.stdout});
  t.after(()=>{lines.close();plugin.stdin.end();});
  let seq=0;
  async function rpc(method,params){
    const line=once(lines,'line',{signal:AbortSignal.timeout(35000)});
    plugin.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
    const [msg]=await line;
    return JSON.parse(msg).result;
  }
  assert.ok((await rpc('initialize',{protocolVersion:'2025-06-18'})).capabilities.tools);
  assert.equal((await rpc('tools/list',{})).tools.length,10);
  return async(name,args)=>{
    const res=await rpc('tools/call',{name,arguments:args});
    assert.ok(!res.isError,res.content[0].text);
    return JSON.parse(res.content[0].text);
  };
}
