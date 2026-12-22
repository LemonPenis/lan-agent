import { mkdirSync, cpSync, writeFileSync, readFileSync,existsSync,copyFileSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { codexPath } from '../src/binary.mjs';

const source=fileURLToPath(new URL('../',import.meta.url));
export function prepareDeepSeek(home=join(homedir(),'.lan-agent')){
  const directory=join(home,'deepseek-bundle');
  cpSync(join(source,'deepseek'),directory,{recursive:true});
  cpSync(join(source,'src'),join(directory,'src'),{recursive:true});
  // Resolve the executable and worker during local setup, no profile editing.
  const yml=join(directory,'cordis.patch.yml');
  const patch=readFileSync(yml,'utf8').replace('command: node','command: '+JSON.stringify(process.execPath))
    .replace(/!!js .+/,()=>JSON.stringify(join(directory,'src','main.mjs')));
  writeFileSync(yml,patch);
  return {directory};
}
export function installDesktop(home=join(homedir(),'.lan-agent')){
  const exe=process.env.LAN_AGENT_UI||join(source,'dist','LAN-Agent.exe');
  if(!existsSync(exe))throw Error('缺少桌面程序，请先运行安装脚本。');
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
  const mcp={mcpServers:{lan_agent:{command:process.execPath,args:['--disable-warning=ExperimentalWarning',join(runtime,'main.mjs'),'mcp']}}};
  writeFileSync(join(plugin,'.mcp.json'),JSON.stringify(mcp,null,2));
  const registry={name:'lan-local',interface:{displayName:'双机协作'},plugins:[{
    name:'lan-agent',source:{source:'local',path:'./plugins/lan-agent'},
    policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'},category:'Productivity'
  }]};
  writeFileSync(join(catalog,'marketplace.json'),JSON.stringify(registry,null,2));
  return market;
}
export function install(home=join(homedir(),'.lan-agent'),env=process.env){
  installDesktop(home);
  const dir=build(home);
  for (const args of [['plugin','marketplace','add','./'],['plugin','add','lan-agent@lan-local','--json']]){
    const r=spawnSync(codexPath(),args,{cwd:dir,env,stdio:'inherit',windowsHide:true,timeout:60000});
    if(r.error)throw r.error;
    if(r.status!==0) throw Error('Codex 未完成安装，插件源目录 '+dir);
  }
  console.log('安装完成。重新打开 Codex，在新会话中使用 $lan-agent。');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))install();
