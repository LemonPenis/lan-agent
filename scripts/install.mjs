import { mkdirSync, cpSync, writeFileSync, readFileSync,existsSync,copyFileSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { codexPath } from '../src/binary.mjs';

const source=fileURLToPath(new URL('../',import.meta.url));
function nodeFor(home){
  const exe=process.env.LAN_AGENT_UI;
  if(!exe)return process.execPath;
  const bundle=join(resolve(exe,'..'),'runtime','node24');
  if(resolve(process.execPath).toLowerCase()!==join(bundle,'node.exe').toLowerCase())return process.execPath;
  const local=join(home,'runtime','node24');
  if(local.toLowerCase()!==bundle.toLowerCase()){
    mkdirSync(local,{recursive:true});
    for(const file of ['node.exe','LICENSE']){
      const src=join(bundle,file),to=join(local,file);
      if(!existsSync(to)||!readFileSync(src).equals(readFileSync(to)))copyFileSync(src,to);
    }
  }
  return join(local,'node.exe');
}
export function prepareDeepSeek(home=join(homedir(),'.lan-agent')){
  const directory=join(home,'deepseek-bundle');
  cpSync(join(source,'deepseek'),directory,{recursive:true});
  cpSync(join(source,'src'),join(directory,'src'),{recursive:true});
  // Resolve the executable and worker during local setup, no profile editing.
  const yml=join(directory,'cordis.patch.yml');
  const patch=readFileSync(yml,'utf8').replace('command: node','command: '+JSON.stringify(nodeFor(home)))
    .replace(/!!js .+/,()=>JSON.stringify(join(directory,'src','main.mjs')));
  writeFileSync(yml,patch);
  return {directory};
}
export function installDesktop(home=join(homedir(),'.lan-agent')){
  const exe=process.env.LAN_AGENT_UI||join(source,'dist','LAN-Agent.exe');
  if(!existsSync(exe))throw Error('缺少桌面程序，请先运行安装脚本。');
  nodeFor(home);
  const target=join(home,'LAN-Agent.exe');
  if(resolve(exe)!==resolve(target)&&(!existsSync(target)||!readFileSync(exe).equals(readFileSync(target)))){
    mkdirSync(home,{recursive:true});
    copyFileSync(exe,target);
  }
  return target;
}
export function build(home) {
  const market=join(home,'lan-marketplace');
  const plugin=join(market,'plugins','lan-agent');
  const catalog=join(market,'.agents','plugins');
  mkdirSync(catalog,{recursive:true});
  mkdirSync(plugin,{recursive:true});
  const manifest=JSON.parse(readFileSync(join(source,'plugin','.codex-plugin','plugin.json'),'utf8'));
  cpSync(join(source,'plugin'),plugin,{recursive:true});
  const runtime=join(home,'runtime',manifest.version);
  cpSync(join(source,'src'),runtime,{recursive:true});
  const mcp={mcpServers:{lan_agent:{command:nodeFor(home),args:['--disable-warning=ExperimentalWarning',join(runtime,'main.mjs'),'mcp']}}};
  writeFileSync(join(plugin,'.mcp.json'),JSON.stringify(mcp,null,2));
  const registry={name:'lan-local',interface:{displayName:'双机协作'},plugins:[{
    name:'lan-agent',source:{source:'local',path:'./plugins/lan-agent'},
    policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'},category:'Productivity'
  }]};
  writeFileSync(join(catalog,'marketplace.json'),JSON.stringify(registry,null,2));
  return market;
}
export function failure(stage,result){
  const reason=String(result.error?.code||result.stderr||'').trim();
  const code=reason.match(/(?:EACCES|EPERM|EBUSY|ENOENT|ETIMEDOUT|ENOSPC)/)?.[0];
  let advice='请更新 Codex，重启后再试。独立窗口无需安装插件。';
  if(/EACCES|EPERM|EBUSY|denied|os error (?:5|32)\b|占用|拒绝访问/i.test(reason))advice='请关闭旧版 LAN Agent 窗口，检查用户目录的写入权限，再重试。';
  else if(/ENOSPC/.test(reason))advice='磁盘空间不足，请清理后重试。';
  else if(/timed out|ETIMEDOUT/i.test(reason))advice='命令超时，请检查 Codex 能否正常启动后重试。';
  else if(/unknown|unrecognized|unexpected argument|subcommand/i.test(reason))advice='当前 Codex 不支持所需的插件命令，请先升级 Codex。';
  else if(/auth|login|sign in/i.test(reason))advice='请先在本机打开 Codex 并完成登录。';
  return Error(stage+'失败（'+(code||'退出码 '+(result.status??'未知'))+'）。'+advice);
}
function cli(exe,args,stage,cwd,env=process.env){
  const result=spawnSync(exe,args,{cwd,env,encoding:'utf8',windowsHide:true,timeout:30000});
  if(result.error||result.status!==0)throw failure(stage,result);
  return result.stdout;
}
export function diagnose(exe=codexPath(),env=process.env){
  const version=cli(exe,['--version'],'启动 Codex',source,env).trim().slice(0,68);
  const raw=cli(exe,['plugin','list','--marketplace','lan-local','--json'],'检查插件注册',source,env);
  let rows;
  try{rows=JSON.parse(raw).installed;}catch{}
  if(!Array.isArray(rows))throw Error('无法核对插件列表，请更新 Codex 后重试。');
  const entry=rows.find(p=>p.pluginId==='lan-agent@lan-local'&&p.installed);
  return {version,plugin:entry?.version||'',enabled:!!entry?.enabled};
}
export function install(home=join(homedir(),'.lan-agent'),env=process.env){
  const exe=codexPath();
  installDesktop(home);
  const dir=build(home);
  cli(exe,['plugin','marketplace','add','./'],'注册本地插件源',dir,env);
  cli(exe,['plugin','add','lan-agent@lan-local','--json'],'安装 LAN Agent 插件',dir,env);
  const result=diagnose(exe,env);
  const expected=JSON.parse(readFileSync(join(source,'plugin','.codex-plugin','plugin.json'),'utf8')).version;
  if(result.plugin!==expected)throw Error('插件文件已生成，但 Codex 尚未注册当前版本，请更新 Codex 后重新安装。');
  console.log('Codex 插件',result.plugin,result.enabled?'已启用，重启 Codex 后使用 $lan-agent。':'已安装，请在 Codex 插件页启用。');
  return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const result=process.argv[2]==='check'?diagnose():install();
    process.send?.({result});
  }catch(e){
    const error=e.code?failure('读写本地插件目录',{error:e}).message:e.message;
    if(process.send)process.send({error});
    else console.error(error);
    process.exitCode=1;
  }
}
