import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import dgram from 'node:dgram';
import {once,EventEmitter} from 'node:events';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Desktop} from '../src/desktop.mjs';
import {discover} from '../src/pair.mjs';
import {acceptReceiver,identity,verified} from '../src/identity.mjs';
import {newKey,request} from '../src/net.mjs';
import {putConfig} from '../src/store.mjs';

const ip='127.0.0.1';
const tmp=()=>fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),'设备身份-')));
async function lab(t){
  const events=new EventEmitter(),home=tmp(),folder=tmp();
  const udp=dgram.createSocket('udp4');
  udp.bind(0,ip);await once(udp,'listening');const beaconPort=udp.address().port;udp.close();
  const notify=(name,data)=>events.emit(name,data);
  const wait=name=>once(events,name,{signal:AbortSignal.timeout(5000)});
  const options={port:0,login:async()=>{},addresses:()=>[ip],pairOptions:{address:ip,beaconPort,port:0},
    execute:async({root,prompt,history,emit})=>{
      if(prompt==='新任务'){
        fs.mkdirSync(join(root,'LAN-Output'));
        fs.writeFileSync(join(root,'LAN-Output','原文件.txt'),'内容');
        emit('agent','已完成\nLAN_FILE: LAN-Output/原文件.txt');
      }else emit('agent',history.some(m=>m.text==='新任务')?'记得上次任务':'独立会话');
    }};
  const host=new Desktop(home,notify,options);
  t.after(()=>host.stop());
  const controller=(dir=tmp())=>new Desktop(dir,notify);
  async function enroll(client,choice,restored){
    await host.handle('addController');
    client.pairClient.items=await discover(930,{ip,beaconPort,port:host.offer.port});
    const [entry]=client.pairClient.items.values();
    const before=host.state().controllers,previous=client.peer;
    const confirm=wait('pairConfirm');
    const {match}=await client.handle('connect',{id:entry.id});
    const [q]=await confirm;
    assert.equal(q.match,match);
    assert.equal(q.restored,restored);
    assert.equal(q.deviceId,client.state().deviceId);
    assert.deepEqual(host.state().controllers,before);
    assert.deepEqual(client.peer,previous);
    const result=wait(choice==='deny'?'pairFailed':'paired');
    await host.handle('decide',{token:q.token,choice});await result;
    if(choice==='deny'){
      assert.deepEqual(host.state().controllers,before);
      assert.deepEqual(client.peer,previous);
    }else{
      assert.equal(client.state().peerDeviceId,host.state().deviceId);
      assert.equal((await client.handle('status')).direct,choice==='direct');
    }
  }
  return {host,controller,folder,enroll,wait};
}

