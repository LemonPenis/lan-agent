import fs from 'node:fs';
import dgram from 'node:dgram';
import {networkInterfaces} from 'node:os';
import {createHmac,timingSafeEqual,randomBytes} from 'node:crypto';
import {localIP} from './net.mjs';
import {verifyDir} from './project.mjs';

// Bind permission to both the resolved path and the directory object. Updating
// files inside the project must not invalidate it, replacing the folder must.
export function folderId(root){
  verifyDir(root);
  const stat=fs.statSync(root,{bigint:true});
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
}
function adapters(){
  return Object.entries(networkInterfaces()).flatMap(([name,items])=>items
    .filter(x=>localIP(x.address)).map(x=>({...x,name})));
}
function subnet(ip,mask){
  const bytes=mask.split('.');
  return ip.split('.').map((v,i)=>Number(v)&Number(bytes[i])).join('.');
}
export function adapterId(ip){
  const a=adapters().find(x=>x.address===ip);
  return a?[a.name,a.mac,a.netmask,subnet(ip,a.netmask)].join('|'):null;
}
export function restoreAddress(saved,ips,identify=adapterId){
  const matches=ips.filter(ip=>saved.direct.adapter?
    identify(ip)===saved.direct.adapter:ip===saved.ip);
  if(matches.includes(saved.ip))return saved.ip;
  if(matches.length===1)return matches[0];
  throw Error('原局域网地址不可用。请检查网卡或在接收任务中重新选定地址。');
}
export function authorized(saved){
  return saved?.paired===true&&saved.desktop===true&&saved.scoped===true&&
    typeof saved.direct?.write==='boolean'&&saved.direct.root===saved.root&&
    typeof saved.direct.folder==='string'&&typeof saved.key==='string'&&/^[a-zA-Z0-9_-]{43}$/.test(saved.key)&&
    saved.direct.binding===mac(saved.key,'direct',JSON.stringify([saved.root,saved.direct.folder,saved.direct.write,saved.direct.adapter]));
}
export function permission({root,key,ip},write,identify=adapterId){
  const folder=folderId(root),adapter=identify(ip);
  return {root,folder,write,adapter,binding:mac(key,'direct',JSON.stringify([root,folder,write,adapter]))};
}

// A paired controller asks once when its saved address no longer answers.
// There are no periodic announcements, names, reusable credentials or tasks
// on this socket. The normal PSK/TLS connection still verifies the candidate.
function mac(key,role,data){
  return createHmac('sha256',Buffer.from(key,'base64url'))
    .update('LAN-Agent-v1/'+role+'/'+data).digest('base64url');
}
function valid(tag,expected){
  return typeof tag==='string'&&/^[A-Za-z0-9_-]{43}$/.test(tag)&&timingSafeEqual(Buffer.from(tag),Buffer.from(expected));
}
export function responder({ip,port,key},onError,keys=()=>[key]){
  const socket=dgram.createSocket('udp4');
  const nic=adapters().find(x=>x.address===ip);
  const close=()=>{try{socket.close();}catch{}};
  socket.on('error',()=>{close();onError();});
  socket.on('message',(data,source)=>{
    if(data.length>160||!localIP(source.address))return;
    if(nic&&subnet(source.address,nic.netmask)!==subnet(ip,nic.netmask))return;
    const [type,nonce,tag]=data.toString('ascii').split(' ');
    if(type!=='LAQ1'||!/^[a-f0-9]{32}$/.test(nonce))return;
    const credential=keys().find(k=>valid(tag,mac(k,'find',nonce)));
    if(!credential)return;
    const proof=mac(credential,'answer',nonce+'/'+ip+'/'+port);
    socket.send('LAR1 '+ip+' '+proof,source.port,source.address);
  });
  socket.bind(port,ip.startsWith('127.')?ip:'0.0.0.0');
  return {close,socket};
}
export function locate({ip,port,key},{address,timeout=1050}={}){
  return new Promise(resolve=>{
    const socket=dgram.createSocket('udp4');
    const nonce=randomBytes(16).toString('hex');
    const message='LAQ1 '+nonce+' '+mac(key,'find',nonce);
    const timer=setTimeout(()=>end(null),timeout);
    let done=false;
    function end(result){
      if(done)return;done=true;
      clearTimeout(timer);
      try{socket.close();}catch{}
      resolve(result);
    }
    socket.on('error',()=>end(null));
    socket.on('message',(data,source)=>{
      if(data.length>128||source.port!==port)return;
      const [type,found,proof]=data.toString('ascii').split(' ');
      if(type!=='LAR1'||!localIP(found)||found!==source.address||found===ip)return;
      if(valid(proof,mac(key,'answer',nonce+'/'+found+'/'+port)))end({ip:found,port,key});
    });
    const loopback=ip.startsWith('127.');
    socket.bind(0,loopback?'127.0.0.1':'0.0.0.0',()=>{
      if(done)return;
      try{
        if(!loopback)socket.setBroadcast(true);
        socket.send(message,port,address||(loopback?'127.0.0.1':'255.255.255.255'));
      }catch{end(null);}
    });
  });
}
