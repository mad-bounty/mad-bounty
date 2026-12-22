#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { configFromEnv } from './config.js';
import { createServer, VERSION } from './server.js';

async function main() {
  const cfg = configFromEnv();
  const { server, runtime } = createServer(cfg);
  if (Object.keys(process.env).some(key => key.startsWith('MADB_V3_'))) {
    const { registerV3Tools } = await import('./v3Tools.js');
    registerV3Tools(server, process.env);
  }
  await server.connect(new StdioServerTransport());
  // stderr only: stdout is the MCP channel
  console.error(`madbounty-mcp ${VERSION} chain=${cfg.chainId} core=${cfg.core ?? 'UNSET'} signer=${runtime.signer ?? 'none (unsigned-tx mode)'}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
