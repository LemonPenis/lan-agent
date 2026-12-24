import tls from 'node:tls';
import { isIPv4 } from 'node:net';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';

// The long-lived random key is exchanged only after local pairing approval.
// Only allow the selected PSK suite, with no plaintext fallback.
export const tlsProfile = {
  minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
  ciphers: 'DHE-PSK-AES256-GCM-SHA384',
};
const maxBytes = 8 * 1024 * 1024;
export function localIP(ip) {
  return isIPv4(ip) && /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}
export function addresses() {
  return Object.values(networkInterfaces()).flat().filter(n=>!n.internal && localIP(n.address)).map(n=>n.address);
}
export function newKey() { return randomBytes(32).toString('base64url'); }
export function pairingCode({ip, port, key}) { return ['LA1', ip, port, key].join(':'); }
export function parsePair(code) {
  const [v,ip,p,key,...rest] = code.trim().split(':');
  const port = Number(p);
  if (v!=='LA1' || !localIP(ip) || !Number.isInteger(port) || port<1024 || port>65535 ||
      !/^[a-zA-Z0-9_-]{43}$/.test(key??'') || rest.length || Buffer.from(key, 'base64url').toString('base64url')!==key)
    throw Error('配对信息无效，请重新配对。');
  return {ip,port,key};
}
function frame(obj) {
  const line = JSON.stringify(obj)+'\n';
  if (Buffer.byteLength(line)>maxBytes) throw Error('消息过长。');
  return line;
}
function readOne(socket, callback) {
  const parts = [];
  let length=0, done=false;
  socket.setTimeout(15000,()=>socket.destroy(Error('连接超时')));
  socket.on('data',chunk=>{
    if(done) return;
    length+=chunk.length;
    if(length>maxBytes) return socket.destroy(Error('数据超出上限'));
    parts.push(chunk);
    if(!chunk.includes(10)) return;
    done=true;
    try { callback(JSON.parse(Buffer.concat(parts).toString('utf8'))); }
    catch { socket.destroy(Error('无法解析消息')); }
  });
}
export function serve({ip,port,key}, handle, lookup=null, report=null) {
  if(!localIP(ip)) throw Error('只允许绑定一个指定的内网地址。');
  const sockets=new Set(),authenticated=new WeakMap();
  const server=tls.createServer({...tlsProfile, dhparam:'auto', handshakeTimeout:5000,
    pskCallback:(socket,id)=>{
      const credential=lookup?lookup(id):id==='lan-agent-1'?key:null;
      if(!credential)return null;
      authenticated.set(socket,{id,credential});
      return Buffer.from(credential,'base64url');
    }}, socket=>{
    socket.on('error',()=>{});
    readOne(socket,async request=>{
      try {
        const auth=authenticated.get(socket);
        if(!auth||(lookup&&lookup(auth.id)!==auth.credential))throw Error('此设备的授权已失效。');
        const result=await handle(request,auth.id,socket.remoteAddress);
        // A preview may finish after the host has removed or replaced a pairing.
        if(lookup&&lookup(auth.id)!==auth.credential)throw Error('此设备的授权已失效。');
        socket.end(frame({ok:true, result}));
      } catch (e) {
        socket.end(frame({ok:false,error:String(e.message).slice(0,400)}));
      }
    });
  });
  if(report){
    let last=0;
    server.on('tlsClientError',error=>{
      // Unauthenticated traffic must not fill the local log.
      if(Date.now()-last<15000)return;
      last=Date.now();
      report(error);
    });
  }
  server.maxConnections=48;
  server.on('connection',socket=>{
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
  });
  server.disconnect=()=>{for(const socket of sockets)socket.destroy();};
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,ip,()=>resolve(server));
  });
}
export function request(peer, command, connectTimeout=16000) {
  const {ip,port,key}=parsePair(pairingCode(peer));
  const data=frame(command);
  return new Promise((resolve,reject)=>{
    let connected=false;
    const socket=tls.connect({...tlsProfile,host:ip,port,
      // DHE-PSK verifies the peer's key during handshake, without certificates.
      checkServerIdentity:()=>undefined,
      pskCallback:()=>({identity:peer.identity||'lan-agent-1',psk:Buffer.from(key,'base64url')})
    },()=>{connected=true;clearTimeout(handshake);socket.write(data);});
    const handshake=setTimeout(()=>socket.destroy(Error('连接超时')),connectTimeout);
    const failed=(message,code)=>reject(Object.assign(Error(message),{beforeConnect:!connected,code}));
    const deadline=setTimeout(()=>socket.destroy(Error('远端超时')),16000);
    socket.on('error',e=>failed('无法连接被控端，请检查地址、配对与接收窗口。'+(e.code||e.message),
      /UNKNOWN_PSK|DECRYPT_ERROR|BAD_RECORD_MAC|HANDSHAKE_FAILURE/.test(e.code||'')?'EPEERAUTH':
        e.code||(/超时/.test(e.message)?'ETIMEDOUT':'ECONNRESET')));
    socket.on('close',()=>{clearTimeout(handshake);clearTimeout(deadline);failed('远端已断开，请重新同步。','ECONNRESET');});
    readOne(socket,res=>{
      socket.end();
      if(res.ok) resolve(res.result); else reject(Error(res.error||'请求失败'));
    });
  });
}
