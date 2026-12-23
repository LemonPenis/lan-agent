import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {installDesktop,install,prepareDeepSeek} from './install.mjs';
import {checkWorker} from './verify.mjs';

const target=process.argv[2]?.match(/^--target=(codex|deepseek|both|receiver)$/)?.[1];
if(!target||process.argv.length!==3)throw Error('请选择 --target=codex、deepseek、both 或 receiver。');
if(process.platform!=='win32'||process.arch!=='x64'||Number(process.versions.node.split('.')[0])<24)
  throw Error('本版安装程序需要 Windows x64 和 Node.js 24 或更高版本。');
const root=fileURLToPath(new URL('../',import.meta.url));
const home=join(homedir(),'.lan-agent');
const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const result=spawnSync(ps,['-NoProfile','-NonInteractive','-File',join(root,'scripts','build.ps1')],{
  cwd:root,stdio:'inherit',windowsHide:true,timeout:120000
});
if(result.error)throw result.error;
if(result.status!==0)throw Error('桌面程序构建失败，请检查本机脚本策略和 .NET Framework。');
delete process.env.LAN_AGENT_UI;
console.log('本地接收和会话窗口',installDesktop(home));
console.log('文字和图片可直接在窗口发送。发送视频时操控端需安装 FFmpeg 与 FFprobe。远程执行需要 GPT-6.3 Astra 极高档。');
if(target==='deepseek'||target==='both'){
  const {directory}=prepareDeepSeek(home);
  checkWorker(join(directory,'src','main.mjs'));
  console.log('DeepSeek Harness 本地插件已生成。请用插件管理器安装这个目录',directory);
}
if(target==='codex'||target==='both'){
  checkWorker(join(root,'src','main.mjs'));
  install(home);
}
console.log('安装过程中没有开启接收或发起远程任务。');
