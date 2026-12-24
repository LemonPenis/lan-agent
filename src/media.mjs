import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {safePart,verifyDir} from './project.mjs';
import {uuid} from './store.mjs';

const MiB=1024*1024, chunk=768*1024;
const image=/\.(?:png|jpe?g|gif|bmp|webp)$/i;
const video=/\.(?:mp4|m4v|mov|webm|mkv|avi)$/i;

function jpeg(value,limit){
  if(typeof value!=='string'||value.length>limit||!value.startsWith('/9j/')||/[^A-Za-z0-9+/=]/.test(value))
    throw Error('图片或预览内容无效，请重新选择。');
  const bytes=Buffer.from(value,'base64');
  if(bytes.length<8||bytes.at(-2)!==255||bytes.at(-1)!==217||bytes.toString('base64')!==value)
    throw Error('图片数据不完整。');
  // Verify the encoded dimensions before sending a preview to the WPF decoder.
  const maxSide=limit===32000?256:2048;
  let pos=2;
  while(pos+9<bytes.length&&bytes[pos]===255){
    const tag=bytes[pos+1],length=bytes.readUInt16BE(pos+2);
    if(length<2||pos+2+length>bytes.length||tag===218)break;
    if(tag>=192&&tag<=194&&length>=8){
      const width=bytes.readUInt16BE(pos+7),height=bytes.readUInt16BE(pos+5);
      if(width>0&&height>0&&width<=maxSide&&height<=maxSide)return value;
      break;
    }
    pos+=2+length;
  }
  throw Error('图片尺寸无效，请重新添加附件。');
}

// Project filenames and all model inputs are rebuilt from validated fields.
// Absolute controller paths and full images never enter the synced transcript.
export function validateMedia(raw=[],originals=false,saveKind=''){
  if(saveKind!==''&&(!originals||!['image','video'].includes(saveKind)))throw Error('原件类型无效。');
  if(!Array.isArray(raw)||raw.length>4||typeof originals!=='boolean'||(originals&&!raw.length))
    throw Error('每条消息最多可附 4 个文件。');
  let bytes=0,frames=0,total=0;
  const media=raw.map(m=>{
    if(typeof m?.name!=='string'||m.name.length>150||!Number.isSafeInteger(m.size)||m.size<=0||
       !Array.isArray(m.frames)||!m.frames.length||m.frames.length>8)throw Error('附件信息无效。');
    const name=safePart(m.name);
    const kind=video.test(name)?'video':image.test(name)?'image':null;
    if(!kind||m.kind!==kind||(kind==='image'&&m.frames.length!==1))throw Error('不支持该附件类型。');
    frames+=m.frames.length;
    if(!saveKind||kind===saveKind)total+=m.size;
    const thumb=jpeg(m.thumb,32000);
    const images=m.frames.map(f=>{
      if(!Number.isFinite(f.seconds)||f.seconds<0||f.seconds>86400)throw Error('时间无效。');
      const data=jpeg(f.jpeg,2200000);
      bytes+=data.length;
      return {jpeg:data,seconds:Math.round(f.seconds*100)/100};
    });
    return {name,kind,size:m.size,thumb,frames:images};
  });
  if(frames>16||bytes>6400000)throw Error('一次最多 16 帧，视觉数据上限约 4.5 MiB。请分次发送。');
  if(originals&&total===0)throw Error('未选择对应类型的原件。');
  if(originals&&total>128*MiB)throw Error('每次发送原件总量不超过 128 MiB，可取消发送原件继续分析。');
  return media;
}
export function mediaCards(media,originals,saveKind=''){
  return media.map(({name,kind,size,thumb,frames})=>({name,kind,size,thumb,count:frames.length,originals:originals&&(!saveKind||kind===saveKind)}));
}
export function mediaInputs(media,paths=[]){
  return media.flatMap((m,i)=>{
    const description=m.kind==='video'?'视频采样画面，时间（秒）为 '+m.frames.map(f=>f.seconds).join('、')+'。未提供音轨或逐帧内容。':'图片';
    const location=paths[i]?'原件已保存到项目 '+paths[i]:'这是分析预览，未保存原件。';
    return [{type:'text',text:'附件 '+(i+1)+'「'+m.name+'」 '+description+' '+location,text_elements:[]},
      ...m.frames.map(f=>({type:'image',url:'data:image/jpeg;base64,'+f.jpeg}))];
  });
}

