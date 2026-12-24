import {crc32,inflateSync} from 'node:zlib';
import {basename} from 'node:path';
import {imageInfo,publishedImage,localImage} from './files.mjs';
import {render} from './images.mjs';
import {config,uuid} from './store.mjs';
import {folderId} from './direct.mjs';

const signature=Buffer.from('89504e470d0a1a0a','hex');
const maxSize=600*1024;
const unavailable=()=>Error('图片预览不可用。');

// Never send URLs, paths, metadata or an arbitrary file from the peer to WPF.
// Keep only a bounded, non-interlaced RGBA bitmap with valid PNG checksums.
export function thumbnailPNG(bytes){
  if(bytes.length<57||bytes.length>maxSize||!bytes.subarray(0,8).equals(signature)||
     bytes.readUInt32BE(8)!==13||bytes.readUInt32BE(12)!==0x49484452||
     !bytes.subarray(24,29).equals(Buffer.from([8,6,0,0,0])))throw unavailable();
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if(!width||!height||width>720||height>720)throw unavailable();
  const image=[signature],compressed=[];
  for(let p=8,count=0;p<=bytes.length-12&&++count<=256;){
    const end=p+8+bytes.readUInt32BE(p);
    if(end>bytes.length-4||bytes.readUInt32BE(end)!==crc32(bytes.subarray(p+4,end)))throw unavailable();
    const type=bytes.readUInt32BE(p+4);
    if(p===8||type===0x49444154){
      image.push(bytes.subarray(p,end+4));
      if(p!==8)compressed.push(bytes.subarray(p+8,end));
    }else if(type===0x49454e44){
      if(end!==p+8||end+4!==bytes.length||!compressed.length)throw unavailable();
      const row=width*4+1;
      const data=Buffer.concat(compressed);
      const {buffer:raw,engine}=inflateSync(data,{maxOutputLength:row*height,info:true});
      if(raw.length!==row*height||engine.bytesWritten!==data.length)throw unavailable();
      for(let i=0;i<raw.length;i+=row)if(raw[i]>4)throw unavailable();
      image.push(bytes.subarray(p));
      return {png:Buffer.concat(image).toString('base64')};
    }else if(!(bytes[p+4]&32))throw unavailable();
    p=end+4;
  }
  throw unavailable();
}

// Verify each request independently even on a cache hit. Across all local
// pairings, keep at most 12 reduced images in memory and run at most two workers.
const cache=new Map();
let running=0;
export async function renderPublished(root,chat,file){
  return renderSource(()=>publishedImage(root,chat,file));
}
async function renderSource(source){
  try{
    if(running>=2)throw unavailable();
    const {bytes,digest}=source();
    if(cache.has(digest))return cache.get(digest);
    running++;
    try{
      const output=await render({thumbnail:true},bytes,AbortSignal.timeout(12000));
      const image=thumbnailPNG(output);
      if(cache.size>=12)cache.delete(cache.keys().next().value);
      cache.set(digest,image);
      return image;
    }finally{running--;}
  }catch{throw unavailable();}
}

export async function previewImage(app,{kind,archive,id,file,local=false}){
  try{
    if(local){
      if(kind!=='mirror')throw unavailable();
      return await renderSource(()=>app.local(kind,archive,db=>localImage(db.dir,db.read(uuid(id)),file)));
    }
    const chat=app.local(kind,archive,(db,{current})=>{
      if(!current)throw unavailable();
      return db.read(uuid(id));
    });
    if(kind==='inbox'){
      const saved=config(app.home,'host');
      if(!saved?.folder||folderId(saved.root)!==saved.folder)throw unavailable();
      return await renderPublished(saved.root,chat,file);
    }
    imageInfo(chat,file);
    const result=await app.useClient(client=>{
      if(basename(client.db.dir)!==archive)throw unavailable();
      return client.request({op:'previewImage',id,file});
    });
    if(typeof result?.png!=='string'||result.png.length>maxSize*4/3)throw unavailable();
    const bytes=Buffer.from(result.png,'base64');
    if(bytes.toString('base64')!==result.png)throw unavailable();
    return thumbnailPNG(bytes);
  }catch{throw unavailable();}
}
