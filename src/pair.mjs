import tls from 'node:tls';
import dgram from 'node:dgram';
import {displayName,localName} from './devices.mjs';
import { randomUUID } from 'node:crypto';
import { localIP,newKey,tlsProfile,parsePair,pairingCode } from './net.mjs';
import { putConfig,config,uuid } from './store.mjs';
import {acceptReceiver,identity,verified} from './identity.mjs';

// Only an explicitly enabled receiver advertises. The public invitation is
// short-lived and is NEVER a service credential. A local user must compare
// both TLS channel fingerprints and accept the controller on the receiver.
const beaconPort=47663,invitePort=47662;
const label=s=>displayName(s)||'PC';
const fingerprint=s=>s.exportKeyingMaterial(5,'EXPORTER-LAN-Agent-Pair-v1')
  .toString('hex').toUpperCase().replace(/(.{5})/,'$1 ');
const channel=s=>['pair',s.exportKeyingMaterial(32,'EXPORTER-LAN-Agent-Device-v1').toString('base64url')];
const wrap=(v)=>JSON.stringify(v)+'\n';
function message(s,fn){
  let buf='';
  s.setEncoding('utf8');
  s.on('data',data=>{
    buf+=data;
    if(buf.length>2048){s.destroy();return;}
    const i=buf.indexOf('\n');
    if(i<0)return;
    const line=buf.slice(0,i);buf=buf.slice(i+1);
    try{fn(JSON.parse(line));}catch{s.destroy();}
  });
}
export async function advertise(ip,approve,end,opts={}){
  if(!localIP(ip))throw Error('需要本机内网地址');
  const invite=newKey(),id=randomUUID();
  const peers=new Set(),udp=dgram.createSocket('udp4');
  let timer,expiry,pending,closed=false,ready=false;
  const listener=tls.createServer({...tlsProfile,dhparam:'auto',handshakeTimeout:5000,
    pskCallback:(_,who)=>who===id?Buffer.from(invite,'base64url'):null},s=>{
    s.on('error',()=>{});
    if(pending||closed||!localIP(s.remoteAddress))return s.destroy();
    s.setTimeout(45000,()=>s.destroy());
    message(s,req=>{
      if(pending||closed||req.type!=='request')return s.destroy();
      const session=channel(s);
      const device=opts.identity&&req.proof!==undefined?verified(req.proof,'controller',session):'';
      pending=s;
      const controller=new AbortController();
      s.on('close',()=>{controller.abort();if(pending===s)pending=null;});
      Promise.resolve(approve({multi:req.multi===1,device,name:label(req.name),ip:s.remoteAddress,match:fingerprint(s),signal:controller.signal}))
        .then(scope=>{
          if(closed||s.destroyed)return;
          if(!scope){s.end(wrap({ok:false}));return;}
          const proof=device?opts.identity.prove('receiver',session,device,scope.tag):undefined;
          s.end(wrap({ok:true,port:scope.port,key:scope.key,identity:scope.identity,name:opts.name?.(),tag:scope.tag,proof}),close);
        }).catch(()=>s.destroy());
    });
  });
  listener.maxConnections=4;
  listener.on('connection',s=>{peers.add(s);s.on('close',()=>peers.delete(s));});
  function close(){
    if(closed)return;
    closed=true;
    clearInterval(timer);clearTimeout(expiry);
    listener.close();
    for(const peer of peers)peer.destroy();
    try{udp.close();}catch{}
    if(ready)end();
  }
  try{
    await new Promise((resolve,reject)=>{
      listener.once('error',reject);listener.listen(opts.port??invitePort,ip,resolve);
    });
    await new Promise((resolve,reject)=>{
      udp.once('error',reject);udp.bind(0,ip,resolve);
    });
    udp.setBroadcast(true);
    const notice=()=>Buffer.from(wrap({type:'lan-agent-3',name:label(opts.name?.()||'LAN Agent'),id,invite,port:listener.address().port}));
    const announce=()=>udp.send(notice(),opts.beaconPort??beaconPort,opts.address||'255.255.255.255',err=>{if(err)close();});
    ready=true;
    timer=setInterval(announce,750);
    expiry=setTimeout(close,120000);
    announce();
    return {id,close,port:listener.address().port};
  }catch(e){close();throw Error('不能开启附近配对，请检查是否已打开其他接收窗口。');}
}
export function discover(duration=2350,options={}){
  return new Promise((resolve,reject)=>{
    const items=new Map(),udp=dgram.createSocket({type:'udp4',reuseAddr:true});
    const timer=setTimeout(()=>{udp.close();resolve(items);},duration);
    udp.on('error',()=>{clearTimeout(timer);udp.close();reject(Error('无法接收附近设备广播。'));});
    udp.on('message',(bytes,source)=>{
      if(bytes.length>512||!localIP(source.address)||items.size>=32)return;
      try {
        const x=JSON.parse(bytes);
        if(x.type!=='lan-agent-3'||!/^[a-f0-9-]{36}$/.test(x.id)||!Number.isInteger(x.port)||
           (options.port==null?x.port!==invitePort:x.port!==options.port)||!/^[-_a-zA-Z0-9]{43}$/.test(x.invite))return;
        items.set(x.id,{id:x.id,ip:source.address,name:label(x.name),port:x.port,invite:x.invite,expires:Date.now()+120000});
      }catch{}
    });
    udp.bind(options.beaconPort??beaconPort,options.ip||'0.0.0.0');
  });
}
export class PairClient{
  constructor(home,notify=()=>{}){this.home=home;this.notify=notify;}
  async find(options){
    this.items=await discover(2350,options);
    return [...this.items.values()].map(({id,name,ip})=>({id,name,ip}));
  }
  cancel(){this.socket?.destroy();}
  begin(id){
    const target=this.items?.get(id);
    if(!target||Date.now()>target.expires)throw Error('邀请已过期，请刷新附近设备。');
    if(this.socket)throw Error('已有配对请求正在等待确认。');
    return new Promise((resolve,reject)=>{
      const {ip,port,invite}=target,name=localName(this.home),local=identity(this.home);
      const s=this.socket=tls.connect({...tlsProfile,host:ip,port,checkServerIdentity:()=>undefined,
        pskCallback:()=>({identity:id,psk:Buffer.from(invite,'base64url')})});
      this.failed=false;
      let matched=false,accepted=false;
      s.setTimeout(44000,()=>s.destroy());
      s.once('secureConnect',()=>{
        matched=true;
        resolve({match:fingerprint(s),name:target.name,ip});
        s.write(wrap({type:'request',multi:1,name,proof:local.prove('controller',channel(s))}));
      });
      s.on('error',()=>{});
      s.once('close',()=>{
        if(this.socket===s){this.failed=!accepted;this.socket=null;}
        if(!matched)reject(Error('连接邀请失效，请重新查找对方。'));
        else if(!accepted)this.notify('pairFailed',{});
      });
      message(s,res=>{
        if(!res.ok||!matched||accepted||s.destroyed)return s.destroy();
        const peer=parsePair(pairingCode({ip,port:res.port,key:res.key}));
        if(res.identity&&res.identity!=='lan-agent-1')peer.identity=uuid(res.identity);
        if(res.proof!==undefined||res.tag!==undefined)acceptReceiver(this.home,local,peer,res,channel(s));
        peer.name=label(res.name||target.name);
        putConfig(this.home,'peer',peer);
        if(config(this.home,'peer')?.key!==peer.key)return s.destroy();
        accepted=true;this.socket=null;s.end();
        this.notify('paired',{ip,name:peer.name});
      });
    });
  }
}
