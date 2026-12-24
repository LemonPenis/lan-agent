import {appendFileSync,lstatSync,mkdirSync,readFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';

const limit=64*1024;
const events={
  startup:'窗口启动',shutdown:'窗口退出',start:'启动接收',stop:'停止接收',resume:'恢复直连',
  restore:'恢复接收',network:'检查网卡',rename:'修改设备名称',manage:'管理操控端',
  enableDirect:'开启直连',revoke:'撤销直连',clearTemporary:'取消临时信任',
  addController:'添加操控端',invite:'开放配对',endInvite:'停止邀请',inviteEnd:'邀请结束',
  discover:'查找电脑',connect:'请求配对',pair:'验证配对',paired:'保存配对',pairFailed:'配对失败',
  cancelPair:'取消配对',decide:'本机确认',forget:'解除配对',repair:'修复地址',
  incoming:'接收连接验证',inboundReconnect:'收到续连验证',reconnect:'一键续连',autoReconnect:'自动重连',disconnect:'断开连接',status:'检查连接',
  pausePeer:'暂停连接',presence:'检查在线状态',
  online:'上线',offline:'离线',heartbeat:'在线心跳',probe:'探测连接',state:'读取状态',
  ask:'发送任务',sync:'同步记录',list:'记录列表',read:'读取记录',recordsFolder:'查看记录目录',
  cancelLocal:'本机中止',cancelRemote:'请求中止',abortSend:'停止发送',video:'视频取帧',
  sendOriginal:'选择发送原件',sendPreview:'选择发送预览',previewOnly:'收到图片预览',saveOriginal:'保存原件',
  reuseImage:'续聊读取图片',cutout:'轮廓抠图',inputDirectory:'定位原件目录',
  projectZip:'项目打包',download:'下载',cancelDownloads:'停止下载',
  diagnose:'插件检测',install:'安装插件',deepseek:'准备 DeepSeek 插件',queueUpdate:'准备更新',
  updateReady:'更新就绪',export:'导出诊断',warning:'窗口提示'
};
const actions={remove:'移除',direct:'开启直连',confirm:'逐次确认'};
// The text of an error, including errors returned by another machine, never
// enters a log entry. Only these predefined categories may reach the export.
const reasons={
  videoTools:['未检测到视频取帧工具',/FFmpeg|FFprobe/i],
  video:['视频解码失败',/视频提取画面|本地视频文件/],
  media:['原件或预览无效',/原件校验|媒体格式|图片数据|图片尺寸|原件长度|原件分块/],
  missingImage:['图片已改变或不存在',/EIMAGECHANGED|ENOENT/],
  image:['图像处理失败',/EIMAGERENDER|轮廓无效|图像处理/],
  credentials:['原配对身份未通过验证',/EPEERAUTH/i],
  unpaired:['未保存配对',/ENOTPAIRED/i],
  scope:['被控端不支持项目隔离',/EPEERSCOPE/i],
  refused:['任务端口拒绝连接',/ECONNREFUSED/i],
  timeout:['连接或操作超时',/ETIMEDOUT|TIMEOUT|超时/i],
  unreachable:['网络不可达',/ENETUNREACH|EHOSTUNREACH|ENETDOWN|不可达/i],
  occupied:['端口占用',/EADDRINUSE|端口正被占用|其他接收窗口/i],
  adapter:['网卡或地址不可用',/EADDRNOTAVAIL|网卡|内网地址|局域网地址/i],
  handshake:['连接验证失败',/TLS|PSK|SSL|握手|无法验证该地址/i],
  dropped:['连接中断',/ECONNRESET|EPIPE|已断开/i],
  storage:['本地存储或权限异常',/EACCES|EPERM|ENOSPC|写入权限|磁盘空间|无法保存/i],
  folder:['项目目录异常',/项目文件夹|项目目录|原项目/i],
  auth:['配对或授权异常',/配对|授权|邀请|校验字样/],
  version:['版本或隔离模式不兼容',/版本不一致|隔离/],
  login:['Codex 登录异常',/登录|sign in/i],
  model:['模型配置异常',/GPT-|模型/i],
  codex:['Codex 客户端异常',/Codex/i],
  busy:['设备忙',/忙|请先等待|正在处理/],
  connection:['无法连接被控端',/无法连接|未连接|未接收|停止接收|离线/],
  other:['未分类异常',null]
};
function classify(error){
  const text=[error?.code,error?.cause?.code,error?.message,error]
    .filter(s=>typeof s==='string').map(s=>s.slice(0,1024)).join(' ');
  return Object.keys(reasons).find(k=>reasons[k][1]?.test(text))||'other';
}
function known(table,value){
  return typeof value==='string'&&Object.hasOwn(table,value);
}
function integer(x,min,max){return Number.isSafeInteger(x)&&x>=min&&x<=max;}

// Validate the same closed set of fields both before saving and on re-read.
// A damaged or locally modified log must not turn into an arbitrary text export.
function sanitize(row){
  if(!row||!known(events,row.event)||!integer(row.at,0,253402300799999)||typeof row.ok!=='boolean')return;
  const entry={at:row.at,event:row.event,ok:row.ok};
  if(!row.ok)entry.reason=known(reasons,row.reason)?row.reason:'other';
  if(known(actions,row.action))entry.action=row.action;
  if(integer(row.index,1,32))entry.index=row.index;
  if(integer(row.durationMs,0,3600000))entry.durationMs=row.durationMs;
  for(const k of ['direct','online','busy','changed','paused'])if(typeof row[k]==='boolean')entry[k]=row[k];
  return entry;
}
function size(file){
  const info=lstatSync(file,{throwIfNoEntry:false});
  if(!info)return 0;
  if(!info.isFile()||info.nlink!==1)throw Error('无效诊断文件');
  return info.size;
}
function read(file){
  try{
    const bytes=size(file);
    if(!bytes||bytes>limit)return [];
    const entries=[];
    for(const line of readFileSync(file,'utf8').split('\n')){
      if(!line)continue;
      try{
        const row=sanitize(JSON.parse(line));
        if(row)entries.push(row);
      }catch{}
    }
    return entries;
  }catch{return [];}
}
const yes=value=>value===true?'是':value===false?'否':'未知';
function format(row){
  const fields=[new Date(row.at).toISOString(),events[row.event],row.ok?'成功':'失败'];
  if(row.reason)fields.push(reasons[row.reason][0]);
  if(row.index)fields.push('操控端 #'+row.index);
  if(row.action)fields.push(actions[row.action]);
  if(row.durationMs!==undefined)fields.push(row.durationMs+' ms');
  for(const [key,title] of [['direct','直连'],['online','在线'],['busy','忙碌'],['changed','地址变化'],['paused','暂停']]){
    if(row[key]!==undefined)fields.push(title+' '+yes(row[key]));
  }
  return fields.join('  |  ');
}

export class Diagnostics {
  constructor(home){
    this.home=home;
    this.file=join(home,'diagnostics.jsonl');
    this.previous=join(home,'diagnostics.1.jsonl');
  }
  record(event,details={}){
    try{
      const {ok,error,action,index,durationMs,direct,online,busy,changed,paused}=details;
      const entry=sanitize({event,at:Date.now(),ok:ok!==false&&error==null,
        reason:error==null?'other':classify(error),action,index,durationMs,direct,online,busy,changed,paused});
      if(!entry)return;
      const line=JSON.stringify(entry)+'\n';
      mkdirSync(this.home,{recursive:true,mode:0o700});
      if(size(this.file)+Buffer.byteLength(line)>limit){
        size(this.previous);
        renameSync(this.file,this.previous);
      }
      appendFileSync(this.file,line,{encoding:'utf8',mode:0o600});
    }catch{this.writeFailed=true;}
  }
  report(state={},version='0.7.2'){
    const release=typeof version==='string'&&/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)?version:'未知';
    const rows=[...read(this.previous),...read(this.file)].slice(-300);
    const clients=Array.isArray(state.controllers)?state.controllers.slice(0,32):[];
    const lines=[
      'LAN Agent '+release+'  ·  本机诊断日志',
      '导出时间（UTC）  '+new Date().toISOString()+'    Node.js '+process.versions.node,
      '仅包含运行状态和操作类别。设备序号对应当时的列表顺序，移除后可能变化。',
      '', '当前状态',
      '可用局域网地址数量  '+(Array.isArray(state.ips)?state.ips.length:'未知'),
      '本机作为操控端    已保存配对 '+yes(!!state.peer)+'    正在配对 '+yes(state.pairing)+
        '    被控端在线 '+yes(state.peerOnline)+'    已获直连 '+yes(state.peerDirect)+'    本机暂停 '+yes(state.peerPaused),
      '本机作为被控端    正在接收 '+yes(state.receiving)+'    开放配对 '+yes(state.discovering)+
        '    启用直连 '+yes(state.direct)+'    项目可写 '+yes(state.write),
      '已授权操控端数量  '+clients.length
    ];
    clients.forEach((c,i)=>lines.push('操控端 #'+(i+1)+'    在线 '+yes(c?.online)+
      '    直连 '+yes(c?.auto)+'    忙碌 '+yes(c?.busy)+'    窗口心跳 '+yes(c?.windowOpen)+'    暂停 '+yes(c?.paused)));
    lines.push('','近期事件（UTC，最多 300 条，按记录顺序）');
    if(this.writeFailed)lines.push('部分日志写入失败，请检查用户目录权限和磁盘空间。');
    if(!rows.length)lines.push('暂无可用记录。');
    for(const row of rows)lines.push(format(row));
    return lines.join('\r\n')+'\r\n';
  }
}
