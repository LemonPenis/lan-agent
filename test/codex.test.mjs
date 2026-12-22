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

test('真实 Codex CLI App Server，隔离账户和本地固定响应，验证新建与续聊', {timeout:65000},async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'lan-app-test-'));
  const env={HOME:dir,USERPROFILE:dir,CODEX_HOME:dir,LOCALAPPDATA:dir,APPDATA:dir};
  for(const k of ['Path','PATH','SystemRoot','WINDIR','ComSpec','TMP','TEMP','OS','PATHEXT','PROCESSOR_ARCHITECTURE']) if(process.env[k]) env[k]=process.env[k];
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    if(!req.url.endsWith('/responses')) {res.writeHead(404).end();return;}
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const payload=Buffer.concat(chunks).toString();
    requests.push(payload);
    const n=requests.length;
    const item=n===1?{id:'fc_1',type:'function_call',name:'project_read',call_id:'call_1',arguments:JSON.stringify({path:'fixture.txt'})}:{id:'msg_'+n,type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'fixed reply '+n}]};
    res.writeHead(200,{'content-type':'text/event-stream'});
    const write=data=>res.write('event: '+data.type+'\ndata: '+JSON.stringify(data)+'\n\n');
    write({type:'response.created',response:{id:'r'+n,status:'in_progress',output:[]}});
    write({type:'response.output_item.added',output_index:0,item:n===1?{...item,arguments:''}:{...item,content:[]}});
    if(n===1)write({type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments});
    else write({type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:item.content[0].text});
    write({type:'response.output_item.done',output_index:0,item});
    write({type:'response.completed',response:{id:'r'+n,status:'completed',output:[item]}});
    res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  fs.writeFileSync(join(dir,'config.toml'),[
    'model_provider = "fixture"','model = "gpt-5.4"','web_search = "disabled"',
    '[model_providers.fixture]','name="local-fixture"','base_url="http://127.0.0.1:'+server.address().port+'/v1"',
    'wire_api="responses"','request_max_retries=0','stream_max_retries=0','supports_websockets=false'
  ].join('\n'));
  fs.writeFileSync(join(dir,'fixture.txt'),'read-this-local-fixture');
  const options={env,fixture:true};
  const api=new AppServer(dir,options);
  try{await api.init();await assert.rejects(api.checkLogin(),/ChatGPT/);}finally{await api.close();}
  const db=new Store(join(dir,'host-state'));
  const host=new Host({root:dir,db,approve:async()=>true,execute:input=>runCodex(input,options),log:console.log});
  const scope={ip:'127.0.0.1',port:0,key:newKey()};
  const socket=await serve(scope,r=>host.handle(r));
  const a=fs.mkdtempSync(join(tmpdir(),'lan-controller-'));
  const data=join(a,'.lan-agent');
  putConfig(data,'peer',{...scope,port:socket.address().port});
  const market=build(data);
  const spec=JSON.parse(fs.readFileSync(join(market,'plugins','lan-agent','.mcp.json'),'utf8')).mcpServers.lan_agent;
  const plugin=spawn(spec.command,spec.args,{cwd:a,env:{...env,HOME:a,USERPROFILE:a,CODEX_HOME:a},windowsHide:true});
  const lines=createInterface({input:plugin.stdout});
  t.after(async()=>{plugin.stdin.end();socket.close();await host.shutdown();db.close();});
  let seq=0;
  async function rpc(method,params){
    const line=once(lines,'line',{signal:AbortSignal.timeout(35000)});
    plugin.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
    const [msg]=await line;
    return JSON.parse(msg).result;
  }
  assert.ok((await rpc('initialize',{protocolVersion:'2025-06-18'})).capabilities.tools);
  assert.equal((await rpc('tools/list',{})).tools.length,10);
  async function ask(prompt,id){
    const res=await rpc('tools/call',{name:'remote_ask',arguments:{prompt,id,wait:25}});
    assert.ok(!res.isError,res.content[0].text);
    const answer=JSON.parse(res.content[0].text);
    assert.equal(answer.status,'completed');
    return answer;
  }
  const first=await ask('lan first question 123');
  const threadId=db.read(first.id).threadId;
  assert.ok(threadId);
  const second=await ask('lan second question 789',first.id);
  assert.notEqual(db.read(second.id).threadId,threadId);
  assert.equal(second.total,4);
  assert.deepEqual(second.messages.filter(m=>m.role==='agent').map(m=>m.text),['fixed reply 2','fixed reply 3']);
  assert.ok(second.mirror.startsWith(a));
  assert.match(fs.readFileSync(second.mirror,'utf8'),/fixed reply 3/);
  assert.match(requests[1],/read-this-local-fixture/);
  assert.ok(requests[2].includes('lan first question 123')&&requests[2].includes('fixed reply 2'));
  const tools=JSON.parse(requests[0]).tools;
  assert.deepEqual(tools.map(t=>t.name).sort(),['project_list','project_read']);
});
