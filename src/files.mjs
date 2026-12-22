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
      fs.closeSync(fd);
      const info={id:randomUUID(),name:path.basename(relative),relative,size:stat.size,mtime:stat.mtimeMs};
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
