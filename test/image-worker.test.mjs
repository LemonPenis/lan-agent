import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {crc32,deflateSync,inflateSync} from 'node:zlib';
import {Desktop} from '../src/desktop.mjs';
import {putConfig} from '../src/store.mjs';
import {newKey,request} from '../src/net.mjs';
import {Pictures,render} from '../src/images.mjs';
import {thumbnailPNG} from '../src/thumbnail.mjs';

// Generate a tiny RGBA fixture. No files from the host profile are needed.
const signature=Buffer.from('89504e470d0a1a0a','hex');
function chunk(type,data){
  const block=Buffer.alloc(12+data.length);
  block.writeUInt32BE(data.length);
  block.write(type,4,'ascii');data.copy(block,8);
  block.writeUInt32BE(crc32(block.subarray(4,-4)),block.length-4);
  return block;
}
function raster(w,h){
  const header=Buffer.alloc(13);
  header.writeUInt32BE(w);header.writeUInt32BE(h,4);
  header[8]=8;header[9]=6;
  const pixels=Buffer.alloc((1+w*4)*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    pixels.writeUInt32BE(x===7?0x22446680:0x224466ff,y*(1+w*4)+1+4*x);
  }
  return Buffer.concat([signature,chunk('IHDR',header),chunk('tEXt',Buffer.from('Note\0no-metadata-copy')),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
// Recover RGBA samples from a non-interlaced PNG, including all five row filters.
function decode(bytes,w,h){
  assert.deepEqual(bytes.subarray(0,8),signature);
  assert.equal(bytes.readUInt32BE(16),w);assert.equal(bytes.readUInt32BE(20),h);
  assert.deepEqual([...bytes.subarray(24,29)],[8,6,0,0,0]);
  assert.ok(!bytes.includes('no-metadata-copy'));
  const parts=[];
  for(let p=8;p<bytes.length;){
    const end=p+8+bytes.readUInt32BE(p);
    assert.equal(crc32(bytes.subarray(p+4,end)),bytes.readUInt32BE(end));
    if(bytes.toString('ascii',p+4,p+8)==='IDAT')parts.push(bytes.subarray(p+8,end));
    p=end+4;
  }
  const row=w*4,raw=inflateSync(Buffer.concat(parts),{maxOutputLength:(row+1)*h});
  assert.equal(raw.length,(row+1)*h);
  const out=Buffer.alloc(row*h);
  for(let y=0;y<h;y++){
    const f=raw[y*(row+1)];
    assert.ok(f<=4);
    for(let x=0;x<row;x++){
      const i=y*row+x,a=x>=4?out[i-4]:0,b=y?out[i-row]:0,c=y&&x>=4?out[i-row-4]:0;
      const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);
      const paeth=pa<=pb&&pa<=pc?a:pb<=pc?b:c;
      out[i]=raw[i+y+1]+[0,a,b,(a+b)>>1,paeth][f];
    }
  }
  return (x,y)=>[...out.subarray(y*row+4*x,y*row+4*x+4)];
}

const exe=path.resolve('dist','LAN-Agent.exe');
function built(){
  if(process.platform!=='win32'||!fs.existsSync(exe))return false;
  const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const version=execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
    '(Get-Item -LiteralPath $env:LAN_AGENT_TEST_EXE).VersionInfo.FileVersion'],
    {encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,LAN_AGENT_TEST_EXE:exe}});
  return version.trim()===JSON.parse(fs.readFileSync('package.json','utf8')).version+'.0';
}

