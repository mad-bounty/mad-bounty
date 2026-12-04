// Point node_modules/@mad-bounty/sdk at the SDK in this repo (same approach as mcp/scripts/link-sdk.mjs).
//
// package.json depends on the PUBLISHED @mad-bounty/sdk so a published ai-sdk installs cleanly, but a
// clean `npm ci` then installs the released tarball (1.1.1), which predates helpers the repo sdk/src
// now exports (e.g. defaultDepositFor, the v2 API). Tests would run against stale code. Build ../../sdk,
// then copy its dist + package.json over the installed copy so tsc and vitest see the repo's SDK.
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const src = join(repo, 'sdk');
const dest = join(repo, 'integrations', 'ai-sdk', 'node_modules', '@mad-bounty', 'sdk');

const srcDist = join(src, 'dist');
if (!existsSync(join(srcDist, 'index.js'))) {
  console.error(`link-sdk: ${srcDist} is missing; run \`npm run build\` in sdk/ first`);
  process.exit(1);
}
if (!existsSync(join(dest, '..'))) {
  console.error(`link-sdk: ${dest} not found; run npm install in integrations/ai-sdk/ first`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
rmSync(join(dest, 'dist'), { recursive: true, force: true });
cpSync(srcDist, join(dest, 'dist'), { recursive: true });
writeFileSync(join(dest, 'package.json'), JSON.stringify({ ...pkg, dependencies: pkg.dependencies ?? {} }, null, 2) + '\n');
if (existsSync(join(src, 'README.md'))) cpSync(join(src, 'README.md'), join(dest, 'README.md'));
console.log(`link-sdk: node_modules/@mad-bounty/sdk -> sdk/dist (${pkg.version})`);
