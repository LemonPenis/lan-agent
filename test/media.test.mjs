import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {once,EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {AppServer} from '../src/codex.mjs';
import {Desktop} from '../src/desktop.mjs';
import {putConfig} from '../src/store.mjs';
import {validateMedia,receiveOriginals,mediaInputs} from '../src/media.mjs';
import {sampleVideo} from '../src/video.mjs';

const tmp=()=>fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'lan-media-')));
const jpeg='/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAUHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAIAAoAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AmQFZn4AAAAAAAAAD/9k=';
const bytes=Buffer.from(jpeg,'base64');
const image={name:'参考图.jpg',kind:'image',size:bytes.length,thumb:jpeg,frames:[{jpeg,seconds:0}]};

test('目标模型和极高档必须同时可用，不能以其他档位代替',async()=>{
  const check=(id,effort)=>AppServer.prototype.checkRemoteModel.call({call:async()=>({
    data:[{model:id,supportedReasoningEfforts:[{reasoningEffort:effort}]}]
  })});
  await check('gpt-6.3-astra','xhigh');
  await assert.rejects(check('gpt-6.3-astra','high'),/极高/);
  await assert.rejects(check('other','xhigh'),/极高/);
});

async function pair(t,write,execute){
  const root=tmp(),events=new EventEmitter(),ip='127.0.0.1';
  const host=new Desktop(tmp(),(name,data)=>events.emit(name,data),{
    port:0,addresses:()=>[ip],login:async()=>{},execute});
  const sender=new Desktop(tmp(),(name,data)=>events.emit(name,data));
  await host.handle('start',{ip,folder:root,write});
  putConfig(sender.home,'peer',host.receiver.scope);
  t.after(async()=>{await sender.handle('abortSend');await host.stop();});
  const confirm=()=>once(events,'confirm',{signal:AbortSignal.timeout(7000)}).then(([m])=>m);
  return {sender,host,root,events,confirm};
}
test('直聊窗口可发图、同步临时回复、显示附件卡片，且只读不会接收原件',{timeout:15000},async t=>{
  let release;
  const wait=new Promise(r=>{release=r;});
  const {sender,host,root,confirm}=await pair(t,false,async({inputs,emit})=>{
    assert.equal(inputs[1].url,'data:image/jpeg;base64,'+jpeg);
    emit('delta','准备');emit('delta','好了');await wait;emit('agent','**完成**');
  });
  t.after(()=>release());
  const args={prompt:'请看图',media:[image]};
  await assert.rejects(sender.handle('ask',{...args,originals:true}),/只读/);
  const pending=confirm();
  const first=await sender.handle('ask',args);
  assert.equal(first.status,'confirming');
  const {token,prompt}=await pending;
  assert.ok(prompt.includes('参考图.jpg'));
  await host.handle('decide',{token,choice:'once'});
  try{
    await sender.handle('sync');
    const row=sender.list('mirror')[0];
    const copy=await sender.handle('read',{...row,kind:'mirror'});
    assert.equal(copy.partial,'准备好了');
    assert.equal(copy.messages[0].media[0].name,image.name);
    assert.ok(!('frames' in copy.messages[0].media[0]));
  }finally{release();}
  await host.active?.job;await sender.handle('sync');
  assert.equal(sender.list('mirror')[0].status,'completed');
  assert.deepEqual(fs.readdirSync(root),[]);
});
test('必须先批准才能传原件，分块后内容一致，聊天没有操控端的路径',{timeout:16000},async t=>{
  let received;
  const {sender,host,root,confirm}=await pair(t,true,async({inputs,emit})=>{received=inputs;emit('agent','OK');});
  const file=path.join(tmp(),image.name);
  const payload=Buffer.concat([bytes,Buffer.alloc(950000)]);
  fs.writeFileSync(file,payload);
  const args={prompt:'保存图片',media:[{...image,size:payload.length}],originals:true,sources:[file]};
  const denial=confirm(),initial=sender.handle('ask',args);
  await host.handle('decide',{token:(await denial).token,choice:'deny'});
  assert.equal((await initial).status,'declined');
  assert.deepEqual(fs.readdirSync(root),[]);
  const notice=confirm(),sent=sender.handle('ask',args);
  const {token,prompt}=await notice;
  assert.ok(prompt.includes('LAN-Input'));assert.deepEqual(fs.readdirSync(root),[]);
  await host.handle('decide',{token,choice:'once'});
  const result=await sent;
  await host.active?.job;
  const dir=path.join(root,'LAN-Input');
  const folder=path.join(dir,fs.readdirSync(dir)[0]);
  assert.deepEqual(fs.readFileSync(path.join(folder,'1-'+image.name)),payload);
  assert.match(received[0].text,/LAN-Input/);
  assert.ok(!JSON.stringify(result).includes(path.basename(path.dirname(file))));
  assert.ok(!JSON.stringify(received).includes(path.basename(path.dirname(file))));
});
test('图文混发时可只保存图片原件，不读取视频文件，续聊仍对应原图编号',async t=>{
  const turns=[];
  const {sender,host,root,confirm}=await pair(t,true,async({inputs,emit})=>{turns.push(inputs);emit('agent','OK');});
  const file=path.join(tmp(),image.name);fs.writeFileSync(file,bytes);
  const video={...image,name:'仅取样.mp4',kind:'video',size:180*1024*1024};
  const args={prompt:'混合附件',media:[video,image],originals:true,saveKind:'image',sources:['',file]};
  assert.throws(()=>validateMedia([video],true,'image'));
  assert.throws(()=>validateMedia([image],false,'image'));
  assert.throws(()=>validateMedia([image],true,'other'));
  const ask=confirm(),result=sender.handle('ask',args);
  const {token,prompt}=await ask;
  assert.match(prompt,/仅取样\.mp4.*仅预览/);assert.match(prompt,/参考图\.jpg.*保存原件/);
  await host.handle('decide',{token,choice:'once'});
  const sent=await result;await host.active?.job;
  const base=path.join(root,'LAN-Input'),sub=path.join(base,fs.readdirSync(base)[0]);
  assert.deepEqual(fs.readdirSync(sub),['1-'+image.name]);
  assert.match(turns[0][0].text,/未保存原件/);
  assert.match(turns[0][2].text,/附件 2.*LAN-Input/);
  const chat=host.receiver.host.db.read(sent.id);
  assert.deepEqual(chat.messages[0].media.map(m=>m.originals),[false,true]);
  assert.equal(chat.pictures.refs[0].index,2);
  assert.equal(chat.pictures.refs[0].digest.length,64);
});
test('拒绝越界附件名、错误图片、超量输入及异常传输，移除未完成的原件',async()=>{
  for(const change of [{name:'../a.jpg'},{name:'a.exe'},{thumb:'data:'},{frames:[{},{}]}])
    assert.throws(()=>validateMedia([{...image,...change}]));
  assert.throws(()=>validateMedia(Array(5).fill(image)));
  assert.throws(()=>validateMedia([{...image,size:129*1024*1024}],true));
  const root=tmp(),job={},abort=new AbortController();
  const external=tmp();
  fs.symlinkSync(external,path.join(root,'LAN-Input'),'junction');
  assert.throws(()=>receiveOriginals(root,[image],job,abort.signal));
  assert.deepEqual(fs.readdirSync(external),[]);
  fs.unlinkSync(path.join(root,'LAN-Input'));
  const ready=receiveOriginals(root,[image],job,abort.signal);
  assert.throws(()=>job.upload({index:0,offset:0,data:jpeg,sha256:'bad'}));
  await assert.rejects(ready,/校验/);
  assert.deepEqual(fs.readdirSync(path.join(root,'LAN-Input')),[]);
  const waiting=receiveOriginals(root,[image],job,abort.signal);
  abort.abort();
  await assert.rejects(waiting,/取消/);
  assert.deepEqual(fs.readdirSync(path.join(root,'LAN-Input')),[]);
});
test('对本机测试视频取样，按时间顺序交给模型且支持发送原视频',{timeout:25000},async t=>{
  if(process.platform!=='win32'||spawnSync('ffmpeg.exe',['-version'],{windowsHide:true}).status!==0)
    return t.skip('本机未安装 FFmpeg');
  const file=path.join(tmp(),'sample one.mp4');
  const gen=spawnSync('ffmpeg.exe',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=10:d=2','-c:v','mpeg4',file],{windowsHide:true});
  assert.equal(gen.status,0,gen.stderr?.toString());
  const result=await sampleVideo(file);
  const m=validateMedia([{kind:'video',thumb:jpeg,name:path.basename(file),frames:result.frames,size:fs.statSync(file).size}],true);
  assert.deepEqual(m[0].frames.map(f=>f.seconds),[0,0.5,1,1.5]);
  assert.equal(new Set(m[0].frames.map(f=>f.jpeg)).size,4);
  assert.equal(mediaInputs(m).filter(x=>x.type==='image').length,4);
  const {sender,host,root,confirm}=await pair(t,true,async({emit})=>emit('agent','OK'));
  const pending=confirm(),sending=sender.handle('ask',{prompt:'视频',media:m,originals:true,sources:[file]});
  await host.handle('decide',{token:(await pending).token,choice:'once'});
  await sending;await host.active?.job;
  const dir=path.join(root,'LAN-Input');
  assert.deepEqual(fs.readFileSync(path.join(dir,fs.readdirSync(dir)[0],'1-sample one.mp4')),fs.readFileSync(file));
});

test('仅预览只在原会话复用，被拒附件、其他会话和停止接收后均不继承缓存',async t=>{
  const turns=[];
  const {sender,host,root,confirm}=await pair(t,false,async({inputs,cutout,emit})=>{
    assert.equal(cutout,undefined);
    turns.push(inputs.map(item=>item.url||item.text).join('\n'));emit('agent','已看图');
  });
  async function ask(args,choice='once'){
    const next=confirm(),pending=sender.handle('ask',args);
    await host.handle('decide',{token:(await next).token,choice});
    await host.active?.job;
    const sent=await pending;await sender.handle('sync');
    return sender.list('mirror').find(x=>x.id===sent.id);
  }
  const first=await ask({prompt:'看这一张',media:[image]});
  await ask({id:first.id,archive:first.archive,prompt:'新附件',media:[{...image,name:'未同意.jpg'}]},'deny');
  await ask({prompt:'另起会话'});
  await ask({id:first.id,archive:first.archive,prompt:'继续'});
  assert.ok(!turns[1].includes('data:image'));
  assert.ok(turns[2].includes(jpeg)&&!turns[2].includes('未同意'));
  assert.deepEqual(fs.readdirSync(root),[]);
  const cache=host.receiver.host.pictures.cache;
  assert.ok(cache.size);
  await host.stop();
  assert.equal(cache.size,0);
});