test('Windows 内嵌图像组件从已保存原件续聊，输出透明 PNG、孔洞、原始透明度及 JPEG 预览',
  {timeout:60000},async t=>{
  if(!built())return t.skip('请先运行 scripts/build.ps1 -Preview 生成当前版本的 dist/LAN-Agent.exe');
  const tmp=fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'图片组件-')));
  const root=path.join(tmp,'project'),folder=randomUUID(),dir=path.join(root,'LAN-Input',folder);
  fs.mkdirSync(dir,{recursive:true});
  for(const [key,value] of Object.entries({LAN_AGENT_UI:exe,HOME:tmp,USERPROFILE:tmp})){
    const before=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before;});
  }
  const source=raster(32,32),ref='LAN-Input/'+folder+'/1-test.png';
  fs.writeFileSync(path.join(root,ref),source);
  const signal=new AbortController().signal;
  const preview=await render({preview:true},source,signal);
  assert.ok(preview.length<1500001);
  assert.equal(preview.readUInt16BE(0),0xffd8);assert.equal(preview.readUInt16BE(preview.length-2),0xffd9);
  assert.ok(!preview.includes('no-metadata-copy'));
  const media=[{name:'test.png',kind:'image',size:source.length}],requestId=randomUUID();
  const chat={id:randomUUID(),messages:[{role:'user',requestId,approved:true,media}]};
  const pictures=new Pictures(root,true,()=>{});
  pictures.remember(chat,media,[ref],{requestId,hashes:[createHash('sha256').update(source).digest('hex')]});
  const context=await new Pictures(root,true,()=>{}).context(chat,[],[],{},signal);
  assert.ok(context.inputs.some(x=>x.type==='image'&&x.url.startsWith('data:image/jpeg;base64,/9j/')));
  const polygons=[[[125,125],[875,125],[875,875],[125,875]],[[375,375],[625,375],[625,625],[375,625]]];
  const saved=await context.cutout({image:1,polygons});
  assert.match(saved,/^LAN-Output\/[^/]+\.png$/);
  const pixel=decode(fs.readFileSync(path.join(root,saved)),32,32);
  assert.deepEqual(pixel(1,1),[0,0,0,0]);
  assert.deepEqual(pixel(16,16),[0,0,0,0]);
  assert.deepEqual(pixel(8,8),[34,68,102,255]);
  assert.equal(pixel(7,8)[3],128);
  const diagonal=decode(await render({polygons:[[[0,0],[1000,0],[0,1000]]]},preview,signal),32,32);
  assert.ok(Array.from({length:32},(_,x)=>diagonal(x,10)[3]).some(a=>a>0&&a<255));
  const invalid=[[[0,0],[0,999],[1001,999]]];
  await assert.rejects(context.cutout({image:1,polygons:invalid}));
  await assert.rejects(render({polygons:invalid},source,signal),{code:'EIMAGERENDER'});
  await assert.rejects(render({preview:true},Buffer.from('invalid'),signal),{code:'EIMAGERENDER'});
  assert.deepEqual(fs.readFileSync(path.join(root,ref)),source);
  assert.equal(fs.readdirSync(path.join(root,'LAN-Output')).length,1);
});

