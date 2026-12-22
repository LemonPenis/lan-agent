import { base } from './store.mjs';
import { mcp } from './mcp.mjs';

// Private entry point used by Codex. All interactive controls live in LAN-Agent.exe.
if(process.argv[2]==='mcp')await mcp(base);
