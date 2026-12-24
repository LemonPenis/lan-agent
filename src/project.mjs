import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX=1024*1024;
const filePath={type:'string',description:'项目相对路径，以 / 分隔。根目录用空字符串。'};
function tool(name,description,properties){
  return {type:'function',name,description,inputSchema:{type:'object',properties,required:Object.keys(properties),additionalProperties:false}};
}
export function specs(write){
  const tools=[tool('project_list','列出项目目录下的普通文件和子目录。',{path:filePath}),
    tool('project_read','读取项目内最多 1 MiB 的 UTF-8 文本。',{path:filePath})];
  if(write)tools.push(tool('project_write','在项目内新建或更新文本。对外提供的文件请放在 LAN-Output/。',{path:filePath,text:{type:'string'}}));
  return tools;
}
export function safePart(s){
  if(!s||s.startsWith('.')||s.length>200||/[. ]$|[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(s)||
    /^(con(in\$|out\$)?|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(s))throw Error('路径无效');
  return s;
}
export function verifyDir(p){
  const st=fs.lstatSync(p);
  if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(p)!==p)throw Error('目录已改变');
}
function checkFile(file){
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.nlink!==1||fs.realpathSync.native(file)!==file)throw Error('仅支持普通文件');
  return st;
}
function location(root,rel,create){
  verifyDir(root);
  if(typeof rel!=='string'||rel.length>2000)throw Error('路径无效');
  const parts=rel.split('/').map(safePart);
  const leaf=parts.pop();
  let dir=root;
  for(const name of parts){
    dir=path.join(dir,name);
    if(create&&!fs.existsSync(dir))fs.mkdirSync(dir);
    verifyDir(dir);
  }
  return path.join(dir,leaf);
}
export function projectTool(root,write,tool,args){
  const rel=args.path;
  if(tool==='project_list'){
    const dir=rel===''?root:location(root,rel,false);
    verifyDir(dir);
    const entries=[];
    for(const name of fs.readdirSync(dir)){
      try{
        const p=path.join(dir,safePart(name));
        const child=fs.lstatSync(p);
        if(child.isDirectory()){verifyDir(p);entries.push(name+'/');}
        else{checkFile(p);entries.push(name);}
      }catch{continue;}
      if(entries.length>=500)break;
    }
    return JSON.stringify(entries);
  }
  if(tool==='project_read'){
    const file=location(root,rel,false);
    const st=checkFile(file);
    if(st.size>MAX)throw Error('文件超过限制');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try{
      const loaded=fs.fstatSync(fd);
      if(st.ino!==loaded.ino||st.dev!==loaded.dev||loaded.nlink!==1||loaded.size>MAX)throw Error('文件已改变');
      const buf=Buffer.alloc(loaded.size);
      fs.readSync(fd,buf,0,buf.length,0);
      if(buf.includes(0))throw Error('不支持二进制文本');
      return new TextDecoder('utf8',{fatal:true}).decode(buf);
    }finally{fs.closeSync(fd);}
  }
  if(tool!=='project_write'||!write||typeof args.text!=='string'||Buffer.byteLength(args.text)>MAX)throw Error('未授权或文本过大');
  if(/\.(?:png|jpe?g|gif|bmp|webp)$/i.test(rel))throw Error('文本工具不能写入图片文件。');
  const target=location(root,rel,true);
  if(fs.existsSync(target))checkFile(target);
  const tmp=path.join(path.dirname(target),'.lan-'+randomUUID());
  const fd=fs.openSync(tmp,'wx',0o600);
  try{
    try{fs.writeFileSync(fd,args.text);}finally{fs.closeSync(fd);}
    location(root,rel,false);
    fs.renameSync(tmp,target);
  }catch(e){try{fs.unlinkSync(tmp);}catch{}throw e;}
  return rel;
}