test('同名同地址的不同设备分开保存。改名重配原位换密钥，保留记录和下载，重新选择授权',{timeout:25000},async t=>{
  const {host,controller,enroll,wait,folder}=await lab(t);
  await host.handle('start',{ip,folder,write:true});
  const first=controller(),second=controller();
  for(const c of [first,second]){
    await c.handle('rename',{name:'剪辑电脑'});
    await enroll(c,'direct',false);
  }
  const previous=first.peer,peerId=first.state().peerId,deviceId=first.state().deviceId;
  const cards=host.state().controllers;
  assert.match(deviceId,/^[A-F0-9]{4}(-[A-F0-9]{4}){2}$/);
  assert.equal(cards.length,2);
  assert.notEqual(cards[0].deviceId,cards[1].deviceId);
  const result=await first.handle('ask',{peerId,prompt:'新任务'});
  const [row]=first.list('mirror');
  const file=result.messages.at(-1).files[0].id;
  const {path}=await first.handle('download',{id:row.id,archive:row.archive,file});
  assert.deepEqual(await request(second.peer,{op:'list'}),[]);
  await first.handle('rename',{name:'新名字'});
  await enroll(first,'deny',true);
  assert.equal((await first.handle('status')).direct,true);
  await enroll(first,'once',true);
  assert.notEqual(previous.key,first.peer.key);
  await assert.rejects(request(previous,{op:'list'}));
  const renewed=host.state().controllers;
  assert.deepEqual(renewed.map(c=>c.id),cards.map(c=>c.id));
  assert.equal(renewed[0].name,'新名字');
  assert.equal(renewed[0].auto,false);
  assert.equal(renewed[1].auto,true);
  assert.equal(first.state().peerId,peerId);
  assert.equal(first.state().deviceId,deviceId);
  assert.deepEqual(first.list('mirror'),[row]);
  assert.equal(fs.readFileSync(path,'utf8'),'内容');
  const confirm=wait('confirm');
  const follow=await first.handle('ask',{peerId,id:row.id,archive:row.archive,prompt:'继续'});
  assert.equal(follow.status,'confirming');
  const [q]=await confirm;
  await host.handle('decide',{token:q.token,choice:'once'});await host.active?.job;
  await first.handle('sync');
  const chat=await first.handle('read',{kind:'mirror',id:row.id,archive:row.archive});
  assert.equal(chat.messages.at(-1).text,'记得上次任务');
  const inbox=host.list('inbox');
  assert.equal(inbox.length,1);assert.equal(inbox[0].source,'新名字');assert.ok(inbox[0].current);
  await second.handle('reconnect');
  const report=await host.handle('export');
  assert.match(report,/收到续连验证.*操控端 #2/);
  for(const secret of [deviceId,previous.device,first.peer.key,peerId])assert.ok(!report.includes(secret));
  await host.stop();
  const next=await host.handle('resume');
  assert.deepEqual(next.controllers.map(c=>c.auto),[false,true]);
});

test('0.7.2 有效连接升级绑定，移除、忘记及重开后能找回，换项目仍隔离',{timeout:25000},async t=>{
  const {host,controller,enroll,folder}=await lab(t);
  const client=controller(),key=newKey();
  putConfig(host.home,'host',{ip,root:folder,key,paired:true,desktop:true,scoped:true,
    controllers:[{id:'lan-agent-1',name:'旧电脑',key,ip,auto:false}]});
  await host.handle('start',{ip,folder,direct:true,write:true});
  putConfig(client.home,'peer',{ip,port:host.receiver.scope.port,key});
  const id=randomUUID();
  await request(client.peer,{op:'ask',id,create:true,requestId:id,prompt:'新任务'});
  await host.active?.job;
  await client.handle('sync');
  const [row]=client.list('mirror');
  assert.equal(row.id,id);
  assert.equal(host.state().controllers[0].deviceId,'');
  const status=await client.handle('status');
  assert.ok(!('proof' in status)&&!('tag' in status));
  assert.equal(host.state().controllers[0].deviceId,client.state().deviceId);
  assert.equal(client.state().peerDeviceId,host.state().deviceId);
  assert.deepEqual(client.list('mirror'),[row]);
  await host.handle('manage',{id:host.state().controllers[0].id,action:'remove'});
  await assert.rejects(request(client.peer,{op:'list'}));
  await client.handle('forget');
  assert.equal(client.list('mirror')[0].current,false);
  await host.stop();
  await host.handle('start',{ip,folder,rotate:true});
  const reopened=controller(client.home);
  assert.equal(reopened.state().deviceId,client.state().deviceId);
  await enroll(reopened,'direct',true);
  assert.deepEqual(reopened.list('mirror'),[row]);
  assert.equal(host.list('inbox')[0].id,id);
  const follow=await reopened.handle('ask',{id,archive:row.archive,prompt:'继续'});
  assert.equal(follow.messages.at(-1).text,'记得上次任务');
  await host.stop();
  await host.handle('start',{ip,folder:tmp()});
  await enroll(reopened,'direct',false);
  assert.equal(reopened.list('mirror')[0].current,false);
  assert.deepEqual(await request(reopened.peer,{op:'list'}),[]);
  await assert.rejects(reopened.handle('ask',{id,archive:row.archive,prompt:'错项目'}),/此前/);
  await host.stop();
  await host.handle('start',{ip,folder});
  await enroll(reopened,'direct',true);
  assert.equal(reopened.list('mirror')[0].current,true);
  assert.equal((await request(reopened.peer,{op:'list'}))[0].id,id);
});

test('身份绑定必须验证签名、用途和本次通道，显示名称与自报标识不能替代凭据',()=>{
  const first=identity(tmp()),other=identity(tmp());
  const channel=['pair',newKey()];
  const proof=first.prove('controller',channel);
  assert.equal(verified(proof,'controller',channel),first.device);
  assert.throws(()=>verified({...proof,device:other.device},'controller',channel));
  assert.throws(()=>verified(proof,'receiver',channel));
  assert.throws(()=>verified(proof,'controller',['pair',newKey()]));
  assert.throws(()=>verified({device:first.device},'controller',channel));
});

test('即使不同被控端返回相同凭据和范围标识，也不能选中另一台电脑的本地会话',()=>{
  const home=tmp(),local=identity(home),first=identity(tmp()),other=identity(tmp());
  const key=newKey(),tag='a'.repeat(64),channel=['pair',newKey()];
  function mirror(remote,scope){
    const peer={key};
    const proof=remote.prove('receiver',channel,local.device,scope);
    acceptReceiver(home,local,peer,{proof,tag:scope},channel);
    return peer.archive;
  }
  const id=mirror(first,tag);
  assert.notEqual(id,mirror(other,tag));
  assert.notEqual(id,mirror(first,'b'.repeat(64)));
  assert.equal(id,mirror(first,tag));
});
