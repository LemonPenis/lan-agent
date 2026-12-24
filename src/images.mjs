import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {safePart,verifyDir} from './project.mjs';
import {uuid} from './store.mjs';
import {mediaInputs} from './media.mjs';

const maxBytes=64*1024*1024;
const png=Buffer.from('89504e470d0a1a0a','hex');
const text=value=>({type:'text',text:value,text_elements:[]});
const missing='此前图片的原件或预览不可用。需要图片时请用户重新添加，并勾选“图片原件”。';
const invalid=()=>Object.assign(Error('图片原件已移动、替换或损坏。'),{code:'EIMAGECHANGED'});

// The only sources are files verified at the end of an approved upload.
// No tool argument, user text or model output is interpreted as a source path.
export function inputDirectory(root,folder){
  verifyDir(root);
  const base=path.join(root,'LAN-Input');
  verifyDir(base);
  const dir=path.join(base,uuid(folder));
  verifyDir(dir);
  return dir;
}
export function readOriginal(root,ref){
  const parts=ref.relative.split('/');
  if(parts.length!==3||parts[0]!=='LAN-Input'||!Number.isSafeInteger(ref.size)||
     ref.size<1||ref.size>maxBytes||!/\.(?:jpg|jpeg|png|gif|bmp)$/i.test(parts[2]))throw invalid();
  const dir=inputDirectory(root,parts[1]);
  const name=path.join(dir,safePart(parts[2]));
  const stat=fs.lstatSync(name,{bigint:true});
  if(!stat.isFile()||stat.nlink!==1n||stat.size!==BigInt(ref.size)||fs.realpathSync.native(name)!==name)throw invalid();
  const fd=fs.openSync(name,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const opened=fs.fstatSync(fd,{bigint:true});
    if(opened.ino!==stat.ino||opened.dev!==stat.dev||opened.nlink!==1n||opened.size!==stat.size)throw invalid();
    const data=Buffer.alloc(ref.size);
    if(fs.readSync(fd,data,0,data.length,0)!==ref.size||createHash('sha256').update(data).digest('hex')!==ref.digest)throw invalid();
    return data;
  }finally{fs.closeSync(fd);}
}

// Only the installed, local LAN Agent helper receives bytes via anonymous pipes.
export function render(command,data,signal){
  const exe=process.env.LAN_AGENT_UI;
  if(!exe||!path.isAbsolute(exe)||!fs.existsSync(exe))throw Error('请在新版 LAN Agent 窗口中接收图片。');
  const header=Buffer.from(JSON.stringify(command));
  if(header.length>65536||!data.length||data.length>maxBytes)throw Error('图像处理超过限制。');
  const size=Buffer.alloc(4);size.writeUInt32LE(header.length);
  return new Promise((resolve,reject)=>{
    const proc=execFile(exe,['--lan-image-worker'],{windowsHide:true,encoding:'buffer',timeout:30000,
      signal,maxBuffer:command.thumbnail?600*1024:command.preview?1500000:maxBytes},(error,output)=>{
      if(error||!output?.length)reject(Object.assign(Error('图像处理失败，请检查原件格式、尺寸和轮廓。'),{code:'EIMAGERENDER'}));
      else resolve(output);
    });
    proc.stdin.on('error',()=>{});
    proc.stdin.write(size);proc.stdin.write(header);proc.stdin.end(data);
  });
}

