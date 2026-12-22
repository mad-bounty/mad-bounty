import {
  encodeFunctionData, erc20Abi, getAddress, hexToBytes, isAddress, keccak256, stringToHex,
  type Address, type Hex,
} from 'viem';
import { madBountyCoreV3Abi as abi } from './abiV3.js';
import {
  computeTermsHashV3, replayV3, V3_BURN_ADDRESS, V3_MAX_REVISIONS, V3_MODE_NAMES,
  V3_STATE_NAMES, V3_ZERO_ADDRESS, V3_ZERO_HASH, type V3Phase,
} from './v3Replay.js';
import type {
  ActionV3, DeliveryV3, JobV3, MADBountyClientV3Config, PlanV3, PostV3, TransactionV3,
} from './typesV3.js';

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(`v3: ${reason}`);
}
function address(a: Address): Address {
  check(typeof a === 'string' && isAddress(a) && a !== V3_ZERO_ADDRESS, 'invalid address');
  return getAddress(a);
}
function digest(h: Hex): Hex {
  check(typeof h === 'string' && /^0x[\da-fA-F]{64}$/.test(h) && h !== V3_ZERO_HASH, 'invalid digest');
  return h.toLowerCase() as Hex;
}
function checkBytes(data: Hex, max: number) {
  check(typeof data === 'string' && data.length <= 2 + 2 * max && /^0x(?:[\da-fA-F]{2})+$/.test(data), 'invalid bytes');
}
function substantive(data: Hex, max: number): Hex {
  checkBytes(data, max);
  const text = new TextDecoder().decode(hexToBytes(data)).trim();
  check(text && data.length !== 66 && !/^(?:0x)?[a-f\d]{32,}$/i.test(text), 'empty or naked hash');
  return data;
}
function delivery(d: DeliveryV3, exactRule: boolean) {
  const empty = '0x' as const;
  const keys = Object.keys(d);
  if ('body' in d) {
    check(keys.length === 1 && d.body !== undefined, 'ambiguous delivery');
    // A rule binds bytes, not prose. Apply the same bounds at claim and submit.
    const body = d.body;
    if (exactRule) checkBytes(body, 2048);
    else substantive(body, 2048);
    return { body, artifactDigest: keccak256(body), ref: empty, encRef: empty };
  }
  check(keys.length === 2 && ('ref' in d) !== ('encRef' in d), 'ambiguous delivery');
  const ref = d.ref ?? d.encRef;
  // Deliberately narrower than the contract. Never interpret as a URL or fetch.
  check(typeof ref === 'string' && /^ipfs:(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58})$/.test(ref)
    && !/^ipfs:[a-f0-9]+$/.test(ref), 'unsafe reference');
  const encoded = stringToHex(ref);
  return { body: empty, artifactDigest: digest(d.artifactDigest),
    ref: d.ref ? encoded : empty, encRef: d.encRef ? encoded : empty };
}
function post(p: PostV3, now: bigint, forbidden: Address[]) {
  check(typeof p.reward === 'bigint' && p.reward > 0n && p.reward < 2n ** 96n, 'reward');
  check(typeof p.tip === 'bigint' && p.tip > 0n && p.tip <= p.reward / 20n, 'tip');
  for (const n of [p.workWindow, p.reviewWindow]) {
    check(Number.isInteger(n) && n >= 86400 && n <= 2592000, 'window');
  }
  check(typeof p.openUntil === 'bigint' && p.openUntil > now && p.openUntil <= now + 2592000n, 'open deadline');
  const mode = V3_MODE_NAMES.indexOf(p.mode);
  check(mode >= 0 && (mode === 1) === (p.judge !== undefined)
    && (mode === 2) === (p.ruleCommitment !== undefined), 'mode');
  const judge = p.mode === 'VerifiedJudge' ? address(p.judge) : V3_ZERO_ADDRESS;
  check(!forbidden.includes(judge), 'judge');
  const ruleCommitment = p.mode === 'VerifiedRule' ? digest(p.ruleCommitment) : V3_ZERO_HASH;
  return { ...p, mode, judge, ruleCommitment, spec: substantive(p.spec, 2048) };
}
function validId(id: bigint) {
  check(typeof id === 'bigint' && id > 0n && id < 2n ** 256n, 'invalid id');
}

