import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID,randomBytes,createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { newKey,serve,request,pairingCode,parsePair } from '../src/net.mjs';
import { Store,putConfig } from '../src/store.mjs';
import { Client } from '../src/client.mjs';
import { Host } from '../src/host.mjs';
import { callTool } from '../src/mcp.mjs';
import { publish } from '../src/files.mjs';

async function setup(t,settings={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lan-双机-'));
  const home=path.join(dir,'操控端');
  const b=path.join(dir,'被控端');
  const db=new Store(path.join(b,'state'));
  const root=fs.realpathSync.native(b);
  const host=new Host({db,root,approve:async()=>true,...settings});
  const peer={ip:'127.0.0.1',port:0,key:newKey()};
  const srv=await serve(peer,r=>host.handle(r));
  peer.port=srv.address().port;
  putConfig(home,'peer',peer);
  const client=new Client(home);
  t.after(async()=>{
    srv.close();await host.shutdown();client.close();db.close();
  });
  return {home,host,peer,client,db,root,srv};
}
test('配对连接只允许指定的内网和正确的密钥',async t=>{
  const {peer,home}=await setup(t);
  assert.deepEqual(parsePair(pairingCode(peer)),peer);
  assert.throws(()=>parsePair(pairingCode({...peer,ip:'0.0.0.0'})));
  assert.throws(()=>parsePair(pairingCode({...peer,ip:'8.8.8.8'})));
  await assert.rejects(request({...peer,key:newKey()},{op:'info'}));
  assert.equal((await callTool(home,'remote_status',{})).mode,'read-only');
  await assert.rejects(callTool(home,'remote_ask',{prompt:'test',root:'C:\\'}),/参数/);
});
test('生成预览期间如撤销授权，禁止返回已生成的内容',async t=>{
  const peer={ip:'127.0.0.1',port:0,key:newKey()};
  let credential=peer.key;
  const srv=await serve(peer,async()=>{
    await sleep(5);
    credential=newKey();
    return {png:'private'};
  },()=>credential);
  t.after(()=>srv.close());
  peer.port=srv.address().port;
  await assert.rejects(request(peer,{op:'previewImage'}),/授权已失效/);
});
test('不向缺少项目隔离的旧被控端发送内容',async t=>{
  const {client}=await setup(t);
  const calls=[];
  client.request=async q=>{calls.push(q);return {protocol:1};};
  await assert.rejects(client.action('remote_ask',{prompt:'不要转发'}),/消息未发送/);
  assert.deepEqual(calls,[{op:'info'}]);
});
test('被拒绝的任务不会进入下一轮模型上下文',async t=>{
  let context;
  const {client}=await setup(t,{approve:({prompt})=>prompt!=='拒绝',execute:async({history,emit})=>{
    context=history;emit('agent','已完成');
  }});
  const first=await client.action('remote_ask',{prompt:'拒绝'});
  assert.equal(first.status,'declined');
  await client.action('remote_ask',{id:first.id,prompt:'同意'});
  assert.deepEqual(context,[]);
});
test('MCP 转发、原会话续聊、幂等、离线副本、断网后补齐',async t=>{
  let ran=0;
  const thread=randomUUID();
  const {client,home,db,srv}=await setup(t,{execute:async({threadId,emit,prompt})=>{
    if(ran)assert.equal(threadId,thread);
    ran++;
    emit('thread',thread);
    await sleep(55);
    emit('agent','被控端已处理 '+prompt);
  }});
  const nonce=randomUUID();
  const started=await callTool(home,'remote_ask',{prompt:'你好',requestId:nonce,wait:0});
  assert.equal(started.id,nonce);
  const result=await callTool(home,'remote_ask',{prompt:'你好',requestId:nonce,wait:2});
  assert.equal(result.status,'completed');
  assert.equal(ran,1);
  const second=await callTool(home,'remote_ask',{id:nonce,prompt:'再来一次',wait:0});
  assert.ok(['running','completed'].includes(second.status));
  await sleep(120);
  assert.equal(db.read(nonce).messages.length,4);
  await client.syncAll();
  await client.syncAll();
  srv.close();
  const history=await callTool(home,'remote_history',{id:nonce});
  assert.equal(history.total,4);
  assert.equal(history.messages[3].text,'被控端已处理 再来一次');
  assert.match(fs.readFileSync(history.mirror,'utf8'),/被控端已处理 再来一次/);
  assert.equal(ran,2);
});
test('等待授权时可以停止，被控端拒绝时不启动任务',async t=>{
  let ran=0;
  const {client}=await setup(t,{approve:({signal,prompt})=>prompt==='拒绝'?false:new Promise(r=>signal.addEventListener('abort',()=>r(false))),execute:()=>ran++});
  const {id,status}=await client.action('remote_ask',{prompt:'等待',wait:0});
  assert.equal(status,'confirming');
  await assert.rejects(client.action('remote_ask',{prompt:'忙碌'}),/忙/);
  await client.action('remote_stop',{id});
  assert.equal((await client.sync(id)).status,'stopped');
  assert.equal((await client.action('remote_ask',{prompt:'拒绝'})).status,'declined');
  assert.equal(ran,0);
});
test('文件只按编号下载，支持中断恢复，禁止越界和覆盖',async t=>{
  const bytes=randomBytes(930000);
  const {home,root,client}=await setup(t,{execute:async({emit})=>emit('agent','完成\nLAN_FILE: LAN-Output/素材 01.bin\nLAN_FILE: LAN-Output/../secret.txt')});
  const dir=path.join(root,'LAN-Output');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(root,'secret.txt'),'private');
  fs.writeFileSync(path.join(dir,'素材 01.bin'),bytes);
  const res=await callTool(home,'remote_ask',{prompt:'请生成'});
  const answer=res.messages.at(-1);
  assert.equal(answer.files.length,1);
  assert.match(answer.text,/lanagent:\/\//);
  assert.equal(fs.existsSync(path.join(client.db.dir,'downloads')),false);
  const args={id:res.id,file:answer.files[0].id};
  await assert.rejects(client.request({op:'file',id:res.id,file:randomUUID(),offset:0}));
  const orig=client.request;
  client.request=cmd=>{if(cmd.op==='file'&&cmd.offset>0)throw Error('模拟断线');return orig(cmd);};
  await assert.rejects(client.action('remote_download',args),/模拟断线/);
  const out=await callTool(home,'remote_download',args);
  assert.equal(out.sha256,createHash('sha256').update(bytes).digest('hex'));
  await assert.rejects(callTool(home,'remote_download',args),/未覆盖/);
  fs.appendFileSync(path.join(dir,'素材 01.bin'),'!'); 
  await assert.rejects(orig({op:'file',...args,offset:0}),/改变/);
  assert.equal(publish(root,res,'LAN_FILE: '+path.join(root,'secret.txt')).files.length,0);
});
test('显式发布的原生记录按顺序更新，禁止从镜像发回',async t=>{
  const {client,host}=await setup(t);
  const thread=randomUUID();
  const msgs=[{role:'user',text:'你好'},{role:'agent',text:'收到'}];
  const id=host.exportNative(thread,msgs);
  const initial=await client.sync(id);
  assert.equal(initial.status,'native');
  assert.equal(initial.messages[1].original,undefined);
  assert.equal(host.exportNative(thread,[...msgs,{role:'user',text:'继续'}]),id);
  assert.equal((await client.sync(id)).messages.length,3);
  await assert.rejects(client.action('remote_ask',{id,prompt:'不应转发'}),/原生/);
});
