import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {Desktop} from '../src/desktop.mjs';
import {putConfig} from '../src/store.mjs';
import {newKey,request} from '../src/net.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64');
const bmp=Buffer.from('424d3a000000000000003600000028000000010000000100000001001800000000000400000000000000000000000000000000000000ff000000','hex');
const jpg=Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAUHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAIAAoAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AmQFZn4AAAAAAAAAD/9k=','base64');

test('操控端另存原图，记忆选择的目录，保留离线副本并拒绝覆盖或更换格式',{timeout:20000},async t=>{
  const tmp=fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'另存 图片-')));
  const root=path.join(tmp,'项目'),home=path.join(tmp,'被控端'),out=path.join(root,'LAN-Output');
  const ip='127.0.0.1',key=newKey(),sender=new Desktop(path.join(tmp,'操控端'));
  const files={'原图.png':png,'照片.jpg':jpg,'伪装.jpg':png,'说明.txt':png,'动图.gif':gif,'颜色.bmp':bmp};
  const host=new Desktop(home,()=>{},{port:0,addresses:()=>[ip],login:async()=>{},
    execute:async({emit})=>emit('agent','已完成'+Object.keys(files).map(name=>'\nLAN_FILE: LAN-Output/'+name).join(''))});
  t.after(async()=>{await host.stop();fs.rmSync(tmp,{recursive:true,force:true});});
  fs.mkdirSync(out,{recursive:true});
  for(const [name,bytes] of Object.entries(files))fs.writeFileSync(path.join(out,name),bytes);
  putConfig(home,'host',{root,ip,key,desktop:true,scoped:true,paired:true});
  await host.handle('start',{folder:root,ip,direct:true});
  putConfig(sender.home,'peer',{ip,key,port:host.receiver.scope.port});
  const {id}=await sender.handle('ask',{prompt:'生成图片'});
  await host.active?.job;
  await sender.handle('sync');
  const {archive}=sender.list('mirror')[0];
  const read=()=>sender.handle('read',{kind:'mirror',archive,id});
  const [first,photo,fake,txt,...others]=(await read()).messages.at(-1).files;
  const folder=path.join(tmp,'本机存放 目录'),target=path.join(folder,'透明 图.PNG');
  fs.mkdirSync(folder);
  const input={id,archive,file:first.id};
  const save=(target,extra={})=>sender.handle('saveImage',{...input,target,...extra});
  assert.equal(await sender.handle('imageFolder'),'');
  await assert.rejects(save(target),/未找到已下载图片/);
  await assert.rejects(request(sender.peer,{op:'saveImage',...input,target}));
  await assert.rejects(request(sender.peer,{op:'imageFolder'}));
  assert.equal(fs.existsSync(target),false);
  const cache=await sender.handle('download',input);
  for(const file of others){
    await sender.handle('download',{...input,file:file.id});
    const name=path.join(tmp,file.name);
    await save(name,{file:file.id});
    assert.deepEqual(fs.readFileSync(name),files[file.name]);
  }
  for(const file of [photo,fake,txt])await sender.handle('download',{...input,file:file.id});
  for(const extra of [{archive:'unknown'},{id:randomUUID()},{file:randomUUID()},{file:txt.id}])
    await assert.rejects(save(target,extra));
  const alias=path.join(tmp,'目录链接');
  fs.symlinkSync(folder,alias,'junction');
  for(const invalid of [undefined,'相对路径.png',path.join(tmp,'缺失','图.png'),target+'.exe',target+'.jpg',
                         path.join(alias,'链接.png'),path.join(path.dirname(cache.path),'缓存.png'),
                         path.join(folder,'CON.png'),target+':data.png',folder+path.sep+'..'+path.sep+'图.png'])
    await assert.rejects(save(invalid));
  await assert.rejects(save(path.join(folder,'伪装.jpg'),{file:fake.id}),/图片内容/);
  assert.deepEqual(fs.readdirSync(folder),[]);
  assert.deepEqual(await save(target),{path:target,size:png.length});
  assert.deepEqual(fs.readFileSync(target),png);
  assert.deepEqual(fs.readFileSync(cache.path),png);
  assert.equal(await new Desktop(sender.home).handle('imageFolder'),folder);
  const existing=path.join(tmp,'不能覆盖.png');
  fs.writeFileSync(existing,'原文件');
  await assert.rejects(save(existing),/同名/);
  assert.equal(fs.readFileSync(existing,'utf8'),'原文件');
  assert.equal(await sender.handle('imageFolder'),folder);
  for(const text of [JSON.stringify(await read()),await sender.handle('export'),await host.handle('export')])
    assert.ok(!text.includes('本机存放')&&!text.includes('透明 图'));
  await host.stop();
  await sender.handle('forget');
  const offline=path.join(folder,'断线后.jpeg');
  await save(offline,{file:photo.id});
  assert.deepEqual(fs.readFileSync(offline),jpg);
  fs.linkSync(cache.path,path.join(tmp,'硬链接.png'));
  await assert.rejects(save(path.join(folder,'非法.png')));
  assert.equal(fs.readdirSync(folder).length,2);
  fs.renameSync(folder,folder+' 移走');
  assert.equal(await sender.handle('imageFolder'),'');
});
