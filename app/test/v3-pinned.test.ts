// Base pins and the separate local Anvil opt-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  clearPinnedConfig, isLocalPreviewHost, loadPinnedConfig, savePinnedConfig, validatePinnedAnvilV3,
  V3_BASE_PIN, V3_ANVIL_PIN, V3_LOCAL_STORAGE_KEY, type ConfigStorage,
} from '../src/v3/pinned';

import { v3PublicClient, sendLocalV3Plan } from '../src/chain/v3';

const HERE = dirname(fileURLToPath(import.meta.url));

function mem(init: Record<string, string> = {}): ConfigStorage & { dump(): Record<string, string> } {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, v); },
    removeItem: (k) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

test('isLocalPreviewHost accepts only loopback hosts', () => {
  for (const h of ['localhost', 'LOCALHOST', '127.0.0.1', '[::1]', '::1']) assert.equal(isLocalPreviewHost(h), true, h);
  for (const h of ['madbounty.org', 'www.madbounty.org', 'localhost.evil.com', '127.0.0.1.nip.io', '10.0.0.1', '', 'evil-localhost']) {
    assert.equal(isLocalPreviewHost(h), false, h);
  }
});

test('validatePinnedAnvilV3 accepts the pinned Anvil config and rejects anything else', () => {
  const ok = validatePinnedAnvilV3(V3_ANVIL_PIN);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.config.chainId, 31337);
    assert.equal(ok.config.rpcUrl, 'http://127.0.0.1:8681');
    assert.match(ok.config.runtimeCodeHash, /^0x[0-9a-f]{64}$/);
  }
  const bad: [string, unknown][] = [
    ['not an object', 'hello'],
    ['array', []],
    ['public chain', { ...V3_ANVIL_PIN, chainId: 8453 }],
    ['base sepolia', { ...V3_ANVIL_PIN, chainId: 84532 }],
    ['remote rpc', { ...V3_ANVIL_PIN, rpcUrl: 'https://base-rpc.publicnode.com' }],
    ['other local port', { ...V3_ANVIL_PIN, rpcUrl: 'http://127.0.0.1:8545' }],
    ['https local', { ...V3_ANVIL_PIN, rpcUrl: 'https://127.0.0.1:8681' }],
    ['zero core', { ...V3_ANVIL_PIN, core: '0x0000000000000000000000000000000000000000' }],
    ['bad token', { ...V3_ANVIL_PIN, token: '0x1234' }],
    ['same core and token', { ...V3_ANVIL_PIN, token: V3_ANVIL_PIN.core }],
    ['zero hash', { ...V3_ANVIL_PIN, runtimeCodeHash: `0x${'0'.repeat(64)}` }],
    ['short hash', { ...V3_ANVIL_PIN, runtimeCodeHash: '0x1234' }],
    ['missing hash', { chainId: 31337, rpcUrl: 'http://127.0.0.1:8681', core: V3_ANVIL_PIN.core, token: V3_ANVIL_PIN.token }],
    ['extra url field', { ...V3_ANVIL_PIN, url: 'https://madbounty.org' }],
  ];
  for (const [name, raw] of bad) assert.equal(validatePinnedAnvilV3(raw).ok, false, name);
});

test('loadPinnedConfig requires a loopback host and ignores anything URL-shaped', () => {
  const storage = mem({ [V3_LOCAL_STORAGE_KEY]: JSON.stringify(V3_ANVIL_PIN) });
  assert.equal(loadPinnedConfig({ hostname: 'madbounty.org', storage }), undefined);
  assert.equal(loadPinnedConfig({ hostname: 'localhost.evil.com', storage }), undefined);
  const local = loadPinnedConfig({ hostname: 'localhost', storage });
  assert.equal(local?.core, V3_ANVIL_PIN.core);
  // A query/hash carrying a deployment is not an input to the loader at all.
  const withUrl = loadPinnedConfig({ hostname: 'localhost', storage: mem(), search: '?core=0x1', hash: '#/v3?token=0x2' } as never);
  assert.equal(withUrl, undefined);
  // Corrupt storage is treated as absent, never as a config.
  assert.equal(loadPinnedConfig({ hostname: 'localhost', storage: mem({ [V3_LOCAL_STORAGE_KEY]: '{nope' }) }), undefined);
  assert.equal(loadPinnedConfig({ hostname: 'localhost', storage: mem({ [V3_LOCAL_STORAGE_KEY]: JSON.stringify({ ...V3_ANVIL_PIN, chainId: 8453 }) }) }), undefined);
});

test('savePinnedConfig needs an explicit acknowledgement and a loopback host', () => {
  const storage = mem();
  const env = { hostname: 'localhost', storage };
  assert.equal(savePinnedConfig(env, V3_ANVIL_PIN, false).ok, false);
  assert.equal(storage.dump()[V3_LOCAL_STORAGE_KEY], undefined);
  assert.equal(savePinnedConfig({ hostname: 'madbounty.org', storage }, V3_ANVIL_PIN, true).ok, false);
  assert.equal(savePinnedConfig(env, { ...V3_ANVIL_PIN, chainId: 8453 }, true).ok, false);
  const saved = savePinnedConfig(env, V3_ANVIL_PIN, true);
  assert.equal(saved.ok, true);
  assert.equal(loadPinnedConfig(env)?.core, V3_ANVIL_PIN.core);
  clearPinnedConfig(storage);
  assert.equal(loadPinnedConfig(env), undefined);
});

test('the pinned config module never reads a URL, query or hash', () => {
  const src = readFileSync(join(HERE, '../src/v3/pinned.ts'), 'utf8');
  for (const banned of ['location.search', 'location.hash', 'URLSearchParams', 'location.href', 'document.URL']) {
    assert.equal(src.includes(banned), false, `pinned.ts must not reference ${banned}`);
  }
});


test('Base reads use the recorded mainnet deployment and cannot pass local send validation', async () => {
  const d = JSON.parse(readFileSync(new URL('../../deployments/base-v3.json', import.meta.url), 'utf8'));
  assert.deepEqual(V3_BASE_PIN, { chainId: 8453, core: d.core, token: d.token, runtimeCodeHash: d.runtimeCodeHash, rpcUrl: d.rpc });
  assert.equal(v3PublicClient(V3_BASE_PIN).chain?.id, 8453);
  assert.equal(validatePinnedAnvilV3(V3_BASE_PIN).ok, false);
  let touched = false;
  await assert.rejects(sendLocalV3Plan(V3_BASE_PIN as never, {
    request: async () => { touched = true; },
  }, null as never, null as never), /Only local Anvil/);
  assert.equal(touched, false);
});
