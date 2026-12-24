import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {stageUpdate,applyUpdate,acknowledge} from '../src/update.mjs';
import {Desktop} from '../src/desktop.mjs';

const tmp=()=>fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'lan-update-')));
const image=data=>({image:data.toString('base64'),sha256:createHash('sha256').update(data).digest('hex')});
test('已发布清单由内置公钥签名，修改版本或清单后不能通过',()=>{
  const read=file=>fs.readFileSync(new URL('../'+file,import.meta.url),'utf8').replaceAll('\r\n','\n');
  const xml=read('desktop/publisher.xml');
  assert.doesNotMatch(xml,/<D>|<P>|<Q>/);
  const key=createPublicKey({format:'jwk',key:{kty:'RSA',n:xml.match(/<Modulus>([^<]+)/)[1],e:xml.match(/<Exponent>([^<]+)/)[1]}});
  const manifest=read('updates/release.txt'),sig=Buffer.from(read('updates/release.sig').trim(),'base64');
  assert.ok(verify('sha256',Buffer.from(manifest),key,sig));
  assert.ok(!verify('sha256',Buffer.from(manifest+'changed'),key,sig));
});
test('更新只通过本机窗口触发，传输或接收期间不能排队重启',async()=>{
  const app=new Desktop(tmp());
  app.jobs.set('test',true);
  await assert.rejects(app.handle('queueUpdate'),/请先结束/);
  app.jobs.clear();app.receiver={};
  await assert.rejects(app.handle('queueUpdate'),/请先结束/);
});
test('替换程序保留配置，暂存文件变化或新版启动失败时回退',async()=>{
  const home=tmp(),target=path.join(home,'LAN-Agent.exe'),config=path.join(home,'settings');
  fs.writeFileSync(config,'saved');
  const newer=image(Buffer.from('MZnew'));
  for(const scenario of ['success','changed','earlyExit']){
    fs.writeFileSync(target,'MZold');
    const job=stageUpdate(target,home,newer);
    if(scenario==='changed')fs.appendFileSync(job.staged,'x');
    const calls=[];
    const result=await applyUpdate(job,async({id},rollback)=>{
      calls.push(rollback);
      assert.equal(fs.readFileSync(target,'utf8'),rollback?'MZold':'MZnew');
      if(!rollback&&scenario==='earlyExit')return false;
      if(!rollback)acknowledge(home,id);
      return true;
    });
    assert.equal(result,scenario==='success');
    assert.deepEqual(calls,scenario==='success'?[false]:scenario==='changed'?[true]:[false,true]);
    assert.equal(fs.readFileSync(config,'utf8'),'saved');
    assert.deepEqual(fs.readdirSync(home).sort(),['LAN-Agent.exe','settings']);
  }
  assert.throws(()=>stageUpdate(target,home,{...newer,sha256:'bad'}),/不完整/);
});
function stagedUpdate(){
  const home=tmp(),target=path.join(home,'LAN-Agent.exe');
  fs.writeFileSync(target,'MZold');
  return stageUpdate(target,home,image(Buffer.from('MZnew')));
}
test('替换前校验当前程序和备份，不覆盖并发安装或启动被修改的文件',async()=>{
  for(const changed of ['target','backup']){
    const job=stagedUpdate(),calls=[];
    fs.writeFileSync(job[changed],'MZbad');
    const ok=await applyUpdate(job,async({target},rollback)=>{
      calls.push([rollback,fs.readFileSync(target,'utf8')]);
      return true;
    });
    assert.equal(ok,false);
    assert.equal(fs.existsSync(job.staged),false);
    if(changed==='target'){
      assert.deepEqual(calls,[]);
      assert.equal(fs.readFileSync(job.target,'utf8'),'MZbad');
      assert.equal(fs.readFileSync(job.backup,'utf8'),'MZold');
    }else{
      assert.deepEqual(calls,[[true,'MZold']]);
      assert.equal(fs.readFileSync(job.target,'utf8'),'MZold');
    }
  }
});
test('回退前再次校验备份和目标，恢复未完成时保留副本',async()=>{
  for(const changed of ['backup','target','rollbackLaunch']){
    const job=stagedUpdate(),calls=[];
    const ok=await applyUpdate(job,async({target},rollback)=>{
      calls.push([rollback,fs.readFileSync(target,'utf8')]);
      if(rollback)throw Error('旧版启动失败');
      if(changed!=='rollbackLaunch')fs.writeFileSync(job[changed],'MZbad');
      return false;
    });
    assert.equal(ok,false);
    assert.deepEqual(calls,changed==='rollbackLaunch'?[[false,'MZnew'],[true,'MZold']]:[[false,'MZnew']]);
    assert.equal(fs.readFileSync(job.target,'utf8'),{backup:'MZnew',target:'MZbad',rollbackLaunch:'MZold'}[changed]);
    assert.equal(fs.readFileSync(job.backup,'utf8'),changed==='backup'?'MZbad':'MZold');
    assert.equal(fs.existsSync(job.staged),false);
  }
});
function compile(home,name,source){
  fs.writeFileSync(path.join(home,name+'.cs'),source);
  const compiler=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const r=spawnSync(compiler,['/nologo','/target:winexe','/out:'+name+'.exe',name+'.cs'],{cwd:home,windowsHide:true,encoding:'utf8'});
  assert.equal(r.status,0,r.stdout);
  return fs.readFileSync(path.join(home,name+'.exe'));
}
test('在临时目录替换并实际启动独立 Windows 测试程序，收到就绪信号',{skip:process.platform!=='win32',timeout:30000},async()=>{
  const home=tmp(),target=path.join(home,'Test.exe');
  fs.writeFileSync(target,'MZold');
  const exe=compile(home,'Ready',[
    'using System;using System.IO;using System.Threading;',
    'class Ready { static void Main(){',
    'var id=Guid.Parse(Environment.GetEnvironmentVariable("LAN_AGENT_RESTART_ID"));',
    'File.WriteAllText("update-"+id+".ok","ready");Thread.Sleep(700);}}'
  ].join('\n'));
  assert.equal(await applyUpdate(stageUpdate(target,home,image(exe))),true);
  assert.deepEqual(fs.readFileSync(target),exe);
});
test('Windows 新版在就绪前退出，自动恢复并启动原程序',{skip:process.platform!=='win32',timeout:30000},async()=>{
  const home=tmp(),target=path.join(home,'Old.exe'),marker=path.join(home,'restored');
  const old=compile(home,'Old',[
    'using System;using System.IO;',
    'class Old { static void Main(){',
    'File.WriteAllText("restoring",Environment.GetEnvironmentVariable("LAN_AGENT_RESTART_ID"));',
    'File.Move("restoring","restored");}}'
  ].join('\n'));
  const failed=compile(home,'Failed','class Failed {static int Main(){return 1;}}');
  const job=stageUpdate(target,home,image(failed));
  assert.equal(await applyUpdate(job),false);
  for(let i=0;i<100&&!fs.existsSync(marker);i++)await sleep(50);
  assert.equal(fs.readFileSync(marker,'utf8'),'rollback');
  assert.deepEqual(fs.readFileSync(target),old);
  assert.equal(fs.existsSync(job.staged),false);
  assert.equal(fs.existsSync(job.backup),false);
});
