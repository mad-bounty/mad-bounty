// Point node_modules/@mad-bounty/sdk at the SDK in this repo.
//
// mcp depends on the PUBLISHED @mad-bounty/sdk (^1.0.0) so the published package installs cleanly, but that
// means `npm ci` here installs the released tarball, and this server's tests would then compile and run
// against a stale SDK — silently missing whatever the repo's sdk/src gained since the release (that is how
// specCalldata/hashSpecExact first "did not exist" from mcp's point of view). Build ../sdk, then copy its
// dist + package.json over the installed copy so tsc and vitest see the code in this repo.
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const src = join(repo, 'sdk');
const dest = join(repo, 'mcp', 'node_modules', '@mad-bounty', 'sdk');

const srcDist = join(src, 'dist');
if (!existsSync(join(srcDist, 'index.js'))) {
  console.error(`link-sdk: ${srcDist} is missing; run \`npm run build\` in sdk/ first`);
  process.exit(1);
}
if (!existsSync(join(dest, '..'))) {
  console.error(`link-sdk: ${dest} not found; run npm install in mcp/ first`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
rmSync(join(dest, 'dist'), { recursive: true, force: true });
cpSync(srcDist, join(dest, 'dist'), { recursive: true });
writeFileSync(join(dest, 'package.json'), JSON.stringify({ ...pkg, dependencies: pkg.dependencies ?? {} }, null, 2) + '\n');
if (existsSync(join(src, 'README.md'))) cpSync(join(src, 'README.md'), join(dest, 'README.md'));
console.log(`link-sdk: node_modules/@mad-bounty/sdk -> sdk/dist (${pkg.version})`);
