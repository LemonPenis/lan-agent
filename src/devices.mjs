import {hostname} from 'node:os';
import {randomUUID} from 'node:crypto';
import {config,putConfig} from './store.mjs';
import {newKey} from './net.mjs';
import {authorized} from './direct.mjs';
import {displayId} from './identity.mjs';

export const primary='lan-agent-1';
export function displayName(value){
  return Array.from(String(value||'').normalize('NFC').replace(/[^\p{L}\p{N}._ ()·-]/gu,'').replace(/\s+/g,' ').trim()).slice(0,32).join('');
}
export function localName(home){
  return displayName(config(home,'device')?.name)||displayName(hostname())||'LAN Agent';
}
export function rename(home,value){
  const name=displayName(value);
  if(!name||name!==String(value).normalize('NFC').trim())throw Error('请使用 1 至 32 个字母、汉字、数字、空格或 . _ - ( ) ·');
  putConfig(home,'device',{name});
  return name;
}
// Pre-0.7 profiles have one TLS identity. Keep it and its history on upgrade.
export function devices(saved){
  if(!saved?.paired)return [];
  if(Array.isArray(saved.controllers))return saved.controllers;
  return [{id:primary,key:saved.key,name:displayName(saved.controller)||'已配对电脑',ip:'',auto:authorized(saved)}];
}
export function makeDevice(saved,name,ip){
  if(!saved.paired)return {id:primary,key:saved.key,name,ip,auto:false};
  return {id:randomUUID(),key:newKey(),name,ip,auto:false};
}
export function writeDevices(home,saved,records){
  const controllers=records.map(({id,key,name,ip,auto,device,archive})=>({id,key,name,ip,auto,device,archive}));
  saved.paired=controllers.length>0;
  saved.controllers=controllers;
  saved.controller=controllers[0]?.name||'';
  if(!controllers.some(c=>c.auto))delete saved.direct;
  putConfig(home,'host',saved);
}
export const onlineFor=20000;
export function presence(records,receiver,automatic,now=Date.now()){
  return records.map(({id,name,ip,auto,device})=>{
    const client=receiver?.clients.get(id);
    const seen=client?.seen||0;
    const recent=t=>!!t&&now>=t&&now-t<onlineFor;
    const windows=[...(client?.windows?.values()||[])].filter(w=>recent(w.at));
    const online=windows.length>0||recent(client?.activity);
    return {id,name,ip,deviceId:displayId(device),auto:automatic&&!!auto,temporary:!!client?.temporary,
      online,windowOpen:windows.length>0,paused:windows.length>0&&windows.every(w=>w.paused),busy:!!(client?.host.active||client?.archive.active),seen};
  });
}
