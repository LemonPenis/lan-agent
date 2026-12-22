import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Desktop } from '../src/desktop.mjs';
import { config, putConfig } from '../src/store.mjs';
import { newKey, parsePair, request,pairingCode } from '../src/net.mjs';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'局域网 体验-'));
function pair(t){
  const aHome=tmp(),bHome=tmp(),folder=fs.realpathSync.native(tmp());
  const events=[];
  const a=new Desktop(aHome,(event,data)=>events.push({event,data}));
  const b=new Desktop(bHome,(event,data)=>events.push({event,data}),{
    port:0,addresses:()=>['127.0.0.1'],login:async()=>{},
    execute:async({emit,threadId,prompt,write})=>{
      emit('thread',threadId||randomUUID());
      if(write){
        fs.mkdirSync(path.join(folder,'LAN-Output'),{recursive:true});
        fs.writeFileSync(path.join(folder,'LAN-Output','文件.txt'),'保持原内容');
      }
      emit('agent',prompt+' OK'+(write?'\nLAN_FILE: LAN-Output/文件.txt':''));
    }
  });
  const opts={folder,ip:'127.0.0.1'};
  t.after(async()=>{await b.stop();await a.stop();});
  return {a,b,bHome,events,opts};
}
test('窗口收发、授权、信任及撤销、双方历史、按钮下载、解除配对',async t=>{
  const {a,b,events,opts}=pair(t);
  await b.handle('start',{...opts,write:true});
  const code=pairingCode(b.receiver.scope);
  assert.equal(JSON.stringify(b.state()).includes(parsePair(code).key),false);
  await a.handle('pair',{code});
  assert.equal((await a.handle('status')).mode,'workspace-write');
  const first=await a.handle('ask',{prompt:'你好'});
  assert.equal(first.status,'confirming');
  const token=events.find(m=>m.event==='confirm').data.token;
  await assert.rejects(b.handle('decide',{token:'other',choice:'once'}));
  await b.handle('decide',{token,choice:'session'});
  await b.active?.job;
  await a.handle('sync');
  const row=(await a.handle('list',{kind:'mirror'}))[0];
  const args={kind:'mirror',archive:row.archive,id:row.id};
  const hist=await a.handle('read',args);
  assert.equal(hist.status,'completed');
  assert.equal(hist.messages.length,2);
  const file=hist.messages[1].files[0].id;
  const result=await a.handle('download',{...args,file});
  assert.equal(fs.readFileSync(result.path,'utf8'),'保持原内容');
  assert.ok(events.some(e=>e.event==='transfer'));
  await a.handle('ask',{...args,prompt:'继续'});
  await b.active?.job;
  assert.equal(events.filter(m=>m.event==='confirm').length,1);
  await b.handle('revoke');
  await a.handle('ask',{...args,prompt:'取消'});
  await b.handle('cancelLocal');
  await b.active?.job;
  await a.handle('sync');
  assert.equal((await a.handle('read',args)).status,'stopped');
  assert.equal((await b.handle('list',{kind:'inbox'}))[0].id,row.id);
  await a.handle('forget');
  assert.equal((await a.handle('read',args)).current,false);
  await assert.rejects(a.handle('ask',{...args,prompt:'继续'}),/此前/);
});
test('更换旧码、默认只读、停止接收、错误配对不覆盖原设置',async t=>{
  const {a,b,opts,bHome}=pair(t);
  const key=newKey();
  putConfig(bHome,'host',{root:opts.folder,key});
  assert.equal(b.state().legacy,true);
  const s=await b.handle('start',{...opts,rotate:true});
  const code=pairingCode(b.receiver.scope);
  const peer=parsePair(code);
  assert.notEqual(peer.key,key);
  assert.equal(s.write,false);
  await assert.rejects(request({...peer,key},{op:'info'}));
  await a.handle('pair',{code});
  await assert.rejects(a.handle('pair',{code:'bad'}));
  assert.equal(config(a.home,'peer').key,peer.key);
  await b.handle('stop');
  await assert.rejects(a.handle('status'));
  await assert.rejects(b.handle('copy'));
  await b.handle('start',opts);
  assert.equal(b.receiver.scope.key,peer.key);
});
test('本地管道启动、中文输入及异常返回均不输出配对密钥',async t=>{
  const home=tmp(),key=newKey();
  putConfig(path.join(home,'.lan-agent'),'host',{key,root:'E:\\测试目录'});
  const p=spawn(process.execPath,['src/desktop.mjs'],{windowsHide:true,env:{...process.env,HOME:home,USERPROFILE:home}});
  t.after(()=>p.stdin.end());
  const reader=createInterface({input:p.stdout});
  const run=async(op,args={})=>{
    const next=once(reader,'line',{signal:AbortSignal.timeout(8000)});
    p.stdin.write(JSON.stringify({id:1,op,args})+'\n');
    const [line]=await next;
    assert.ok(!line.includes(key));
    return JSON.parse(line);
  };
  assert.equal((await run('state')).data.root,'E:\\测试目录');
  assert.ok((await run('pair',{code:'无效'+key})).error);
  assert.ok((await run('read',{kind:'../../.',archive:'abc'})).error);
  assert.equal((await run('state')).data.receiving,false);
});