test('操控端发送原图，重开被控端后读取同会话并抠图，自动发布并下载，拒绝篡改',{timeout:25000},async t=>{
  if(!built())return t.skip('需先构建当前版本的 Windows 桌面程序');
  const prior=process.env.LAN_AGENT_UI;
  process.env.LAN_AGENT_UI=exe;
  const tmp=()=>fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'原件续聊-')));
  const home=tmp(),sender=new Desktop(tmp()),root=tmp(),ip='127.0.0.1',key=newKey();
  const photos=[],results=[];
  const options={addresses:()=>[ip],port:0,login:async()=>{},execute:async({prompt,inputs,cutout,emit})=>{
    photos.push(inputs.filter(i=>i.type==='image').length);
    if(prompt==='抠图'){
      assert.ok(cutout);
      results.push(await cutout({image:1,polygons:[[[80,100],[900,100],[800,900],[100,900]]]}));
    }else if(prompt==='再试')assert.equal(cutout,undefined);
    emit('agent','完成');
  }};
  let host=new Desktop(home,()=>{},options);
  t.after(async()=>{
    await host.stop();
    if(prior===undefined)delete process.env.LAN_AGENT_UI;else process.env.LAN_AGENT_UI=prior;
  });
  putConfig(home,'host',{root,ip,key,controller:'测试电脑',desktop:true,scoped:true,paired:true});
  await host.handle('start',{folder:root,ip,write:true,direct:true});
  options.port=host.receiver.scope.port;
  putConfig(sender.home,'peer',{ip,key,port:options.port});
  const source=raster(32,32),name='测试图.png',file=path.join(tmp(),name);
  fs.writeFileSync(file,source);
  const jpeg=(await render({preview:true},source,new AbortController().signal)).toString('base64');
  const media=[{name,size:source.length,kind:'image',thumb:jpeg,frames:[{seconds:0,jpeg}]}];
  const {id}=await sender.handle('ask',{prompt:'看图',media,originals:true,sources:[file]});
  await host.active?.job;
  await sender.handle('sync');
  const {archive}=sender.list('mirror')[0];
  const inbox=host.list('inbox')[0];
  const local=await host.handle('read',{kind:'inbox',...inbox});
  const folder=local.messages.find(m=>m.inputFolder)?.inputFolder;
  assert.ok(folder);
  const dir=await host.handle('inputDirectory',{id,archive:inbox.archive,folder});
  await assert.rejects(host.handle('inputDirectory',{id,archive:inbox.archive,folder:randomUUID()}));
  const original=path.join(dir,'1-'+name);
  assert.deepEqual(fs.readFileSync(original),source);
  await host.stop();
  host=new Desktop(home,()=>{},options);
  await host.handle('resume');
  await sender.handle('ask',{id,archive,prompt:'抠图'});
  await host.active?.job;
  await sender.handle('sync');
  const mirror=await sender.handle('read',{kind:'mirror',id,archive});
  assert.equal(mirror.status,'completed');
  assert.equal(results.length,1);
  assert.ok(!JSON.stringify(mirror).includes('digest'));
  const published=mirror.messages.at(-1).files[0];
  assert.equal(published.name,path.basename(results[0]));
  const out=await sender.handle('download',{id,archive,file:published.id});
  assert.deepEqual(fs.readFileSync(out.path),fs.readFileSync(path.join(root,results[0])));
  assert.equal(decode(fs.readFileSync(out.path),32,32)(0,0)[3],0);
  const copy=await sender.handle('read',{kind:'mirror',id,archive});
  assert.equal(copy.messages.at(-1).files[0].local,true);
  const localPreview={kind:'mirror',id,archive,file:published.id,local:true};
  assert.equal(await sender.handle('downloadDirectory',localPreview),path.dirname(out.path));
  await assert.rejects(sender.handle('previewImage',{...localPreview,kind:'inbox'}));
  const replaced=Buffer.from(source);replaced[78]^=1;
  fs.writeFileSync(original,replaced);
  await sender.handle('ask',{id,archive,prompt:'再试'});
  await host.active?.job;
  assert.deepEqual(photos,[1,1,0]);
  assert.equal(host.list('inbox')[0].status,'completed');
  const report=await host.handle('export');
  assert.ok(report.includes('保存原件')&&report.includes('续聊读取图片')&&report.includes('轮廓抠图'));
  assert.ok(!report.includes(name)&&!report.includes(folder)&&!report.includes(key));
  await host.stop();
  await sender.handle('forget');
  const offline=await sender.handle('previewImage',localPreview);
  assert.equal(decode(Buffer.from(offline.png,'base64'),32,32)(0,0)[3],0);
  await assert.rejects(sender.handle('previewImage',{...localPreview,local:false}));
  fs.linkSync(out.path,path.join(path.dirname(out.path),'link.png'));
  await assert.rejects(sender.handle('previewImage',localPreview));
  await assert.rejects(sender.handle('downloadDirectory',localPreview));
});

test('图片卡片仅接受尺寸受限的 RGBA PNG，剔除元数据并拒绝错误校验和异常压缩内容',()=>{
  const source=raster(32,32);
  const pixel=decode(Buffer.from(thumbnailPNG(source).png,'base64'),32,32);
  assert.equal(pixel(7,8)[3],128);
  const corrupt=Buffer.from(source);corrupt[30]^=1;
  for(const data of [corrupt,raster(721,1),Buffer.from('https://invalid.example/a.png'),
    Buffer.concat([source,Buffer.from('extra')]),
    Buffer.concat([source.subarray(0,33),chunk('IDAT',deflateSync(Buffer.alloc(1_000_000))),source.subarray(-12)])])
    assert.throws(()=>thumbnailPNG(data));
});

