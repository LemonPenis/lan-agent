import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmdirSync} from 'node:fs';
import assert from 'node:assert/strict';

// Verify a worker without loading the user's pairing or contacting another device.
export function checkWorker(file){
  const temp=mkdtempSync(join(tmpdir(),'lan-agent-check-'));
  try{
    const messages=[
      {method:'initialize',params:{protocolVersion:'2025-06-18',clientInfo:{name:'check',version:'1'},capabilities:{}}},
      {method:'tools/list',params:{}},
      {method:'tools/call',params:{name:'remote_status',arguments:{}}}
    ].map((q,i)=>JSON.stringify({...q,id:i+1,jsonrpc:'2.0'}));
    const r=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',file,'mcp'],{
      env:{...process.env,HOME:temp,USERPROFILE:temp},cwd:temp,windowsHide:true,
      input:messages.join('\n')+'\n',encoding:'utf8',timeout:15000
    });
    if(r.error)throw r.error;
    if(r.status!==0)throw Error('MCP 未正常启动。'+r.stderr);
    const replies=r.stdout.trim().split(/\r?\n/).map(l=>JSON.parse(l));
    const get=id=>replies.find(x=>x.id===id).result;
    assert.equal(get(1).serverInfo.name,'lan-agent');
    assert.equal(get(2).tools.length,10);
    assert.equal(JSON.parse(get(3).content[0].text).paired,false);
    console.log('MCP',get(1).serverInfo.version,'· 10 项工具 · 空白配置状态检查通过');
  }finally{rmdirSync(temp);}
}
