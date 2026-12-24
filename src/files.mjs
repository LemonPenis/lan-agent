import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { uuid } from './store.mjs';
import { verifyDir, safePart } from './project.mjs';

export const chunkSize=384*1024;
function segment(s) {
  if(!s || s==='.' || s==='..' || /[. ]$|[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(s) ||
     /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s) || s.length>200) throw Error('文件名不可用');
  return s;
}
function openOutput(root, rel) {
  verifyDir(root);
  const parts=rel.split('/').map(safePart);
  if(parts.shift()!=='LAN-Output' || !parts.length) throw Error('只开放 LAN-Output 内的文件');
  let file=root;
  for(const part of ['LAN-Output',...parts]){
    file=path.join(file,part);
    if(fs.lstatSync(file).isSymbolicLink()) throw Error('不分享链接文件');
  }
  if(fs.realpathSync.native(file)!==file) throw Error('文件路径已改变');
  const fd=fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW||0));
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1) throw Error('只允许普通文件');
    return {fd,stat};
  } catch(e) {fs.closeSync(fd);throw e;}
}
const previewable=f=>/\.(?:jpe?g|png|gif|bmp)$/i.test(f.name)&&
  Number.isSafeInteger(f.size)&&f.size>0&&f.size<=64*1024*1024;
