// Pinned reads on Base or Anvil. Only local Anvil may use an injected wallet.
import { createPublicClient, http, custom, isAddressEqual, type Address, type Hex, type PublicClient } from 'viem';
import { base, foundry } from 'viem/chains';
import { createClientV3, type ActionV3, type MADBountyClientV3, type PlanV3 } from '@mad-bounty/sdk';
import { validatePinnedAnvilV3, V3_LOCAL_CHAIN_ID, V3_LOCAL_RPC, type PinnedAnvilV3, type V3Pin, isLocalPreviewHost } from '../v3/pinned';

export interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

export function v3PublicClient(cfg: V3Pin): PublicClient {
  return createPublicClient({ chain: cfg.chainId === 8453 ? base : foundry, transport: http(cfg.rpcUrl, { retryCount: 0, timeout: 8_000 }), pollingInterval: 400 }) as PublicClient;
}

const clients = new Map<string, { key: string; client: MADBountyClientV3 }>();

/** SDK client for the pinned deployment. The SDK re-checks chain id, runtime hash and token on every read. */
export function getV3Client(cfg: V3Pin): MADBountyClientV3 {
  const key = `${cfg.core}:${cfg.token}:${cfg.runtimeCodeHash}`;
  const hit = clients.get(cfg.rpcUrl);
  if (hit && hit.key === key) return hit.client;
  const client = createClientV3({
    publicClient: v3PublicClient(cfg) as unknown as Parameters<typeof createClientV3>[0]['publicClient'],
    chainId: cfg.chainId, core: cfg.core, token: cfg.token, runtimeCodeHash: cfg.runtimeCodeHash,
  });
  clients.set(cfg.rpcUrl, { key, client });
  return client;
}

/** Wait for a local transaction receipt; throws with the revert reason when it failed. */
export async function waitV3Receipt(cfg: PinnedAnvilV3, hash: Hex) {
  const pub = v3PublicClient(cfg);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 30_000 });
  if (receipt.status !== 'success') throw new Error(`Transaction reverted on the local chain (${hash}).`);
  return receipt;
}

export function injectedLocalProvider(): Eip1193 | undefined {
  if (typeof window === 'undefined' || !isLocalPreviewHost(window.location.hostname)) return undefined;
  const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  return eth && typeof eth.request === 'function' ? eth : undefined;
}

const HEX_CHAIN = `0x${V3_LOCAL_CHAIN_ID.toString(16)}`;

/** Ask an injected wallet for an account and move it to local Anvil 31337. Local test funds only. */
export async function connectLocalV3Wallet(provider: Eip1193): Promise<Address> {
  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[];
  if (!accounts?.length) throw new Error('The wallet shared no account.');
  const current = Number(await provider.request({ method: 'eth_chainId' }));
  if (current !== V3_LOCAL_CHAIN_ID) {
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: HEX_CHAIN }] });
    } catch (e) {
      const code = (e as { code?: number })?.code;
      if (code !== 4902 && !/unrecognized|not been added|4902/i.test(String((e as Error)?.message))) throw e;
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: HEX_CHAIN, chainName: 'Anvil Local (v3 preview)', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: [V3_LOCAL_RPC],
        }],
      });
    }
    const after = Number(await provider.request({ method: 'eth_chainId' }));
    if (after !== V3_LOCAL_CHAIN_ID) throw new Error(`The wallet is on chain ${after}; the v3 preview only signs on local Anvil ${V3_LOCAL_CHAIN_ID}.`);
  }
  return accounts[0] as Address;
}

// Block height may advance (notably on approval); no transaction field may change.
function matches(a: PlanV3, b: PlanV3) {
  const same = (x: PlanV3['transaction'], y: PlanV3['transaction']) =>
    x.from === y.from && x.to === y.to && x.chainId === y.chainId && x.value === y.value && x.data === y.data;
  return a.action === b.action && same(a.transaction, b.transaction) &&
    (a.approval && b.approval ? same(a.approval, b.approval) && a.approval.spender === b.approval.spender &&
      a.approval.amount === b.approval.amount : a.approval === b.approval);
}

export async function sendLocalV3Plan(cfg: PinnedAnvilV3, provider: Eip1193, plan: PlanV3,
  review: { input: ActionV3; account: Address; current: () => boolean }, onStep?: (label: string, hash: Hex) => void) {
  if (typeof window !== 'undefined' && !isLocalPreviewHost(window.location.hostname)) throw new Error('Local host required.');
  const checked = validatePinnedAnvilV3(cfg);
  if (!checked.ok) throw new Error(checked.error);
  const pin = checked.config;
  const { account, current } = review;
  const input = structuredClone(review.input), reviewed = structuredClone(plan);
  const local = v3PublicClient(pin);
  const wallet = createPublicClient({ chain: foundry, transport: custom(provider, { retryCount: 0 }), cacheTime: 0 });
  const walletSdk = createClientV3({ ...pin, publicClient: wallet as unknown as Parameters<typeof createClientV3>[0]['publicClient'] });

  async function send(step: 'approval' | 'action') {
    // Both providers must independently pass SDK deployment and action preflight.
    const [fresh, injected] = await Promise.all([
      getV3Client(pin).plan(account, input, true), walletSdk.plan(account, input, true),
    ]);
    const [head, walletHead] = await Promise.all([local.getBlock(), wallet.getBlock()]);
    if (!head.hash || head.hash !== walletHead.hash || head.number !== fresh.blockNumber || head.number !== injected.blockNumber ||
        head.number < reviewed.blockNumber || !matches(reviewed, fresh) || !matches(reviewed, injected)) {
      throw new Error('Chain or plan changed. Review again.');
    }
    const tx = step === 'approval' ? fresh.approval! : fresh.transaction;
    const accounts = await provider.request({ method: 'eth_accounts' });
    if (!Array.isArray(accounts) || !accounts[0] || !isAddressEqual(accounts[0], account)) throw new Error('Selected account changed.');
    if (Number(await provider.request({ method: 'eth_chainId' })) !== V3_LOCAL_CHAIN_ID) throw new Error('Wallet chain changed.');
    if (!current() || !matches(plan, reviewed) || plan.blockNumber !== reviewed.blockNumber ||
        !isAddressEqual(tx.to, step === 'approval' ? pin.token : pin.core)) throw new Error('Plan changed. Review again.');
    const hash = await provider.request({ method: 'eth_sendTransaction', params: [{
      chainId: HEX_CHAIN, from: tx.from, to: tx.to, data: tx.data, value: '0x0',
    }] }) as Hex;
    onStep?.(step, hash);
    const receipt = await waitV3Receipt(pin, hash);
    const mined = await local.getTransaction({ hash });
    if (receipt.transactionHash !== hash || !mined.to || !isAddressEqual(mined.to, tx.to) ||
        !isAddressEqual(mined.from, tx.from) || mined.input !== tx.data || mined.value !== tx.value) {
      throw new Error('Confirmed transaction changed.');
    }
    return hash;
  }
  const approval = reviewed.approval ? await send('approval') : undefined;
  return { approval, hash: await send('action') };
}