// The receiver creates a new directory only after host approval. No client
// supplied destination, overwrite, shell commands or arbitrary file types.
export function receiveOriginals(root,media,active,signal){
  verifyDir(root);
  const base=path.join(root,'LAN-Input');
  if(!fs.existsSync(base))fs.mkdirSync(base);
  verifyDir(base);
  const folder=randomUUID(),dir=path.join(base,folder);
  fs.mkdirSync(dir);
  const created=[];
  active.hashes=[];
  const files=media.map((m,i)=>(i+1)+'-'+m.name);
  return new Promise((resolve,reject)=>{
    let index=0,offset=0,timer,fd,hash,closed=false;
    const check=()=>{verifyDir(root);verifyDir(base);verifyDir(dir);};
    const abort=()=>finish(Error('已取消发送原件。'));
    const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>finish(Error('等待原件超时')),45000);};
    function finish(error){
      if(closed)return;
      closed=true;clearTimeout(timer);signal.removeEventListener('abort',abort);
      delete active.upload;
      if(fd!=null)try{fs.closeSync(fd);}catch{}
      if(error){
        try{
          check();
          for(const name of created)try{fs.unlinkSync(path.join(dir,name));}catch{}
          fs.rmdirSync(dir);
        }catch{}
        reject(error);
      }else resolve(files.map(name=>'LAN-Input/'+folder+'/'+name));
    }
    active.upload=req=>{
      try{
        const m=media[index];
        if(closed||!m||req.index!==index||req.offset!==offset||typeof req.data!=='string'||req.data.length>chunk*4/3)
          throw Error('原件分块顺序有误。');
        const buf=Buffer.from(req.data,'base64');
        if(buf.length!==Math.min(chunk,m.size-offset))throw Error('原件长度有误。');
        check();
        if(!offset){
          if(!validContainer(m.name,buf))throw Error('媒体格式与扩展名不匹配。');
          fd=fs.openSync(path.join(dir,files[index]),'wx',0o600);
          created.push(files[index]);hash=createHash('sha256');
        }
        if(fs.writeSync(fd,buf)!==buf.length)throw Error('写入中断。');
        hash.update(buf);offset+=buf.length;
        if(offset===m.size){
          if(hash.digest('hex')!==req.sha256)throw Error('原件校验失败。');
          active.hashes.push(req.sha256);
          fs.closeSync(fd);fd=null;index++;offset=0;
        }
        if(index===media.length)finish();else reset();
        return {index,offset};
      }catch(e){finish(e);throw Error('接收原件失败，请核对媒体文件和目录。');}
    };
    reset();signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
  });
}
function validContainer(name,b){
  const head=b.subarray(0,12).toString('latin1');
  switch(path.extname(name).toLowerCase()){
    case '.jpg':case '.jpeg':return b[0]===255&&b[1]===216&&b[2]===255;
    case '.png':return head.startsWith('\x89PNG\r\n\x1a\n');
    case '.gif':return /^GIF8[79]a/.test(head);
    case '.bmp':return head.startsWith('BM');
    case '.webp':return /^RIFF....WEBP/s.test(head);
    case '.avi':return /^RIFF....AVI /s.test(head);
    case '.mkv':case '.webm':return head.startsWith('\x1aE\xdf\xa3');
    default:return /^(?:ftyp|moov|mdat|wide|free)$/.test(head.slice(4,8));
  }
}

export async function sendOriginals(request,id,requestId,media,paths,signal,progress){
  const call=(op,p={})=>request({op,id:uuid(id),requestId:uuid(requestId),...p});
  const total=media.reduce((sum,m)=>sum+m.size,0);
  let sent=0;
  try{
    const until=Date.now()+180000;
    progress(0,total,true);
    while(true){
      signal.throwIfAborted();
      const r=await call('uploadStatus');
      if(r.ready)break;
      if(!r.pending)return;
      if(Date.now()>until)throw Error('等待确认超时，已停止上传。');
      await sleep(450,undefined,{signal});
    }
    for(let index=0;index<media.length;index++){
      const m=media[index],file=paths[index];
      const fd=fs.openSync(file,'r');
      try{
        const stat=fs.fstatSync(fd);
        if(!stat.isFile()||stat.size!==m.size||path.basename(file)!==m.name)throw Error('所选原件已改变。');
        const hash=createHash('sha256');
        for(let offset=0;offset<m.size;offset+=chunk){
          signal.throwIfAborted();
          const buf=Buffer.alloc(Math.min(chunk,m.size-offset));
          if(fs.readSync(fd,buf)!==buf.length)throw Error('读取原件中断。');
          hash.update(buf);
          const sha256=offset+buf.length===m.size?hash.digest('hex'):undefined;
          await call('upload',{index,offset,data:buf.toString('base64'),sha256});
          sent+=buf.length;progress(sent,total,false);
        }
      }finally{fs.closeSync(fd);}
    }
  }catch(e){
    await call('cancelUpload').catch(()=>{});
    throw Error(signal.aborted?'原件发送已取消。':'原件传输中断，请先同步会话。'+e.message);
  }
}
