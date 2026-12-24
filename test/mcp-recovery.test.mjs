import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once,EventEmitter} from 'node:events';
import dgram from 'node:dgram';
import {PairClient,advertise,discover} from '../src/pair.mjs';
import {newKey,serve} from '../src/net.mjs';
import {putConfig,Store} from '../src/store.mjs';
import {Host} from '../src/host.mjs';
import {callTool} from '../src/mcp.mjs';

const ip='127.0.0.1';
const tmp=()=>mkdtempSync(join(tmpdir(),'lan-mcp-'));
async function target(t,handle){
  const peer={ip,port:0,key:newKey()};
  const server=await serve(peer,handle);
  peer.port=server.address().port;
  t.after(()=>{server.close();server.disconnect();});
  return peer;
}

test('MCP 配对被拒后保留旧记录，窗口完成新配对并核对状态后才能继续发送',{timeout:12000},async t=>{
  const home=tmp(),events=new EventEmitter(),oldRequests=[],prompts=[];
  const old=await target(t,cmd=>oldRequests.push(cmd.op));
  putConfig(home,'peer',old);
  const db=new Store(tmp());
  const host=new Host({db,root:tmp(),approve:()=>true,execute:async({prompt,emit})=>{
    prompts.push(prompt);emit('agent','已收到');
  }});
  t.after(async()=>{await host.shutdown();db.close();});
  const current=await target(t,cmd=>host.handle(cmd));
  const udp=dgram.createSocket('udp4');
  udp.bind(0,ip);await once(udp,'listening');const beaconPort=udp.address().port;udp.close();
  let decide;
  const invitation=await advertise(ip,()=>new Promise(resolve=>{decide=resolve;events.emit('confirm');}),
    ()=>{},{address:ip,beaconPort,port:0});
  t.after(()=>invitation.close());
  const notify=event=>events.emit(event);
  const mcp=new PairClient(home,notify),desktop=new PairClient(home,notify);
  const wait=name=>once(events,name,{signal:AbortSignal.timeout(3500)});
  const run=(name,args={})=>callTool(home,name,args,mcp);
  mcp.items=desktop.items=await discover(1100,{ip,port:invitation.port,beaconPort});
  const confirm=wait('confirm'),rejected=wait('pairFailed');
  await run('remote_pair',{id:invitation.id});await confirm;
  assert.equal((await run('remote_status')).pending,true);
  decide(null);await rejected;
  putConfig(home,'peer',{...old,name:'改过名称的旧电脑'});
  assert.equal((await run('remote_status')).failed,true);
  await assert.rejects(run('remote_ask',{prompt:'不可发往旧电脑'}),/配对未成功/);
  await assert.rejects(run('remote_stop',{id:randomUUID()}),/配对未成功/);
  assert.deepEqual(await run('remote_list',{offline:true}),[]);
  const again=wait('confirm'),paired=wait('paired');
  await desktop.begin(invitation.id);await again;
  decide(current);await paired;
  await assert.rejects(run('remote_ask',{prompt:'先检查新配对'}),/remote_status/);
  assert.equal((await run('remote_status')).scope,'project-files-v1');
  assert.equal((await run('remote_ask',{prompt:'只发给新电脑'})).status,'completed');
  assert.deepEqual(prompts,['只发给新电脑']);
  assert.deepEqual(oldRequests,[]);
});

test('邀请过期及状态检查期间换回旧配置都不能恢复发送',async t=>{
  const home=tmp(),mcp=new PairClient(home),oldRequests=[];
  const old=await target(t,cmd=>oldRequests.push(cmd.op));
  const run=(name,args={})=>callTool(home,name,args,mcp);
  putConfig(home,'peer',old);
  await assert.rejects(run('remote_pair',{id:randomUUID()}),/过期/);
  assert.equal((await run('remote_status')).failed,true);
  const next=await target(t,()=>{
    putConfig(home,'peer',old);
    return {protocol:1,scope:'project-files-v1'};
  });
  putConfig(home,'peer',next);
  await assert.rejects(run('remote_status'),/尚未确认/);
  await assert.rejects(run('remote_ask',{prompt:'不可发往旧电脑'}),/配对未成功/);
  assert.deepEqual(oldRequests,[]);
});
