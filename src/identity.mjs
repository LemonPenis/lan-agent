import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,sign,verify} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {config,putConfig} from './store.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
const invalid=()=>Error('设备身份核验失败，请检查两端的 LAN Agent 配置。');

// The installation belongs to the local user profile, not an IP, adapter or name.
// Never advertise this identity or use it as a credential for a service request.
export function identity(home){
  const file=join(home,'identity-v1.key');
  let bytes;
  try{bytes=readFileSync(file);}
  catch(e){
    if(e.code!=='ENOENT')throw invalid();
    mkdirSync(home,{recursive:true,mode:0o700});
    const {privateKey}=generateKeyPairSync('ed25519');
    try{writeFileSync(file,privateKey.export({format:'der',type:'pkcs8'}),{flag:'wx',mode:0o600});}
    catch(error){if(error.code!=='EEXIST')throw invalid();}
    bytes=readFileSync(file);
  }
  const key=createPrivateKey({key:bytes,format:'der',type:'pkcs8'});
  if(key.asymmetricKeyType!=='ed25519')throw invalid();
  const device=createPublicKey(key).export({format:'jwk'}).x;
  return {device,prove:(...context)=>({device,signature:sign(null,message(context),key).toString('base64url')})};
}
export function displayId(device){
  return device?digest(device).slice(0,12).toUpperCase().match(/.{4}/g).join('-'):'';
}
const message=context=>Buffer.from(JSON.stringify(['LAN-Agent device v1',...context]));
export function verified(proof,...context){
  const {device,signature}=proof||{};
  if(typeof device!=='string'||typeof signature!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(device)||
     !/^[A-Za-z0-9_-]{86}$/.test(signature))throw invalid();
  const key=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:device},format:'jwk'});
  if(key.export({format:'jwk'}).x!==device||
     !verify(null,message(context),key,Buffer.from(signature,'base64url')))throw invalid();
  return device;
}

// Reuse the original local folder without retaining an old connection secret.
// Neither side accepts a directory name from the network. Receiver slots bind
// both identities, the canonical project path and its filesystem identity.
// Controller slots instead use a signed, opaque scope supplied by the receiver.
export function archiveId(peer){
  const id=peer.archive??digest(typeof peer==='string'?peer:peer.key).slice(0,20);
  if(typeof id!=='string'||!/^[a-f0-9]{20}$/.test(id))throw invalid();
  return id;
}
export function history(home,role,local,remote,...scope){
  const dir=join(home,'device-history');
  const index=digest(JSON.stringify([role,local,remote,...scope]));
  const saved=config(dir,index);
  const archive=saved?archiveId(saved):'';
  return {
    archive,
    attach(peer,upgrade=false){
      if(upgrade&&archive&&archive!==archiveId(peer))throw invalid();
      peer.device=remote;
      // Even if a receiver reuses a connection key, the first mirror for a
      // signed pairing is addressed by the verified endpoints and scope.
      peer.archive=archive||(role==='mirror'&&!upgrade?index.slice(0,20):archiveId(peer));
      if(!archive)putConfig(dir,index,{archive:peer.archive});
    }
  };
}
export function scopeTag(record){
  return digest(JSON.stringify(['LAN-Agent history v1',record.device,archiveId(record)]));
}
export function acceptReceiver(home,local,peer,{tag,proof},channel,upgrade=false){
  if(typeof tag!=='string'||!/^[a-f0-9]{64}$/.test(tag))throw invalid();
  const device=verified(proof,'receiver',channel,local.device,tag);
  if(peer.device&&peer.device!==device)throw invalid();
  history(home,'mirror',local.device,device,tag).attach(peer,upgrade);
}
