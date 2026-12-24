import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Diagnostics} from '../src/diagnostics.mjs';

const tmp=()=>mkdtempSync(join(tmpdir(),'LAN 诊断-'));
const secret='勿公开 10.92.77.4 D:\\private\\test.txt local-token-123';
const privateText=/勿公开|10\.92\.77\.4|private|local-token|test\.txt|example\.invalid/;

test('诊断仅持久化白名单字段，重启后能导出匿名设备状态和连接失败类别',()=>{
  const home=tmp(),log=new Diagnostics(home);
  log.record('startup');
  log.record('manage',{index:2,action:'direct',name:secret,key:secret,ip:secret});
  log.record('presence',{index:1,online:true,direct:true,changed:false});
  log.record('pausePeer',{ok:true});
  for(const code of ['ECONNREFUSED','ETIMEDOUT','EHOSTUNREACH','EPEERAUTH','ENOTPAIRED','EPEERSCOPE']){
    log.record('reconnect',{error:Object.assign(Error(secret),{code}),durationMs:312});
  }
  log.record('status',{error:secret});
  log.record('ask',{ok:false,error:Error('无法连接被控端。ECONNRESET '+secret),prompt:secret,id:secret});
  log.record('heartbeat',{changed:true,durationMs:secret,direct:secret,action:secret,index:secret});
  log.record('constructor',{ok:true});
  log.record(secret);
  const raw=readFileSync(join(home,'diagnostics.jsonl'),'utf8');
  assert.doesNotMatch(raw,privateText);
  assert.doesNotMatch(raw,/constructor/);
  const report=new Diagnostics(home).report({
    ips:[secret],peer:secret,peerName:secret,task:secret,root:secret,plugin:secret,name:secret,
    peerOnline:false,peerDirect:true,receiving:true,write:false,direct:true,
    controllers:[
      {online:true,auto:true,busy:true,ip:secret,name:secret,windowOpen:true,paused:false},
      {online:false,auto:false,busy:false,key:secret,id:secret,windowOpen:secret,paused:secret}
    ]
  },'0.7.1');
  assert.doesNotMatch(report,privateText);
  for(const label of ['LAN Agent 0.7.1','窗口启动','开启直连','检查在线状态','暂停连接',
    '操控端 #1    在线 是    直连 是    忙碌 是','操控端 #2    在线 否    直连 否    忙碌 否',
    '窗口心跳 是    暂停 否','任务端口拒绝连接','超时','网络不可达','原配对身份未通过验证','未保存配对',
    '不支持项目隔离','未分类异常','失败','连接中断','312 ms']){
    assert.ok(report.includes(label),label);
  }
});

test('导出时再次过滤已损坏或伪造的日志字段，不能注入文本',()=>{
  const home=tmp(),log=new Diagnostics(home);
  const rows=[
    {at:Date.now(),event:'status',ok:false,index:secret,reason:secret,action:secret,durationMs:secret},
    {at:Date.now(),event:'__proto__',ok:true},
    {at:Date.now(),event:'reconnect',ok:true,action:'constructor',online:secret},
    {at:secret,event:'startup',ok:true},
    {at:Date.now(),event:secret,ok:false}
  ];
  writeFileSync(join(home,'diagnostics.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n')+'\ninvalid JSON');
  const report=log.report({controllers:[null]},secret);
  assert.doesNotMatch(report,privateText);
  assert.doesNotMatch(report,/constructor|__proto__|窗口启动|invalid JSON/);
  assert.match(report,/检查连接.+未分类异常/);
  assert.match(report,/一键续连.+成功/);
});

test('日志轮转只留两份，按时间顺序导出最近 300 条。写入失败不影响连接',()=>{
  const home=tmp(),log=new Diagnostics(home);
  const file=join(home,'diagnostics.jsonl');
  function full(event){
    const data=JSON.stringify({at:Date.now(),event,ok:true})+'\n';
    writeFileSync(file,data.padEnd(64*1024,'\n'));
  }
  full('startup');
  log.record('online');
  assert.match(log.report(),/窗口启动[\s\S]+上线/);
  full('pausePeer');
  log.record('reconnect');
  assert.match(log.report(),/暂停连接[\s\S]+一键续连/);
  assert.doesNotMatch(log.report(),/窗口启动/);
  for(let i=0;i<304;i++)log.record('heartbeat');
  const report=log.report();
  assert.equal(report.match(/在线心跳/g).length,300);
  assert.doesNotMatch(report,/暂停连接|一键续连/);
  assert.equal(readdirSync(home).length,2);
  for(const name of readdirSync(home))assert.ok(statSync(join(home,name)).size<=64*1024);
  const invalid=new Diagnostics(file);
  assert.doesNotThrow(()=>invalid.record('reconnect',{error:Error(secret)}));
  assert.match(invalid.report(),/写入失败/);
  assert.doesNotMatch(invalid.report(),privateText);
});
