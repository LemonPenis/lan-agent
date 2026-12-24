import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {uuid} from './store.mjs';

const digest=data=>createHash('sha256').update(data).digest('hex');
const ack=(home,id)=>path.join(home,'update-'+uuid(id)+'.ok');
const maxImage=12*1024*1024;
function programHash(file){
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size>maxImage)throw Error('程序文件无效。');
  const bytes=fs.readFileSync(file);
  if(bytes.length!==stat.size||bytes[0]!==77||bytes[1]!==90)throw Error('程序文件不完整。');
  return digest(bytes);
}
function check(file,expected){
  if(programHash(file)!==expected)throw Error('更新期间程序文件发生变化，已停止。');
}
function discard(file){
  try{fs.unlinkSync(file);}catch{}
}

// Only the private desktop pipe can stage the image. WPF authenticates the
// release and checks the version. Keep both hashes in memory across the swap.
export function stageUpdate(target,home,{image,sha256}){
  if(!target||!path.isAbsolute(target)||path.extname(target).toLowerCase()!=='.exe'||
    fs.lstatSync(target).isSymbolicLink())throw Error('请从正常的本地程序目录启动更新。');
  const bytes=Buffer.from(image,'base64');
  if(bytes.length>maxImage||bytes[0]!==77||bytes[1]!==90||digest(bytes)!==sha256)
    throw Error('新版程序不完整，请重新下载。');
  const original=programHash(target);
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const id=randomUUID();
  const staged=target+'.'+id+'.tmp',backup=target+'.'+id+'.previous';
  try{
    fs.writeFileSync(staged,bytes,{flag:'wx',mode:0o700});
    fs.copyFileSync(target,backup,fs.constants.COPYFILE_EXCL);
    check(backup,original);
    check(staged,sha256);
    check(target,original);
  }catch{
    discard(staged);
    try{check(target,original);discard(backup);}catch{}
    throw Error('无法保存或校验新版和备份，请确认程序目录可写并重试。');
  }
  return {id,home,target,staged,backup,sha256,original};
}
export function acknowledge(home,id){
  fs.writeFileSync(ack(home,id),'ready',{flag:'wx',mode:0o600});
}
async function launch({target,home,id},rollback){
  const env={...process.env,LAN_AGENT_RESTART_ID:rollback?'rollback':id};
  delete env.LAN_AGENT_UI;
  const proc=spawn(target,[],{cwd:path.dirname(target),env,detached:true,stdio:'ignore'});
  let exited=false;
  proc.on('exit',()=>{exited=true;});
  await new Promise((resolve,reject)=>{proc.once('spawn',resolve);proc.once('error',reject);});
  proc.unref();
  if(rollback)return true;
  for(let i=0;i<100&&!exited;i++){
    if(fs.existsSync(ack(home,id)))return true;
    await sleep(200);
  }
  return false;
}
async function replace({target,backup,staged,original,sha256},rollback){
  for(let i=0;;i++){
    try{
      // A locked executable can delay a rename. Recheck every retry, including
      // the destination, so we never replace a concurrent installation.
      check(backup,original);
      check(target,rollback?sha256:original);
      check(staged,rollback?original:sha256);
      return fs.renameSync(staged,target);
    }
    catch(err){
      if(i>=30||!['EPERM','EBUSY','EACCES'].includes(err.code))throw err;
      await sleep(200);
    }
  }
}
export async function applyUpdate(job,start=launch){
  const {target,staged,backup,home,id,sha256,original}=job;
  let replaced=false;
  try{
    // Let the closing window release its executable lock and single-instance mutex.
    if(start===launch)await sleep(600);
    await replace(job,false);replaced=true;
    check(target,sha256);
    if(!await start(job,false))throw Error('未收到新版就绪通知。');
    check(target,sha256);
    discard(backup);
    return true;
  }catch{
    try{
      if(replaced){
        // Keep .previous intact until the verified old program starts again.
        check(backup,original);
        fs.copyFileSync(backup,staged,fs.constants.COPYFILE_EXCL);
        await replace(job,true);
      }
      check(target,original);
      if(await start(job,true))discard(backup);
    }catch{
      // Never run an unverified target or remove the recovery copy on failure.
    }
    return false;
  }finally{
    discard(staged);
    discard(ack(home,id));
  }
}