function snapshot(fd,stat,keep=false){
  const bytes=Buffer.alloc(keep?stat.size:Math.min(chunkSize,stat.size));
  const sha=createHash('sha256');
  for(let offset=0;offset<stat.size;){
    const size=Math.min(bytes.length,stat.size-offset);
    const n=fs.readSync(fd,bytes,0,size,offset);
    if(n!==size)throw Error('图片读取中断。');
    sha.update(bytes.subarray(0,n));
    offset+=n;
  }
  const end=fs.fstatSync(fd);
  if(end.nlink!==1||end.size!==stat.size||end.mtimeMs!==stat.mtimeMs||end.ctimeMs!==stat.ctimeMs)
    throw Error('图片已改变。');
  return {bytes:keep?bytes:undefined,digest:sha.digest('hex')};
}
// Only share explicitly reported artifacts, never all files from the project.
export function publish(root,chat,text) {
  const files=[];
  const pattern=/(?:^|[\r\n])LAN_FILE: ([^\r\n]+)/g;
  const replacements=[];
  for(const [,reported] of text.matchAll(pattern)){
    if(files.length>=30) break;
    const original=reported.trim();
    const relative=(path.isAbsolute(original)?path.relative(root,original):original).replaceAll('\\','/');
    if(files.some(f=>f.relative===relative)) continue;
    try {
      const {fd,stat}=openOutput(root,relative);
      const info={id:randomUUID(),name:path.basename(relative),relative,size:stat.size,mtime:stat.mtimeMs};
      try{
        if(previewable(info))info.digest=snapshot(fd,stat).digest;
      }finally{fs.closeSync(fd);}
      files.push(info);
      for (const variant of [original,path.join(root,relative),relative])
        replacements.push([variant,'lanagent://'+chat.id+'/'+info.id]);
    } catch { /* Unapproved or missing paths remain plain text. */ }
  }
  for(const [from,to] of replacements.sort((a,b)=>b[0].length-a[0].length)) text=text.replaceAll(from,to);
  return {text,files};
}
export function fileInfo(chat,id){
  const result=chat.messages.flatMap(m=>m.files||[]).find(f=>f.id===uuid(id));
  if(!result) throw Error('文件不属于当前会话');
  return result;
}
export function imageInfo(chat,id){
  const f=chat&&fileInfo(chat,id);
  if(!f||!previewable(f)||!chat.messages.some(m=>m.role==='agent'&&m.files?.includes(f)))
    throw Error('未找到已发布的可预览图片。');
  return f;
}
export function publishedImage(root,chat,id){
  const f=imageInfo(chat,id);
  const {fd,stat}=openOutput(root,f.relative);
  try{
    // Older publications only recorded size and modification time.
    if(stat.size!==f.size||stat.mtimeMs!==f.mtime)throw Error('图片已改变。');
    const result=snapshot(fd,stat,true);
    if(f.digest!==undefined&&result.digest!==f.digest)throw Error('图片已改变。');
    return result;
  }finally{fs.closeSync(fd);}
}
// Local-only. Never accept a client-provided path or open an incomplete transfer.
export function downloaded(dir,chatId,f){
  try{
    const dest=path.join(dir,'downloads',uuid(chatId),uuid(f.id));
    const name=path.join(dest,safePart(f.name));
    if(!fs.existsSync(name))return '';
    verifyDir(dir);verifyDir(path.join(dir,'downloads'));
    verifyDir(path.dirname(dest));verifyDir(dest);
    const stat=fs.lstatSync(name);
    return stat.isFile()&&stat.nlink===1&&stat.size===f.size&&fs.realpathSync.native(name)===name?name:'';
  }catch{return '';}
}
export function localImage(dir,chat,id){
  const file=imageInfo(chat,id),name=downloaded(dir,chat.id,file);
  if(!name)throw Error('未找到已下载图片。');
  const before=fs.lstatSync(name,{bigint:true});
  const fd=fs.openSync(name,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const stat=fs.fstatSync(fd),opened=fs.fstatSync(fd,{bigint:true});
    if(before.ino!==opened.ino||before.dev!==opened.dev||!stat.isFile()||stat.nlink!==1||stat.size!==file.size)
      throw Error('本机副本已更改。');
    return snapshot(fd,stat,true);
  }finally{fs.closeSync(fd);}
}
export function imageFolder(home,folder){
  try{
    if(typeof folder!=='string'||!path.isAbsolute(folder)||path.normalize(folder)!==folder||
       (process.platform==='win32'&&!/^[a-z]:\\/i.test(folder)))return '';
    const real=fs.realpathSync.native(folder);
    if(path.relative(folder,real)!==''||!fs.lstatSync(folder).isDirectory())return '';
    // A user-chosen copy must not become another chat's cached download.
    if(/^(mirror|inbox)(?:[\\/]|$)/i.test(path.relative(home,real)))return '';
    return real;
  }catch{return '';}
}
const imageType=name=>path.extname(name).toLowerCase().replace(/^\.jpeg$/,'.jpg');
function matchesImage(type,bytes){
  if(bytes.length<26)return false;
  const head=bytes.subarray(0,16).toString('latin1');
  switch(type){
    case '.png':return bytes.length>=57&&head==='\x89PNG\r\n\x1a\n\0\0\0\rIHDR'&&
      bytes.readUInt32BE(16)>0&&bytes.readUInt32BE(20)>0&&bytes.subarray(-12).toString('hex')==='0000000049454e44ae426082';
    case '.jpg':return head.startsWith('\xff\xd8\xff')&&bytes.lastIndexOf('\xff\xd9','latin1')>2;
    case '.gif':return /^GIF8[79]a/.test(head)&&bytes.readUInt16LE(6)>0&&bytes.readUInt16LE(8)>0&&bytes.includes(0x3b,13);
    case '.bmp':return head.startsWith('BM')&&bytes.readUInt32LE(10)>=26&&bytes.readUInt32LE(10)<bytes.length;
    default:return false;
  }
}
// Only the destination comes from the desktop. The source must be a published
// image from the chosen mirror, including mirrors of past pairings.
export function saveImage(home,dir,chat,id,target){
  const type=imageType(imageInfo(chat,id).name);
  if(typeof target!=='string'||path.normalize(target)!==target||!imageFolder(home,path.dirname(target)))
    throw Error('请选择本机上已存在的文件夹，请避开会话记录目录。');
  if(imageType(safePart(path.basename(target)))!==type)throw Error('请保留原图的文件扩展名。');
  const {bytes}=localImage(dir,chat,id);
  if(!matchesImage(type,bytes))throw Error('图片内容与扩展名不符或文件不完整。');
  // Stage the verified bytes, never reopen the possibly changed source path.
  const tmp=path.join(path.dirname(target),'.lan-'+randomUUID()+'.part');
  let fd,created=false;
  try{
    fd=fs.openSync(tmp,'wx',0o600);created=true;
    fs.writeFileSync(fd,bytes);
    fs.closeSync(fd);fd=null;
    fs.copyFileSync(tmp,target,fs.constants.COPYFILE_EXCL);
    return {path:target,size:bytes.length};
  }catch(e){
    if(e.code==='EEXIST')throw Error('已存在同名文件，请换一个文件名。');
    throw Error('无法保存图片，请检查文件夹写入权限和磁盘空间。');
  }finally{
    if(fd!=null)fs.closeSync(fd);
    if(created)try{fs.unlinkSync(tmp);}catch{}
  }
}
export function readChunk(root, chat, id, offset) {
  const f=fileInfo(chat,id);
  if(!Number.isSafeInteger(offset)||offset<0||offset>f.size) throw Error('下载位置错误');
  const {fd,stat}=openOutput(root,f.relative);
  try {
    if(stat.size!==f.size||stat.mtimeMs!==f.mtime) throw Error('文件已改变，需要重新发布');
    const buf=Buffer.alloc(Math.min(chunkSize,f.size-offset));
    const n=fs.readSync(fd,buf,0,buf.length,offset);
    if(n!==buf.length) throw Error('文件读取中断');
    return buf.toString('base64');
  } finally { fs.closeSync(fd); }
}
export async function download(dir,chat,id,request,onProgress=()=>{}) {
  const f=fileInfo(chat,id);
  if(!Number.isSafeInteger(f.size)||f.size<0) throw Error('文件大小无效');
  const dest=path.join(dir,'downloads',uuid(chat.id),uuid(id));
  fs.mkdirSync(dest,{recursive:true,mode:0o700});
  const target=path.join(dest,segment(f.name)),tmp=path.join(dest,'.transfer.part');
  if(fs.existsSync(target)) throw Error('本地已存在文件，未覆盖。'+target);
  const fd=fs.openSync(tmp,fs.constants.O_CREAT | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW||0),0o600);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||fs.lstatSync(tmp).isSymbolicLink()) throw Error('下载位置无效');
    let offset=stat.size;
    if(offset>f.size) throw Error('临时文件异常');
    do {
      const data=Buffer.from(await request({op:'file',id:chat.id,file:id,offset}),'base64');
      if(data.length!==Math.min(chunkSize,f.size-offset)) throw Error('下载长度不符');
      if(data.length!==fs.writeSync(fd,data,0,data.length,offset)) throw Error('本地写入失败');
      offset+=data.length;
      onProgress(offset,f.size);
    } while(offset<f.size);
    fs.fsyncSync(fd);
  } finally {fs.closeSync(fd);}
  fs.copyFileSync(tmp,target,fs.constants.COPYFILE_EXCL);
  fs.unlinkSync(tmp);
  const sha=createHash('sha256');
  for await(const chunk of fs.createReadStream(target)) sha.update(chunk);
  return {path:target,size:f.size,sha256:sha.digest('hex')};
}
