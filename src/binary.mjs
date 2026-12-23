import { isAbsolute, join, delimiter } from 'node:path';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export function codexPath(){
  if(process.platform!=='win32')return 'codex';
  // Never resolve an executable relative to the remote workspace.
  const dirs=(process.env.PATH||'').split(delimiter).map(p=>p.replace(/^"|"$/g,'')).filter(isAbsolute);
  if(process.env.APPDATA)dirs.push(join(process.env.APPDATA,'npm'));
  for(const dir of dirs){
    if(!isAbsolute(dir))continue;
    const cli=join(dir,'node_modules','@openai','codex');
    const vendor=join('vendor','x86_64-pc-windows-msvc','codex','codex.exe');
    for(const exe of [join(dir,'codex.exe'),join(cli,vendor),
      join(cli,'node_modules','@openai','codex-win32-x64',vendor),
      join(dir,'node_modules','@openai','codex-win32-x64',vendor)]){
      if(existsSync(exe)&&!exe.toLowerCase().endsWith('\\microsoft\\windowsapps\\codex.exe'))return exe;
    }
  }
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  let prefix='';
  try{prefix=execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation'
  ],{windowsHide:true,encoding:'utf8',timeout:15000}).trim().replace(/^\uFEFF/,'');
  }catch{}
  const exe=join(prefix,'app','resources','codex.exe');
  if(isAbsolute(exe)&&existsSync(exe))return exe;
  const alias=dirs.map(d=>join(d,'codex.exe')).find(x=>existsSync(x));
  if(alias)return alias;
  throw Error('未找到 Codex。被控端请先安装并登录 Codex 桌面版，重开本窗口再检测。操控端可直接在“连接电脑”中使用。');
}
