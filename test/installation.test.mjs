import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareDeepSeek,build,failure} from '../scripts/install.mjs';
import {checkWorker} from '../scripts/verify.mjs';

test('安装失败显示步骤和处理建议，不回显本机错误详情',()=>{
  for(const [reason,expected] of [['EACCES',/写入权限/],['ENOSPC',/磁盘空间/],['unrecognized subcommand',/升级 Codex/],['ETIMEDOUT',/超时/]]){
    const e=failure('检查插件注册',{status:1,stderr:reason+' private-details'});
    assert.match(e.message,/检查插件注册失败/);
    assert.match(e.message,expected);
    assert.doesNotMatch(e.message,/private-details/);
  }
});

test('生成两种插件，验证路径、MCP 握手及未配对状态',()=>{
  const home=mkdtempSync(join(tmpdir(),'LAN 安装-'));
  const {directory}=prepareDeepSeek(home);
  const dsh=join(directory,'src','main.mjs');
  const patch=readFileSync(join(directory,'cordis.patch.yml'),'utf8');
  assert.ok(patch.includes(JSON.stringify(dsh)));
  assert.ok(patch.includes(JSON.stringify(process.execPath)));
  assert.ok(!patch.includes('!!js'));
  checkWorker(dsh);
  const marketplace=build(home);
  const server=JSON.parse(readFileSync(join(marketplace,'plugins','lan-agent','.mcp.json'),'utf8')).mcpServers.lan_agent;
  checkWorker(server.args.at(-2));
});
