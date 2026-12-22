import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {prepareDeepSeek} from '../scripts/install.mjs';

// Opt in to the installed Harness client libraries. No real profile, model call
// or LAN peer is used. The caller supplies a loopback peer in a temporary home.
export async function deepSeekTools(t,root,home,env){
  const require=createRequire(resolve(root,'node_modules','@deepseek-ai','dsh-mcp-client','package.json'));
  const load=name=>import(pathToFileURL(require.resolve(name)));
  const {Config,createMcpToolDefinition}=await load('@deepseek-ai/dsh-mcp-client');
  const {Client}=await load('@modelcontextprotocol/client');
  const {StdioClientTransport}=await load('@modelcontextprotocol/client/stdio');
  const {parse}=await load('yaml');
  const {directory}=prepareDeepSeek(home);
  const [row]=parse(readFileSync(join(directory,'cordis.patch.yml'),'utf8'))[0].insert;
  assert.equal(row.name,'@deepseek-ai/dsh-mcp-client');
  const parsed=await Config['~standard'].validate(row.config);
  assert.equal(parsed.issues,undefined);
  const config=parsed.value;
  assert.equal(config.serverName,'lan_agent');
  assert.equal(config.transport,'stdio');
  assert.equal(config.command,process.execPath);
  assert.deepEqual(config.args,[join(directory,'src','main.mjs'),'mcp']);
  const client=new Client({name:'lan-agent-integration-test',version:'1.0.0'});
  t.after(()=>client.close());
  await client.connect(new StdioClientTransport({
    command:config.command,args:config.args,env,cwd:home,stderr:'ignore'
  }));
  const {tools}=await client.listTools();
  assert.equal(tools.length,10);
  const definitions=new Map(tools.map(tool=>{
    const name='mcp__'+config.serverName+'__'+tool.name;
    return [name,createMcpToolDefinition({},{
      ...tool,name,rawName:tool.name,
      call:args=>client.callTool({name:tool.name,arguments:args})
    })];
  }));
  return async(name,args)=>{
    const tool=definitions.get('mcp__lan_agent__'+name);
    assert.ok(tool,'missing '+name);
    const result=await tool.execute(args,{});
    return JSON.parse(result.content[0].text);
  };
}
