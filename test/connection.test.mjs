import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {spawn} from 'node:child_process';
import {Desktop} from '../src/desktop.mjs';
import {newKey,request} from '../src/net.mjs';
import {putConfig} from '../src/store.mjs';
import {presence} from '../src/devices.mjs';

const ip='127.0.0.1';
const tmp=()=>realpathSync.native(mkdtempSync(join(tmpdir(),'在线检测-')));
async function until(fn,ms=2600){
  const end=Date.now()+ms;
  while(!fn()){
    if(Date.now()>end)assert.fail('等待状态更新超时');
    await sleep(35);
  }
}
async function setup(t){
  const home=tmp(),user=tmp(),folder=tmp(),key=newKey(),calls=[];
  const options={login:async()=>{},addresses:()=>[ip],port:0,
    execute:async({prompt,emit})=>{calls.push(prompt);emit('agent','确认收到');}};
  putConfig(home,'host',{ip,key,paired:true,root:folder,controller:'旧设备',desktop:true,scoped:true});
  const host=new Desktop(home,()=>{},options),client=new Desktop(join(user,'.lan-agent'));
  t.after(async()=>{await client.connection.leave();await host.stop();});
  await host.handle('start',{ip,folder,direct:true});
  options.port=host.receiver.scope.port;
  putConfig(client.home,'peer',{ip,key,port:options.port});
  await client.handle('rename',{name:'测试设备'});
  return {user,client,host,calls,card:()=>host.state().controllers[0]};
}

test('真实桌面工作进程启动即发送心跳，无界面轮询和聊天数据库时也保持在线，正常退出主动通知',{timeout:15000},async t=>{
  const {host,client,user,card,calls}=await setup(t);
  // A broken local mirror must not break presence or open a chat.
  writeFileSync(join(client.home,'mirror'),'blocked');
  const proc=spawn(process.execPath,['src/desktop.mjs'],{windowsHide:true,env:{...process.env,HOME:user,USERPROFILE:user}});
  t.after(()=>proc.stdin.end());
  await until(()=>card().windowOpen);
  const first=card().seen;
  assert.equal(card().online,true);
  assert.equal(card().name,'测试设备');
  await until(()=>card().seen>first,7600);
  assert.ok(card().online);
  const done=once(proc,'exit',{signal:AbortSignal.timeout(3000)});
  proc.stdin.end();
  assert.equal((await done)[0],0);
  await until(()=>!card().online);
  assert.deepEqual(calls,[]);
  assert.deepEqual(await host.handle('list',{kind:'inbox'}),[]);
});

test('暂时断开保留心跳和配对，续连后继续原会话，接收窗口关闭重开不会重发任务',{timeout:16000},async t=>{
  const {client,host,card,calls}=await setup(t);
  const key=client.peer.key;
  const original=await client.handle('ask',{prompt:'只执行一次'});
  const [row]=await client.handle('list',{kind:'mirror'});
  await client.handle('pausePeer');
  await until(()=>card().paused);
  assert.ok(card().online);
  await assert.rejects(client.handle('ask',{prompt:'暂停中'}),/暂时断开/);
  await assert.rejects(client.handle('sync'),/暂时断开/);
  assert.equal(client.peer.key,key);
  await host.stop();
  await assert.rejects(client.handle('reconnect'),/已保留/);
  assert.equal(client.state().connection.paused,true);
  assert.equal(client.peer.key,key);
  await host.handle('resume');
  const state=await client.handle('reconnect');
  assert.equal(state.connection.state,'online');
  assert.equal(state.connection.paused,false);
  assert.equal(card().paused,false);
  assert.deepEqual(calls,['只执行一次']);
  const result=await client.handle('ask',{archive:row.archive,id:original.id,prompt:'接着做'});
  assert.equal(result.id,original.id);
  assert.deepEqual(calls,['只执行一次','接着做']);
  await assert.rejects(request(client.peer,{op:'export'}),/不支持/);
  const incoming=await host.handle('export');
  assert.match(incoming,/收到续连验证.*成功.*操控端 #1/);
  assert.ok(!incoming.includes('测试设备')&&!incoming.includes(key));
  const report=await client.handle('export');
  assert.match(report,/一键续连.*失败/);
  assert.match(report,/一键续连.*成功/);
  assert.ok([row.archive,key,original.id,ip,'只执行一次','测试设备',client.home].every(x=>!report.includes(x)));
  await client.handle('forget');
  assert.equal(client.peer,null);
  await assert.rejects(client.handle('reconnect'),/没有保存/);
});

test('被控端先离线后启动时可自动续连，手动续连可找回地址，撤销后不会恢复访问',{timeout:16000},async t=>{
  const {host,client,card,calls}=await setup(t);
  await host.stop();
  client.connection.start(140);
  await until(()=>client.state().connection?.state==='offline',5200);
  await host.handle('resume');
  await until(()=>client.state().connection?.state==='online',5500);
  assert.ok(card().windowOpen);
  await client.connection.leave();
  const credentials=client.peer;
  putConfig(client.home,'peer',{...credentials,ip:'127.0.0.2'});
  const state=await client.handle('reconnect');
  assert.equal(state.peer,ip);
  assert.equal(client.peer.key,credentials.key);
  const controller=card();
  const records=host.receiver.records;
  assert.ok(presence(records,host.receiver,true,controller.seen+19999)[0].online);
  assert.ok(!presence(records,host.receiver,true,controller.seen+20000)[0].online);
  await host.handle('manage',{id:controller.id,action:'remove'});
  await assert.rejects(client.handle('reconnect'));
  assert.equal(client.state().connection.state,'offline');
  assert.equal(host.state().controllers.length,0);
  assert.deepEqual(calls,[]);
  await assert.rejects(request(credentials,{op:'export'}));
});