export const cutoutSpec={
  type:'function',name:'project_cutout',
  description:'从本次提供的项目图片原件中按轮廓抠图，输出同尺寸透明 PNG。保留多边形内像素，嵌套轮廓可挖空。坐标以完整图片左上角为 (0,0)，右下角为 (1000,1000)。请沿主体边缘精细标注，勿用简单外框代替主体。返回实际文件相对路径。',
  inputSchema:{type:'object',properties:{
    image:{type:'integer',minimum:1,maximum:4,description:'输入中明确可抠图的图片编号'},
    polygons:{type:'array',minItems:1,maxItems:64,description:'每个轮廓是按边界顺序排列的 [x,y] 点数组。所有轮廓合计最多 4096 点。',items:{
      type:'array',minItems:3,items:{type:'array',minItems:2,maxItems:2,items:{type:'integer',minimum:0,maximum:1000}}}}
  },required:['image','polygons'],additionalProperties:false}
};
function selection(args,refs){
  const fail=()=>{throw Error('图片编号或轮廓无效。');};
  if(!args||Object.keys(args).some(k=>!['image','polygons'].includes(k)))fail();
  const {image,polygons}=args;
  const ref=refs.find(x=>x.index===image);
  if(!ref||!Array.isArray(polygons)||!polygons.length||polygons.length>64)fail();
  let n=0;
  for(const line of polygons){
    if(!Array.isArray(line)||line.length<3||(n+=line.length)>4096)fail();
    for(const pair of line)if(!Array.isArray(pair)||pair.length!==2||
      pair.some(x=>!Number.isInteger(x)||x<0||x>1000))fail();
  }
  return ref;
}
function savePNG(root,bytes){
  if(bytes.length>maxBytes||bytes.length<33||!bytes.subarray(0,8).equals(png)||bytes[25]!==6)
    throw Error('未生成透明 PNG。');
  verifyDir(root);
  const out=path.join(root,'LAN-Output');
  if(!fs.existsSync(out))fs.mkdirSync(out);
  verifyDir(out);
  const leaf='抠图-'+randomUUID()+'.png';
  fs.writeFileSync(path.join(out,leaf),bytes,{flag:'wx',mode:0o600});
  return 'LAN-Output/'+leaf;
}

// Per pairing, bounded and in memory only. Previews are never persisted here.
// A chat stores only its own last approved originals and their verified digests.
export class Pictures{
  constructor(root,write,log,worker=render){
    this.root=root;this.write=write;this.log=log;this.worker=worker;
    this.cache=new Map();
  }
  remember(chat,media,paths,job){
    this.cache.delete(chat.id);
    const refs=[],images=[];
    for(const [i,m] of media.entries()){
      if(m.kind!=='image')continue;
      images.push({index:i+1,item:m});
      if(paths[i])refs.push({index:i+1,relative:paths[i],size:m.size,digest:job.hashes[i]});
    }
    delete chat.pictures;
    if(refs.length)chat.pictures={requestId:job.requestId,refs};
    if(images.length&&!refs.length){
      if(this.cache.size>=2)this.cache.delete(this.cache.keys().next().value);
      this.cache.set(chat.id,{requestId:job.requestId,images});
    }
  }
  async context(chat,media,paths,job,signal){
    const inputs=mediaInputs(media,paths);
    const last=chat.messages.findLast(m=>m.role==='user'&&m.approved&&m.media?.length);
    if(!last?.media.some(x=>x.kind==='image'))return {inputs};
    const refs=chat.pictures?.requestId===last.requestId?chat.pictures.refs:[];
    const available=[];
    if(!media.length){
      const cached=this.cache.get(chat.id);
      if(cached?.requestId===last.requestId){
        inputs.push(text('以下是本会话上一次获准发送的图片预览。没有原件，不能用于原尺寸抠图。'));
        inputs.push(...mediaInputs(cached.images.map(x=>x.item)));
      }else{
        let length=0;
        for(const ref of refs){
          try{
            const original=readOriginal(this.root,ref);
            const jpeg=await this.worker({preview:true},original,signal);
            const base64=jpeg.toString('base64');
            if((length+=base64.length)>6400000)break;
            inputs.push(text('本会话此前获准保存的图片 '+ref.index+'，项目内原件 '+ref.relative),
              {type:'image',url:'data:image/jpeg;base64,'+base64});
            available.push(ref);
          }catch(error){
            signal.throwIfAborted();
            this.log('reuseImage',{error});
            inputs.push(text('图片 '+ref.index+' 不可读取。'+missing));
          }
        }
        if(!refs.length)inputs.push(text(missing));
      }
      if(inputs.some(x=>x.type==='image'))this.log('reuseImage');
    }else available.push(...refs);
    if(!available.length||!this.write||!process.env.LAN_AGENT_UI)return {inputs};
    inputs.push(text('可使用 project_cutout 的图片编号为 '+available.map(x=>x.index).join('、')+'。仅在用户要求抠图或移除背景时使用。'));
    let attempts=0;
    const outputs=[];
    const cutout=async args=>{
      try{
        signal.throwIfAborted();
        if(++attempts>4)throw Error('本轮抠图次数已达上限。');
        const ref=selection(args,available);
        const bytes=readOriginal(this.root,ref);
        const result=await this.worker({polygons:args.polygons},bytes,signal);
        signal.throwIfAborted();
        const relative=savePNG(this.root,result);
        this.log('cutout');outputs.push(relative);
        return relative;
      }catch(error){this.log('cutout',{error});throw error;}
    };
    return {inputs,cutout,outputs};
  }
}
