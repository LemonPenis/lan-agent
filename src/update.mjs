import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {uuid} from './store.mjs';

const digest=data=>createHash('sha256').update(data).digest('hex');
const ack=(home,id)=>path.join(home,'update-'+uuid(id)+'.ok');

// Private desktop pipe only. The parent has verified the source and compiled the
// image locally. No network handler is given access to this operation.
export function stageUpdate(target,home,{image,sha256}){
  if(!target||!path.isAbsolute(target)||path.extname(target).toLowerCase()!=='.exe'||
    fs.lstatSync(target).isSymbolicLink())throw Error('请从正常的本地程序目录启动更新。');
  const bytes=Buffer.from(image,'base64');
  if(bytes.length>12*1024*1024||bytes[0]!==77||bytes[1]!==90||digest(bytes)!==sha256)
    throw Error('本机构建结果不完整。');
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const id=randomUUID();
  const staged=target+'.'+id+'.tmp',backup=target+'.'+id+'.previous';
  try{
    fs.writeFileSync(staged,bytes,{flag:'wx',mode:0o700});
    fs.copyFileSync(target,backup,fs.constants.COPYFILE_EXCL);
  }catch{
    try{fs.unlinkSync(staged);}catch{}
    throw Error('无法在程序所在目录创建新版和备份，请移到可写目录后重试。');
  }
  return {id,home,target,staged,backup,sha256};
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
async function replace(file,target){
  for(let i=0;;i++){
    try{return fs.renameSync(file,target);}
    catch(err){
      if(i>=30||!['EPERM','EBUSY','EACCES'].includes(err.code))throw err;
      await sleep(200);
    }
  }
}
export async function applyUpdate(job,start=launch){
  const {target,staged,backup,home,id,sha256}=job;
  let replaced=false;
  try{
    // Let the closing window release its executable lock and single-instance mutex.
    if(start===launch)await sleep(600);
    if(digest(fs.readFileSync(staged))!==sha256)throw Error('暂存文件变化。');
    await replace(staged,target);replaced=true;
    if(!await start(job,false))throw Error('未收到新版就绪通知。');
    try{fs.unlinkSync(backup);}catch{}
    return true;
  }catch{
    if(replaced)await replace(backup,target);
    else try{fs.unlinkSync(backup);}catch{}
    await start(job,true);
    return false;
  }finally{
    for(const file of [staged,ack(home,id)])try{fs.unlinkSync(file);}catch{}
  }
}