/** Reads and preflights only. No wallet, network selection, signatures or sends. */
export function createClientV3(config: MADBountyClientV3Config) {
  const { publicClient: rpc, chainId } = config;
  const core = address(config.core), token = address(config.token);
  const pin = digest(config.runtimeCodeHash);
  check(rpc && Number.isSafeInteger(chainId) && chainId > 0 && core !== token, 'deployment');

  async function snapshot() {
    check(await rpc.getChainId() === chainId, 'chain mismatch');
    const { number: blockNumber, timestamp } = await rpc.getBlock({ blockTag: 'latest' });
    check(typeof blockNumber === 'bigint', 'missing block');
    const call = { address: core, abi, blockNumber } as const;
    const [runtime, tokenCode] = await Promise.all([
      rpc.getCode({ address: core, blockNumber }), rpc.getCode({ address: token, blockNumber }),
    ]);
    check(runtime && runtime !== '0x' && keccak256(runtime) === pin, 'runtime mismatch');
    check(tokenCode && tokenCode !== '0x' && address(await rpc.readContract({ ...call, functionName: 'TOKEN' })) === token, 'token mismatch');
    async function job(id: bigint): Promise<JobV3> {
      validId(id);
      const [b, termsHash] = await Promise.all([
        rpc.readContract({ ...call, functionName: 'getBounty', args: [id] }),
        rpc.readContract({ ...call, functionName: 'termsHashOf', args: [id] }),
      ]);
      check(b.state !== 0, 'unknown job');
      check(computeTermsHashV3({ ...b, chainId: BigInt(chainId), core, id }) === termsHash, 'terms mismatch');
      return { ...b, termsHash, blockNumber, id };
    }
    function credit(id: bigint, who: Address) {
      validId(id);
      return rpc.readContract({ ...call, functionName: 'creditOf', args: [id, address(who)] });
    }
    return { call, blockNumber, timestamp, job, credit };
  }

  async function plan(sender: Address, input: ActionV3, acknowledgePublic: true): Promise<PlanV3> {
    check(acknowledgePublic === true, 'explicit public acknowledgement required');
    const a = structuredClone(input);
    const from = address(sender);
    const { call, timestamp, blockNumber, job, credit } = await snapshot();
    const tx = (to: Address, data: Hex): TransactionV3 => ({ chainId, from, to, data, value: 0n });
    function result(data: Hex, amount?: bigint): PlanV3 {
      const base = { action: a.action, blockNumber, transaction: tx(core, data) };
      if (!amount) return base;
      const approve = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [core, amount] });
      return { ...base, approval: { ...tx(token, approve), amount, spender: core } };
    }
    const reserved = [core, V3_BURN_ADDRESS, address(await rpc.readContract({ ...call, functionName: 'FEE_RECIPIENT' }))];
    if (a.action === 'post') {
      check(!reserved.includes(from), 'poster');
      const p = post(a.params, timestamp, [...reserved, from]);
      return result(encodeFunctionData({ abi, functionName: 'post', args: [p] }), p.reward + p.tip);
    }
    const { id } = a;
    const b = await job(id);
    function phase(expected: V3Phase, expired = false) {
      check(V3_STATE_NAMES[b.state] === expected, 'stale state');
      const end = expected === 'Rejected' ? b.coolingUntil : b.deadline;
      check((timestamp > end) === expired, 'deadline');
    }
    function round(n: number) { check(n === b.round, 'stale round'); }
    function evidence(n: number, hash: Hex) {
      round(n);
      check(digest(hash) === b.evidenceHash, 'stale evidence');
    }
    switch (a.action) {
      case 'cancel':
        phase('Open');
        check(from === b.poster, 'poster');
        return result(encodeFunctionData({ abi, functionName: 'cancel', args: [id] }));
      case 'expireOpen':
        phase('Open', true);
        return result(encodeFunctionData({ abi, functionName: 'expireOpen', args: [id] }));
      case 'acceptJudge':
      case 'claim': {
        phase('Open');
        check(digest(a.termsHash) === b.termsHash, 'stale terms');
        if (a.action === 'acceptJudge') {
          check(b.mode === 1 && from === b.judge && !b.judgeAccepted, 'judge consent');
          return result(encodeFunctionData({ abi, functionName: 'acceptJudge', args: [id, b.termsHash] }));
        }
        check(![...reserved, b.poster, b.judge].includes(from), 'worker');
        check(b.mode !== 1 || b.judgeAccepted, 'missing judge consent');
        if (b.mode === 2) {
          check(a.candidateBody !== undefined, 'VerifiedRule requires candidateBody');
          checkBytes(a.candidateBody, 2048);
          check(keccak256(a.candidateBody) === b.ruleCommitment, 'rule mismatch');
        }
        return result(encodeFunctionData({ abi, functionName: 'claim', args: [id, b.termsHash] }), b.reward);
      }
      case 'submit': {
        phase('Claimed');
        round(a.round);
        check(from === b.worker, 'worker');
        const d = delivery(a.delivery, b.mode === 2);
        check(b.mode !== 2 || (d.body !== '0x' && d.artifactDigest === b.ruleCommitment), 'rule mismatch');
        return result(encodeFunctionData({ abi, functionName: 'submit', args: [id, b.round, d] }));
      }
      case 'expireWork':
        phase('Claimed', true);
        round(a.round);
        return result(encodeFunctionData({ abi, functionName: 'expireWork', args: [id, b.round] }));
      case 'review':
      case 'revise':
      case 'reverse': {
        phase(a.action === 'reverse' ? 'Rejected' : 'Submitted');
        evidence(a.round, a.evidenceHash);
        check(b.mode === 0 ? from === b.poster : b.mode === 1 && a.action !== 'reverse' && from === b.judge, 'reviewer');
        const feedback = substantive(a.feedback, 512);
        if (a.action === 'review') {
          check(typeof a.accepted === 'boolean', 'decision');
          return result(encodeFunctionData({ abi, functionName: 'review', args: [id, b.round, b.evidenceHash, a.accepted, feedback] }));
        }
        check(a.action !== 'revise' || b.round < V3_MAX_REVISIONS, 'revision limit');
        return result(encodeFunctionData({ abi, functionName: a.action, args: [id, b.round, b.evidenceHash, feedback] }));
      }
      case 'expireReview':
        phase('Submitted', true);
        evidence(a.round, a.evidenceHash);
        return result(encodeFunctionData({ abi, functionName: 'expireReview', args: [id, b.round, b.evidenceHash] }));
      case 'finalizeReject':
        phase('Rejected', true);
        return result(encodeFunctionData({ abi, functionName: 'finalizeReject', args: [id] }));
      case 'withdraw':
      case 'withdrawFor': {
        const who = a.action === 'withdrawFor' ? address(a.beneficiary) : from;
        check(who !== core && await credit(id, who) > 0n, 'no credit');
        return result(a.action === 'withdraw'
          ? encodeFunctionData({ abi, functionName: 'withdraw', args: [id] })
          : encodeFunctionData({ abi, functionName: 'withdrawFor', args: [id, who] }));
      }
      default: throw new Error('v3: unknown action');
    }
  }
  return {
    plan,
    async getJob(id: bigint) { return (await snapshot()).job(id); },
    async termsHashOf(id: bigint) { return (await (await snapshot()).job(id)).termsHash; },
    async creditOf(id: bigint, who: Address) { return (await snapshot()).credit(id, who); },
    async listJobs(first: bigint, limit: number): Promise<JobV3[]> {
      validId(first);
      check(Number.isInteger(limit) && limit > 0 && limit <= 100, 'page size');
      const { call, job } = await snapshot();
      const last = await rpc.readContract({ ...call, functionName: 'nextId' });
      const page: Promise<JobV3>[] = [];
      for (let id = first; id <= last && page.length < limit; id++) page.push(job(id));
      return Promise.all(page);
    },
    async replay(fromBlock: bigint) {
      const { blockNumber } = await snapshot();
      return replayV3(rpc, { core, chainId, fromBlock, toBlock: blockNumber });
    },
  };
}
export type MADBountyClientV3 = ReturnType<typeof createClientV3>;