test('已发布图片按需显示透明预览，兼容旧会话，拒绝跨会话、跨设备和原图篡改',{timeout:25000},async t=>{
  if(!built())return t.skip('需先构建当前版本的 Windows 桌面程序');
  const prior=process.env.LAN_AGENT_UI;
  process.env.LAN_AGENT_UI=exe;
  const tmp=()=>fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'缩略图-')));
  const root=tmp(),home=tmp(),ip='127.0.0.1',key=newKey(),sender=new Desktop(tmp());
  const other={ip,key:newKey(),identity:randomUUID()};
  const host=new Desktop(home,()=>{},{port:0,addresses:()=>[ip],login:async()=>{},
    execute:async({emit})=>emit('agent','结果\nLAN_FILE: LAN-Output/结果.png\nLAN_FILE: LAN-Output/旧图.png\nLAN_FILE: LAN-Output/说明.txt')});
  t.after(async()=>{
    await host.stop();
    if(prior===undefined)delete process.env.LAN_AGENT_UI;else process.env.LAN_AGENT_UI=prior;
  });
  const out=path.join(root,'LAN-Output'),small=path.join(out,'结果.png'),big=path.join(out,'旧图.png');
  fs.mkdirSync(out);
  const source=raster(32,32),stamp=new Date(1700000000000);
  fs.writeFileSync(small,source);fs.utimesSync(small,stamp,stamp);
  fs.writeFileSync(big,raster(1600,900));fs.writeFileSync(path.join(out,'说明.txt'),'test');
  putConfig(home,'host',{root,ip,key,desktop:true,scoped:true,paired:true,controllers:[
    {id:'lan-agent-1',key,name:'操控端',ip},{id:other.identity,key:other.key,name:'另一台',ip}
  ]});
  await host.handle('start',{folder:root,ip,direct:true});
  other.port=host.receiver.scope.port;
  putConfig(sender.home,'peer',{ip,key,port:other.port});
  const {id}=await sender.handle('ask',{prompt:'预览'});
  await host.active?.job;
  const db=host.receiver.main.db,entry=db.read(id);
  const [first,old,txt]=entry.messages.at(-1).files;
  assert.ok(first.digest);
  delete old.digest;db.commit(entry); // Simulate a publication from 0.7.2.
  const sync=await request(sender.peer,{op:'sync',id,since:0});
  assert.deepEqual(Object.keys(sync.messages.at(-1).files[0]).sort(),['id','name','size']);
  const {archive}=sender.list('mirror')[0];
  const input={kind:'mirror',archive,id,file:first.id};
  const local={...input,kind:'inbox',archive:host.list('inbox')[0].archive};
  const preview=await sender.handle('previewImage',input);
  assert.deepEqual(Object.keys(preview),['png']);
  assert.deepEqual(preview,await host.handle('previewImage',local));
  assert.equal(decode(Buffer.from(preview.png,'base64'),32,32)(7,5)[3],128);
  const legacy=await sender.handle('previewImage',{...input,file:old.id});
  const scaled=Buffer.from(legacy.png,'base64');
  assert.ok(scaled.length<=600*1024);
  decode(scaled,720,405);
  assert.equal(fs.existsSync(path.join(sender.home,'mirror',archive,'downloads')),false);
  const second=await sender.handle('ask',{prompt:'新会话'});
  await host.active?.job;
  const cmd={op:'previewImage',id,file:first.id};
  await assert.rejects(request(other,cmd));
  await assert.rejects(request(sender.peer,{...cmd,id:second.id}));
  for(const file of [txt.id,randomUUID(),'LAN-Output/结果.png'])await assert.rejects(request(sender.peer,{...cmd,file}));
  await assert.rejects(sender.handle('previewImage',{...input,archive:'not-current'}));
  // Preserve the size and timestamp to exercise the digest, even on a cache hit.
  const replaced=Buffer.from(source);replaced[55]^=1;
  fs.writeFileSync(small,replaced);fs.utimesSync(small,stamp,stamp);
  await assert.rejects(sender.handle('previewImage',input),/图片预览不可用/);
  await assert.rejects(host.handle('previewImage',local),/图片预览不可用/);
  fs.appendFileSync(big,'!');
  await assert.rejects(request(sender.peer,{...cmd,file:old.id}),/图片预览不可用/);
  fs.unlinkSync(small);
  await assert.rejects(request(sender.peer,cmd),e=>!e.message.includes(root)&&!e.message.includes('结果.png'));
});
