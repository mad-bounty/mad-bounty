#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { configFromEnv } from './config.js';
import { createServer, VERSION } from './server.js';
import { registerV3Tools } from './v3Tools.js';

async function main() {
  const cfg = configFromEnv();
  const { server, runtime } = createServer(cfg);
  // v3 is on by default wherever a verified deployment exists (Base 8453, Base Sepolia 84532)
  // and follows MADB_CHAIN_ID / MADB_RPC_URL. Explicit MADB_V3_* pins override and must be
  // complete; other chains without explicit pins get no v3 tools (no fallback).
  let v3 = false;
  try {
    v3 = registerV3Tools(server, process.env);
  } catch (e) {
    console.error(`madbounty-mcp ${VERSION}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  await server.connect(new StdioServerTransport());
  // stderr only: stdout is the MCP channel
  console.error(`madbounty-mcp ${VERSION} chain=${cfg.chainId} core=${cfg.core ?? 'UNSET'} signer=${runtime.signer ?? 'none (unsigned-tx mode)'} v3=${v3 ? 'on' : 'off'}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
