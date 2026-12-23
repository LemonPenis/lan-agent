import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createDeflateRaw,crc32} from 'node:zlib';
import {Readable} from 'node:stream';
import {setTimeout as sleep,setImmediate as tick} from 'node:timers/promises';
import {verifyDir,safePart} from './project.mjs';
import {uuid} from './store.mjs';

const maxInput=2*1024**3,maxOutput=maxInput+64*1024**2,block=768*1024;
const sensitive=/^(?:credentials?|secrets?|auth|tokens?|private[-_]key)(?:\.|$)|^id_(rsa|dsa|ed25519|ecdsa)(?:\.|$)|\.(pem|pfx|p12|key|kdbx|jks|ppk)$/i;
function entry(root,rel){
  const parts=rel.split('/');
  let file=root;
  verifyDir(file);
  for(const name of parts.slice(0,-1)){
    file=path.join(file,safePart(name));
    verifyDir(file);
  }
  file=path.join(file,safePart(parts.at(-1)));
  const st=fs.lstatSync(file,{bigint:true});
  if(st.isSymbolicLink()||fs.realpathSync.native(file)!==file)throw Error('路径含链接。');
  if(!st.isDirectory()&&(!st.isFile()||st.nlink!==1n))throw Error('不是普通文件。');
  return {file,st};
}
export async function inventory(root,signal){
  const list=[];
  let total=0,skipped=0,visited=0;
  async function visit(dir,prefix,depth){
    if(depth>60)throw Error('项目目录过深。');
    verifyDir(dir);
    for(const name of fs.readdirSync(dir)){
      signal.throwIfAborted();
      if(++visited>30000)throw Error('项目超过 30000 项，请选择更小的目录。');
      if(visited%50===0)await tick();
      const rel=prefix+name;
      if(sensitive.test(name)||name.startsWith('.')){skipped++;continue;}
      if(rel.length>1000)throw Error('项目文件路径过长。');
      let item;
      try{item=entry(root,rel);}catch{skipped++;continue;}
      const folder=item.st.isDirectory();
      const size=folder?0:Number(item.st.size);
      total+=size;
      if(total>maxInput)throw Error('项目超过 2 GiB，请选择更小的目录。');
      list.push({rel,folder,size,st:item.st});
      if(folder)await visit(item.file,rel+'/',depth+1);
    }
  }
  await visit(root,'',0);
  return {list,total,skipped,count:list.filter(x=>!x.folder).length};
}
function same(a,b){
  return a.ino===b.ino&&a.dev===b.dev&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.nlink===b.nlink;
}
function unchanged(root,item){
  const {file,st}=entry(root,item.rel);
  if(!same(item.st,st))throw Error('项目在授权后发生变化，请重新下载。');
  return file;
}
function stamp(st){
  const d=new Date(Number(st.mtimeMs));
  return [(d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1),
    ((Math.max(1980,Math.min(2107,d.getFullYear()))-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate()];
}
// ZIP32 with UTF-8 names, streaming deflate, descriptors and a central directory.
// Only paths in the locally reviewed snapshot can enter the archive.
export async function writeArchive(root,snapshot,out,signal,onProgress=()=>{}){
  const fd=fs.openSync(out,'wx',0o600);
  const hash=createHash('sha256'),central=[];
  let length=0,read=0;
  function put(buf){
    if(length+buf.length>maxOutput||fs.writeSync(fd,buf)!==buf.length)throw Error('压缩包写入失败。');
    length+=buf.length;hash.update(buf);
  }
  try{
    let index=0;
    for(const item of snapshot.list){
      if(++index%50===0)await tick();
      signal.throwIfAborted();
      const file=unchanged(root,item),name=Buffer.from(item.rel+(item.folder?'/':''));
      const header=Buffer.alloc(30),start=length,[time,date]=stamp(item.st);
      header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);
      header.writeUInt16LE(item.folder?0x800:0x808,6);header.writeUInt16LE(item.folder?0:8,8);
      header.writeUInt16LE(time,10);header.writeUInt16LE(date,12);header.writeUInt16LE(name.length,26);
      put(header);put(name);
      let crc=0,compressed=0;
      if(!item.folder){
        const input=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
        try{
          const check=()=>{if(!same(item.st,fs.fstatSync(input,{bigint:true})))throw Error('文件已改变');};
          check();unchanged(root,item);
          async function* bytes(){
            for(let pos=0;pos<item.size;){
              signal.throwIfAborted();
              const buf=Buffer.alloc(Math.min(128*1024,item.size-pos));
              if(fs.readSync(input,buf)!==buf.length)throw Error('文件内容已改变。');
              crc=crc32(buf,crc);pos+=buf.length;read+=buf.length;onProgress(read);
              yield buf;
            }
          }
          const stream=Readable.from(bytes(),{objectMode:false});
          const deflate=createDeflateRaw({level:4});
          stream.once('error',e=>deflate.destroy(e));
          try{for await(const piece of stream.pipe(deflate)){put(piece);compressed+=piece.length;}}
          finally{stream.destroy();deflate.destroy();}
          check();unchanged(root,item);
        }finally{fs.closeSync(input);}
        const desc=Buffer.alloc(16);desc.writeUInt32LE(0x08074b50);
        desc.writeUInt32LE(crc,4);desc.writeUInt32LE(compressed,8);desc.writeUInt32LE(item.size,12);
        put(desc);
      }
      const row=Buffer.alloc(46);row.writeUInt32LE(0x02014b50);row.writeUInt16LE(20,4);
      header.copy(row,6,4,30);row.writeUInt32LE(crc,16);row.writeUInt32LE(compressed,20);
      row.writeUInt32LE(item.size,24);row.writeUInt32LE(item.folder?16:0,38);row.writeUInt32LE(start,42);
      central.push(row,name);
    }
    const offset=length;
    for(const part of central)put(part);
    const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(snapshot.list.length,8);
    end.writeUInt16LE(snapshot.list.length,10);end.writeUInt32LE(length-offset,12);end.writeUInt32LE(offset,16);
    put(end);fs.fsyncSync(fd);
    return {size:length,sha256:hash.digest('hex')};
  }finally{fs.closeSync(fd);}
}

export class ProjectArchive {
  constructor(root,home,approve,notify){Object.assign(this,{root,home,approve,notify});}
  handle(cmd){
    if(cmd.op==='zipStart'){
      if(this.active)throw Error('已有项目下载请求。');
      const job=this.active={id:randomUUID(),controller:new AbortController(),state:'waiting',read:0};
      job.work=this.prepare(job);
      this.touch(job);
      return {id:job.id};
    }
    const job=this.active;
    if(!job||cmd.id!==job.id)throw Error('项目下载请求已结束。');
    if(cmd.op==='zipEnd')return this.close().then(()=>true);
    if(!['zipStatus','zipRead'].includes(cmd.op))throw Error('无效的项目下载操作。');
    this.touch(job);
    if(cmd.op==='zipStatus')return {state:job.state,read:job.read,...job.info,...job.result};
    if(job.controller.signal.aborted||job.state!=='ready'||!Number.isSafeInteger(cmd.offset)||cmd.offset<0||cmd.offset>=job.result.size)
      throw Error('项目尚未获准下载或位置错误。');
    const buf=Buffer.alloc(Math.min(block,job.result.size-cmd.offset));
    if(fs.readSync(job.fd,buf,0,buf.length,cmd.offset)!==buf.length)throw Error('压缩包读取失败。');
    return buf.toString('base64');
  }
  touch(job){
    clearTimeout(job.timer);
    job.timer=setTimeout(()=>{if(this.active===job)this.close().catch(()=>{});},90000).unref();
  }
  async prepare(job){
    const signal=job.controller.signal;
    const timeout=setTimeout(()=>job.controller.abort(),120000);
    try{
      const snap=await inventory(this.root,signal);
      signal.throwIfAborted();
      const {count,total,skipped}=snap;
      const prompt='操控端请求下载当前项目的 ZIP 压缩包。\n\n'+count+' 个文件 · '+(total/1048576).toFixed(2)+' MiB · 跳过 '+skipped+' 项\n包含项目内普通文件、图片、视频、输入及输出素材。已排除点开头的文件和目录、链接及部分常见密钥文件，其他文件可能含有私人信息。\n\n本次允许仅对这个压缩包有效。';
      if(!await this.approve({id:job.id,archive:true,prompt,signal})){job.state='denied';return;}
      clearTimeout(timeout);signal.throwIfAborted();
      job.state='packing';job.info={count,total,skipped};
      this.notify('正在生成项目压缩包…');
      job.tmp=fs.mkdtempSync(path.join(this.home,'zip-'));
      job.file=path.join(job.tmp,'project.zip');
      job.result=await writeArchive(this.root,snap,job.file,signal,n=>{job.read=n;});
      signal.throwIfAborted();
      job.fd=fs.openSync(job.file,'r');job.state='ready';
      this.notify('正在向操控端传输项目压缩包…');
    }catch(e){
      job.state=signal.aborted?'cancelled':'failed';
      this.notify(signal.aborted?'项目下载已取消。':'无法打包项目。'+e.message);
    }finally{clearTimeout(timeout);}
  }
  async close(){
    const job=this.active;if(!job)return;
    clearTimeout(job.timer);job.controller.abort();await job.work;
    if(this.active!==job)return;
    this.active=null;
    if(job.fd!=null)fs.closeSync(job.fd);
    if(job.file)try{fs.unlinkSync(job.file);}catch{}
    if(job.tmp)try{fs.rmdirSync(job.tmp);}catch{}
    this.notify('项目下载请求已结束。',true);
  }
}

export async function downloadProject(request,target,signal,progress){
  if(!path.isAbsolute(target)||path.extname(target).toLowerCase()!=='.zip'||fs.existsSync(target))
    throw Error('请选择一个尚不存在的 ZIP 文件名。');
  const info=await request({op:'info'});
  if(info.projectZip!==1)throw Error('请先将被控端窗口更新到 0.5.0 或更高版本。');
  const id=uuid((await request({op:'zipStart'})).id);
  const tmp=path.join(path.dirname(target),'.lan-'+randomUUID()+'.part');
  let fd,created=false;
  try{
    let status;
    while(true){
      signal.throwIfAborted();
      status=await request({op:'zipStatus',id});
      if(status.state==='ready')break;
      if(!['waiting','packing'].includes(status.state))throw Error(status.state==='denied'?'被控端未批准项目下载。':'被控端已取消或无法生成压缩包，请检查接收窗口。');
      progress(status.state,status.read,status.total||0);
      await sleep(450,undefined,{signal});
    }
    const {size,sha256,count,skipped}=status;
    if(!Number.isSafeInteger(size)||size<22||size>maxOutput)throw Error('项目压缩包大小无效。');
    fd=fs.openSync(tmp,'wx',0o600);created=true;
    const hash=createHash('sha256');
    for(let offset=0;offset<size;){
      signal.throwIfAborted();
      const buf=Buffer.from(await request({op:'zipRead',id,offset}),'base64');
      if(buf.length!==Math.min(block,size-offset)||fs.writeSync(fd,buf)!==buf.length)throw Error('压缩包传输不完整。');
      hash.update(buf);offset+=buf.length;progress('downloading',offset,size);
    }
    signal.throwIfAborted();
    if(hash.digest('hex')!==sha256)throw Error('项目压缩包校验失败。');
    fs.fsyncSync(fd);fs.closeSync(fd);fd=null;
    fs.copyFileSync(tmp,target,fs.constants.COPYFILE_EXCL);
    return {path:target,size,count,skipped};
  }catch(e){if(signal.aborted)throw Error('已取消项目下载。');throw e;}
  finally{
    if(fd!=null)fs.closeSync(fd);
    if(created)try{fs.unlinkSync(tmp);}catch{}
    await request({op:'zipEnd',id}).catch(()=>{});
  }
}
