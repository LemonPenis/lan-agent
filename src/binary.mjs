import { isAbsolute, join, delimiter } from 'node:path';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export function codexPath(){
  if(process.platform!=='win32')return 'codex';
  // Never resolve an executable relative to the remote workspace.
  for(const dir of (process.env.PATH||'').split(delimiter)){
    if(!isAbsolute(dir))continue;
    const exe=join(dir,'codex.exe');
    if(existsSync(exe))return exe;
  }
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const prefix=execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation'
  ],{windowsHide:true,encoding:'utf8',timeout:15000}).trim().replace(/^\uFEFF/,'');
  const exe=join(prefix,'app','resources','codex.exe');
  if(isAbsolute(exe)&&existsSync(exe))return exe;
  throw Error('找不到 Codex，请检查桌面应用或安装 CLI 并加入 PATH。');
}
