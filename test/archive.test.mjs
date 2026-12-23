import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once,EventEmitter} from 'node:events';
import {randomBytes,createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {Desktop} from '../src/desktop.mjs';
import {putConfig} from '../src/store.mjs';
import {inventory,writeArchive,downloadProject} from '../src/archive.mjs';

const tmp=()=>fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'lan-zip-')));
test('整包下载独立授权，保留媒体和空目录，禁止越界并验证 Windows 解压结果',{timeout:25000},async t=>{
  const root=tmp(),other=tmp(),events=new EventEmitter(),ip='127.0.0.1';
  const host=new Desktop(tmp(),(name,data)=>events.emit(name,data),{port:0,addresses:()=>[ip],login:async()=>{}});
  const sender=new Desktop(tmp());
  await host.handle('start',{ip,folder:root,write:false});
  t.after(()=>host.stop());
  putConfig(sender.home,'peer',host.receiver.scope);
  host.trustDevice=true;
  fs.mkdirSync(path.join(root,'素材'));
  fs.mkdirSync(path.join(root,'空目录'));
  fs.mkdirSync(path.join(root,'.git'));
  const media=randomBytes(880000);
  fs.writeFileSync(path.join(root,'素材','示例.mp4'),media);
  fs.writeFileSync(path.join(root,'note.txt'),'完成');
  for(const p of ['.env','signing.pem','credentials.json','.git/config'])fs.writeFileSync(path.join(root,p),'skip');
  fs.writeFileSync(path.join(other,'outside'),'skip');
  fs.linkSync(path.join(other,'outside'),path.join(root,'link.txt'));
  fs.symlinkSync(other,path.join(root,'redirect'),'junction');
  const target=path.join(sender.home,'项目.zip');
  const confirm=()=>once(events,'confirm',{signal:AbortSignal.timeout(6000)}).then(([m])=>m);
  const first=confirm(),denied=assert.rejects(sender.handle('projectZip',{target}),/未批准/);
  const question=await first;
  assert.equal(question.archive,true);
  assert.match(question.prompt,/2 个文件/);
  await host.handle('decide',{token:question.token,choice:'session'});
  await denied;
  assert.equal(fs.existsSync(target),false);
  const next=confirm(),done=sender.handle('projectZip',{target});
  const second=await next;
  const zip=host.receiver.archive;
  assert.throws(()=>zip.handle({op:'zipRead',id:second.id,offset:0}),/未获准/);
  assert.equal((await sender.handle('status')).busy,true);
  await host.handle('decide',{token:second.token,choice:'once'});
  const result=await done;
  assert.equal(result.count,2);assert.equal(result.skipped,6);
  assert.equal(zip.active,null);
  assert.equal(fs.readdirSync(host.home).some(name=>name.startsWith('zip-')),false);
  await assert.rejects(sender.handle('projectZip',{target}),/尚不存在/);
  if(process.platform==='win32'){
    const run=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$ErrorActionPreference="Stop";Add-Type -AssemblyName System.IO.Compression.FileSystem;[IO.Compression.ZipFile]::ExtractToDirectory($env:LAN_ZIP,$env:LAN_OUT)'],
    {env:{...process.env,LAN_ZIP:target,LAN_OUT:path.join(other,'extract')},windowsHide:true,encoding:'utf8'});
    assert.equal(run.status,0,run.stderr);
    const out=path.join(other,'extract');
    assert.deepEqual(fs.readdirSync(out).sort(),['note.txt','素材','空目录'].sort());
    assert.deepEqual(fs.readFileSync(path.join(out,'素材','示例.mp4')),media);
    assert.equal(fs.readFileSync(path.join(out,'note.txt'),'utf8'),'完成');
  }
  const last=confirm(),stopped=assert.rejects(sender.handle('projectZip',{target:path.join(other,'cancel.zip')}),/已取消/);
  await last;await sender.handle('cancelDownloads');await stopped;
  assert.equal(zip.active,null);assert.equal(host.pending,null);
});
test('授权后替换文件、校验失败或旧版被控端均不会生成可下载文件',async()=>{
  const root=tmp(),file=path.join(root,'a.txt'),signal=new AbortController().signal;
  fs.writeFileSync(file,'before');
  const snap=await inventory(root,signal);
  fs.writeFileSync(file,'after');
  await assert.rejects(writeArchive(root,snap,path.join(tmp(),'test.zip'),signal),/变化/);
  const target=path.join(tmp(),'download.zip'),id=randomUUID();
  await assert.rejects(downloadProject(async()=>({}),target,signal,()=>{}),/0.5.0/);
  const fake=async({op})=>({info:{projectZip:1},zipStart:{id},zipStatus:{state:'ready',size:22,
    sha256:createHash('sha256').update('wrong').digest('hex')},zipRead:Buffer.alloc(22).toString('base64')})[op];
  await assert.rejects(downloadProject(fake,target,signal,()=>{}),/校验失败/);
  assert.deepEqual(fs.readdirSync(path.dirname(target)),[]);
});
