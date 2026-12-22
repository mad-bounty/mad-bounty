// Protocol v3 preview: an educational, undeployed page by default. On localhost only, an explicit
// opt-in to the pinned Anvil config (chain 31337, 127.0.0.1:8681) unlocks the full lifecycle through
// the SDK. No URL, query or hash can supply a deployment.
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Address, Hex } from 'viem';
import type { ActionV3, PlanV3, V3BountyReplay, V3ModeName, V3Replay } from '@mad-bounty/sdk';
import { useAsync, useNow } from '../hooks';
import { useStore } from '../store';
import { Btn, Modal, Notice } from '../components';
import { usdcShort, shortAddr } from '../../model/format';
import {
  clearPinnedConfig, isLocalPreviewHost, loadPinnedConfig, savePinnedConfig, V3_ANVIL_PIN, V3_LOCAL_STORAGE_KEY,
  validatePinnedAnvilV3, type ConfigStorage, type PinnedAnvilV3,
} from '../../v3/pinned';
import {
  actionInput, buildPostV3, deadlineRows, EMPTY_POST, historyOf, MODE_BLURB, MODE_LABEL, NEEDS_BODY, NEEDS_FEEDBACK, VERIFIED_RULE_CLAIM_RISK,
  outcomeReason, ROLE_LABEL, roleOf, unsignedExport, v3Actions, type PostDraft, type V3Action,
} from '../../v3/model';
import {
  connectLocalV3Wallet, getV3Client, injectedLocalProvider, sendLocalV3Plan, waitV3Receipt,
} from '../../chain/v3';

function browserEnv() {
  let storage: ConfigStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  try { storage = window.localStorage; } catch { /* private mode */ }
  return { hostname: location.hostname, storage };
}

// The preview state is a tiny observable so the home page and the bounty page agree after opt-in.
function usePin(): [PinnedAnvilV3 | undefined, (p: PinnedAnvilV3 | undefined) => void] {
  const env = useMemo(browserEnv, []);
  const [pin, setPin] = useState<PinnedAnvilV3 | undefined>(() => loadPinnedConfig(env));
  const update = (p: PinnedAnvilV3 | undefined) => {
    if (p) savePinnedConfig(env, p, true); else clearPinnedConfig(env.storage);
    setPin(p);
  };
  return [pin, update];
}

export function V3Page({ id }: { id?: bigint }) {
  const [pin, setPin] = usePin();
  if (!pin) return <V3Preview setPin={setPin} />;
  return id === undefined ? <V3Local pin={pin} setPin={setPin} /> : <V3Bounty key={String(id)} id={id} pin={pin} />;
}

// ---------------------------------------------------------------------------------------------
// Default: undeployed educational page. Static text only, never a transaction.
// ---------------------------------------------------------------------------------------------
const MODES: V3ModeName[] = ['MAD', 'VerifiedJudge', 'VerifiedRule'];

function V3Preview({ setPin }: { setPin: (p: PinnedAnvilV3 | undefined) => void }) {
  const local = isLocalPreviewHost(location.hostname);
  const [ack, setAck] = useState(false);
  const [raw, setRaw] = useState('');
  const [msg, setMsg] = useState<string | undefined>();
  const enablePinned = () => {
    const r = savePinnedConfig(browserEnv(), V3_ANVIL_PIN, ack);
    if (r.ok) setPin(r.config); else setMsg(r.error);
  };
  const enablePasted = () => {
    if (!ack) { setMsg('Tick the acknowledgement first.'); return; }
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { setMsg('That is not valid JSON.'); return; }
    const r = savePinnedConfig(browserEnv(), parsed, true);
    if (r.ok) setPin(r.config); else setMsg(r.error);
  };
  return (
    <div class="wrap page v3page">
      <div class="phead">
        <div>
          <h1 class="ptitle">Protocol v3 preview</h1>
          <p class="psub">Local source only. Not deployed. No v3 address exists on any chain.</p>
        </div>
      </div>
      <Notice tone="warn" title="Preview — not a live service.">
        Protocol v3 is a local candidate. No v3 contract is deployed on Base, Base Sepolia or any other chain: there is no
        v3 address, token or fee recipient to interact with. Do not send funds to any address presented as v3. Nothing here
        is an offer or a promise of payment. Live today and unchanged: v1 and v2 on Base mainnet and Base Sepolia.
      </Notice>

      <section class="v3sec" aria-labelledby="v3-modes">
        <h2 class="sec-h" id="v3-modes">One escrow, two kinds of risk</h2>
        <p class="muted">One immutable ERC-20 per deployment, one fee recipient. R = poster reward. D = worker stake, equal to R. f = floor(R/20), charged only on a successful payment. Sunk funds are credited to a dead address, not burned from token supply.</p>
        <div class="v3grid">
          {MODES.map((m) => (
            <div class="v3card" key={m}>
              <h3>{MODE_LABEL[m]}</h3>
              <p>{MODE_BLURB[m]}</p>
            </div>
          ))}
        </div>
      </section>

      <section class="v3sec" aria-labelledby="v3-settle">
        <h2 class="sec-h" id="v3-settle">How each outcome settles</h2>
        <ul class="v3list">
          <li><strong>Accepted (MAD)</strong> — poster reviews; worker credited R − f + D. Bilateral, not verified.</li>
          <li><strong>Rejected (MAD)</strong> — R + D go to the sink after a 24h cooling window. Only the poster can reverse during cooling. Rejecting never refunds R.</li>
          <li><strong>Poster silence (MAD)</strong> — past the review deadline the worker is credited R − f + D as a timeout; the tip T goes once to whoever calls the close, even if that is the worker. Not verified work.</li>
          <li><strong>Named judge</strong> — subjective adjudication by a named judge: not objective verification and not bilateral. The judge must accept the exact funded terms before any claim, then accept, reject or request a bounded revision (max 3). Judge silence is unresolved: D returns to the worker, R is sunk, no fee.</li>
          <li><strong>Deterministic rule</strong> — the only objective verification: checked atomically at submission (keccak256(body) == ruleCommitment, never the raw body). A failed proof reverts and the worker may retry before the work deadline.</li>
          <li><strong>Before claim</strong> — poster cancel or open-deadline expiry returns the reward. A first missed delivery refunds R and sinks D; a missed revision sinks both.</li>
          <li><strong>Credits</strong> — accounting entries, not cash. Resolution uses fixed-beneficiary pull credits; anyone can trigger a withdrawal, and the tokens always go to the beneficiary.</li>
        </ul>
      </section>

      <section class="v3sec" aria-labelledby="v3-missing">
        <h2 class="sec-h" id="v3-missing">What does not exist yet</h2>
        <p>No deployment, no verified addresses, no completed audit claim, no onchain readback, no independent walkthrough. No public v3 deployment, SDK package, MCP tool, CLI command, indexer or explorer feed. Unpublished local preview source exists in this repository only: the v3 SDK source (abiV3, clientV3, v3Replay), opt-in v3 MCP tools, opt-in v3 AI SDK tools, the read-only replay CLI and this local app route; none of it is in the published packages. The pilot stays suspended.</p>
        <p><a href="/manual/v3-ops.txt">v3 operational preview (manual)</a> · <a href="/v3.json">v3.json</a> · <a href="/docs">Docs</a> · for live work use <a href="#/">v1/v2 bounties</a>.</p>
      </section>

      {local ? (
        <section class="v3sec v3local" aria-labelledby="v3-local">
          <h2 class="sec-h" id="v3-local">Local Anvil preview (localhost only)</h2>
          <Notice tone="info" title="This browser is on localhost.">
            A local, throwaway chain can run the full v3 lifecycle for review. The only accepted config is the pinned Anvil
            deployment on chain 31337 at http://127.0.0.1:8681 — the addresses below are local test addresses, never public ones.
            Nothing is sent to Base or any public network. Unsigned transactions can be exported at any time; sending is optional
            and requires an injected wallet on chain 31337, an explicit confirmation of the exact plan, and disposable test accounts only.
          </Notice>
          <pre class="v3code mono small">{JSON.stringify(V3_ANVIL_PIN, null, 2)}</pre>
          <label class="v3check">
            <input type="checkbox" checked={ack} onChange={(e) => setAck((e.target as HTMLInputElement).checked)} />
            <span>I understand this is a local test chain with test funds only, not a deployment, and I will not use it with real funds.</span>
          </label>
          {msg && <Notice tone="danger">{msg}</Notice>}
          <div class="v3row">
            <Btn disabled={!ack} onClick={enablePinned}>Enable local preview with the pinned config</Btn>
          </div>
          <details class="v3details">
            <summary>Use a different local deployment JSON</summary>
            <p class="muted small">Only chain 31337, http://127.0.0.1:8681 and a non-zero runtime hash are accepted. Deploy with <span class="mono">forge build &amp;&amp; node app/scripts/v3-local-deploy.mjs</span>, then paste the printed JSON.</p>
            <textarea class="v3ta mono" rows={6} value={raw} onInput={(e) => setRaw((e.target as HTMLTextAreaElement).value)} placeholder='{"chainId":31337,"rpcUrl":"http://127.0.0.1:8681","core":"0x…","token":"0x…","runtimeCodeHash":"0x…"}' />
            <div class="v3row"><Btn kind="ghost" disabled={!ack || !raw.trim()} onClick={enablePasted}>Validate and use this config</Btn></div>
          </details>
        </section>
      ) : (
        <p class="muted small">The interactive local preview is only available when the app is opened on localhost. This page stays static text everywhere else.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Local preview: post form + job list.
// ---------------------------------------------------------------------------------------------
function useLocalWallet() {
  const [acct, setAcct] = useState<Address>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const connect = async () => {
    setBusy(true); setErr(undefined);
    try {
      const p = injectedLocalProvider();
      if (!p) throw new Error('No injected wallet found. Install a browser wallet that supports local networks, or use the unsigned export.');
      setAcct(await connectLocalV3Wallet(p));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return { acct, err, busy, connect };
}

// One sheet owns one review. Edits, cancellation and navigation invalidate in-flight work too.
function useReview(pin: PinnedAnvilV3, account?: Address) {
  const epoch = useRef(0);
  const [review, setReview] = useState<{ plan: PlanV3; input: ActionV3; current: () => boolean }>();
  const cancel = () => { epoch.current++; setReview(undefined); };
  useLayoutEffect(() => () => { epoch.current++; }, [pin, account]);
  const prepare = async (input: ActionV3) => {
    if (!account) return;
    const ticket = ++epoch.current, route = location.href, provider = injectedLocalProvider();
    const current = () => ticket === epoch.current && route === location.href && provider === injectedLocalProvider() &&
      JSON.stringify(loadPinnedConfig(browserEnv())) === JSON.stringify(pin);
    const plan = await getV3Client(pin).plan(account, input, true);
    if (current()) setReview({ plan, input, current });
  };
  const sending = useRef(false);
  const send = async () => {
    const provider = injectedLocalProvider();
    if (sending.current) throw new Error('Confirmation already in progress.');
    if (!review || !account || !provider || !review.current()) {
      cancel();
      throw new Error('Review expired. Prepare again.');
    }
    sending.current = true;
    try {
      return await sendLocalV3Plan(pin, provider, review.plan, { account, input: review.input, current: review.current });
    } finally { sending.current = false; cancel(); }
  };
  return { plan: review?.plan, prepare, send, cancel };
}

function V3Local({ pin, setPin }: { pin: PinnedAnvilV3; setPin: (p: PinnedAnvilV3 | undefined) => void }) {
  const wallet = useLocalWallet();
  const client = useMemo(() => getV3Client(pin), [pin.core, pin.token, pin.runtimeCodeHash]);
  const jobs = useAsync(async () => {
    const r: V3Replay = await client.replay(0n);
    return r.bounties.slice().sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, 50);
  }, [pin.core, pin.token, pin.runtimeCodeHash]);
  const [draft, setDraft] = useState<PostDraft>(EMPTY_POST);
  const review = useReview(pin, wallet.acct), { plan } = review;
  const [planErr, setPlanErr] = useState<string>();
  const [result, setResult] = useState<string>();
  const set = (k: keyof PostDraft, v: string) => { review.cancel(); setDraft((d) => ({ ...d, [k]: v })); };

  const prepare = async () => {
    setPlanErr(undefined); setResult(undefined);
    try {
      const me = wallet.acct;
      if (!me) throw new Error('Connect the local wallet first.');
      const now = Math.floor(Date.now() / 1000);
      const built = buildPostV3(draft, now, me);
      if (!built.ok) throw new Error(built.errors.join(' '));
      await review.prepare({ action: 'post', params: built.params });
    } catch (e) { setPlanErr(e instanceof Error ? e.message : String(e)); }
  };
  const send = async () => {
    if (!plan || !wallet.acct) return;
    setPlanErr(undefined);
    try {
      const r = await review.send();
      setResult(`Confirmed on local Anvil: ${r.hash}`);
      setDraft(EMPTY_POST); jobs.reload();
    } catch (e) { setPlanErr(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <div class="wrap page v3page">
      <div class="phead">
        <div>
          <h1 class="ptitle">Protocol v3 preview <span class="chip">local Anvil</span></h1>
          <p class="psub">Chain {pin.chainId} · {pin.rpcUrl}. Local test funds only. Not a deployment.</p>
        </div>
        <Btn kind="ghost" size="sm" onClick={() => setPin(undefined)}>Leave local preview</Btn>
      </div>
      <Notice tone="warn" title="Local preview only.">
        Every read and write on this page targets the pinned local Anvil chain at {pin.rpcUrl}, never Base or Base Sepolia.
        Core <span class="mono">{shortAddr(pin.core)}</span> · token <span class="mono">{shortAddr(pin.token)}</span> · runtime <span class="mono">{shortAddr(pin.runtimeCodeHash)}</span>.
      </Notice>

      <section class="v3sec" aria-labelledby="v3-wallet">
        <h2 class="sec-h" id="v3-wallet">Local wallet</h2>
        {wallet.acct ? (
          <p>Connected as <span class="mono">{wallet.acct}</span>. Check that your wallet uses chain 31337 at {pin.rpcUrl} before signing.</p>
        ) : (
          <div class="v3row">
            <Btn onClick={wallet.connect} busy={wallet.busy}>Connect local wallet (Anvil 31337)</Btn>
            <span class="muted small">Or export unsigned transactions and sign them yourself. Never share a real wallet key with a local chain.</span>
          </div>
        )}
        {wallet.err && <Notice tone="danger">{wallet.err}</Notice>}
      </section>

      <section class="v3sec" aria-labelledby="v3-post">
        <h2 class="sec-h" id="v3-post">Post a v3 bounty (local)</h2>
        <div class="v3form">
          <label>Mode
            <select value={draft.mode} onChange={(e) => set('mode', (e.target as HTMLSelectElement).value)}>
              {MODES.map((m) => <option value={m}>{MODE_LABEL[m]}</option>)}
            </select>
          </label>
          <label>Reward R (token units, integer)<input inputMode="numeric" value={draft.reward} onInput={(e) => set('reward', (e.target as HTMLInputElement).value)} placeholder="100" /></label>
          <label>Finalizer tip T (integer, ≤ R/20)<input inputMode="numeric" value={draft.tip} onInput={(e) => set('tip', (e.target as HTMLInputElement).value)} placeholder="5" /></label>
          <label>Work window (hours, 24–720)<input inputMode="numeric" value={draft.workHours} onInput={(e) => set('workHours', (e.target as HTMLInputElement).value)} /></label>
          <label>Review window (hours, 24–720)<input inputMode="numeric" value={draft.reviewHours} onInput={(e) => set('reviewHours', (e.target as HTMLInputElement).value)} /></label>
          <label>Open deadline (hours from now, ≤ 720)<input inputMode="numeric" value={draft.openHours} onInput={(e) => set('openHours', (e.target as HTMLInputElement).value)} /></label>
          {draft.mode === 'VerifiedJudge' && (
            <label>Named judge address<input value={draft.judge} onInput={(e) => set('judge', (e.target as HTMLInputElement).value)} placeholder="0x…" /></label>
          )}
          {draft.mode === 'VerifiedRule' && (
            <label>Exact delivery body the rule will check (keccak256 becomes ruleCommitment)
              <input value={draft.ruleBody} onInput={(e) => set('ruleBody', (e.target as HTMLInputElement).value)} placeholder="the exact bytes a worker must submit" />
            </label>
          )}
          <label class="v3wide">Specification (≤ 2048 bytes, stored inline)<textarea rows={3} value={draft.spec} onInput={(e) => set('spec', (e.target as HTMLTextAreaElement).value)} /></label>
        </div>
        <p class="muted small">{MODE_BLURB[draft.mode]}</p>
        <div class="v3row">
          <Btn onClick={prepare} disabled={!wallet.acct}>Review exact amounts</Btn>
        </div>
        {planErr && <Notice tone="danger">{planErr}</Notice>}
        {result && <Notice tone="ok">{result}</Notice>}
      </section>

      <section class="v3sec" aria-labelledby="v3-jobs">
        <h2 class="sec-h" id="v3-jobs">Local bounties {jobs.data && <span class="count">{jobs.data.length}</span>}</h2>
        {jobs.error && <Notice tone="danger" title="Couldn't read the local chain.">{jobs.error}</Notice>}
        {!jobs.data && !jobs.error && <p class="muted">Reading local chain…</p>}
        {jobs.data && jobs.data.length === 0 && <p class="muted">No local v3 bounties yet. Post one above on the local chain.</p>}
        {jobs.data && jobs.data.length > 0 && (
          <ul class="v3jobs">
            {jobs.data.map((b) => (
              <li key={String(b.id)}>
                <a href={`#/v3/bounty/${b.id}`}>
                  <strong>#{String(b.id)}</strong> <span class="chip">{MODE_LABEL[b.mode]}</span> <span class="chip">{b.phase}</span>
                  <span class="mono">{usdcShort(b.reward)}</span>
                  {b.outcome && <span class="muted"> · {outcomeReason(b.outcome).title}</span>}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      {plan && (
        <ConfirmPlan title="Confirm post" plan={plan} pin={pin} canSend={!!wallet.acct} onSend={send} onCancel={review.cancel}
          summary={`Post a v3 bounty. Exact approval: ${plan.approval ? `${plan.approval.amount.toString()} token units` : 'none'}, then the post transaction.`} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Confirm sheet + unsigned export. The wallet only opens after this sheet.
// ---------------------------------------------------------------------------------------------
function ConfirmPlan({ title, plan, pin, summary, canSend, onSend, onCancel }: {
  title: string; plan: PlanV3; pin: PinnedAnvilV3; summary: string; canSend: boolean; onSend: () => void; onCancel: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const json = unsignedExport(plan.transaction.from, plan, `v3 local preview · chain ${pin.chainId} · core ${pin.core}`);
  const copy = async () => { try { await navigator.clipboard.writeText(json); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* */ } };
  return (
    <Modal open onClose={() => { if (!busy) onCancel(); }} title={title} wide>
      <p>{summary}</p>
      <ul class="v3facts">
        <li>Chain <strong>{plan.transaction.chainId}</strong> (local Anvil) · from <span class="mono">{plan.transaction.from}</span></li>
        <li>Action target <span class="mono">{plan.transaction.to}</span> · value 0</li>
        {plan.approval && (
          <li><strong>Exact approval</strong>: <span class="mono">{plan.approval.amount.toString()}</span> token units to <span class="mono">{plan.approval.spender}</span> (no unlimited approval)</li>
        )}
        <li>Read at block <span class="mono">{plan.blockNumber.toString()}</span>; the SDK re-checks state, round, evidence hash, terms hash and deadlines before planning.</li>
      </ul>
      <details class="v3details"><summary>Raw calldata</summary>
        <pre class="v3code mono small">{JSON.stringify(JSON.parse(json), null, 2)}</pre>
      </details>
      <div class="v3row">
        <Btn onClick={async () => { setBusy(true); try { await onSend(); } finally { setBusy(false); } }} disabled={!canSend} busy={busy}>Send with local wallet</Btn>
        <Btn kind="ghost" onClick={copy}>{copied ? 'Copied' : 'Copy unsigned JSON'}</Btn>
        <Btn kind="quiet" disabled={busy} onClick={onCancel}>Cancel</Btn>
      </div>
      {!canSend && <p class="muted small">Connect the local wallet to send, or copy the unsigned JSON and sign it yourself.</p>}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------
// Local bounty detail: roles, actions, deadlines, evidence/feedback history, settlement reason.
// ---------------------------------------------------------------------------------------------
function V3Bounty({ id, pin }: { id: bigint; pin: PinnedAnvilV3 }) {
  const now = useNow();
  const wallet = useLocalWallet();
  const client = useMemo(() => getV3Client(pin), [pin.core, pin.token, pin.runtimeCodeHash]);
  const rep = useAsync(async () => {
    const r: V3Replay = await client.replay(0n);
    return { b: r.bounties.find((x) => x.id === id), asOf: r.asOf, integrity: r.integrity };
  }, [pin.core, pin.token, pin.runtimeCodeHash, id]);
  const b = rep.data?.b;
  const credit = useAsync(async () => (wallet.acct && b ? client.creditOf(id, wallet.acct) : 0n), [pin.core, id, wallet.acct]);
  const [chosen, setChosen] = useState<V3Action>();
  const [feedback, setFeedback] = useState('');
  const [body, setBody] = useState('');
  const review = useReview(pin, wallet.acct), { plan } = review;
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState<string>();

  if (rep.error) return <div class="wrap page"><Notice tone="danger" title="Couldn't read the local chain.">{rep.error}</Notice><p><a href="#/v3">Back to the v3 preview</a></p></div>;
  if (!rep.data) return <div class="wrap page"><p class="muted">Reading local chain…</p></div>;
  if (!b) return <div class="wrap page"><Notice tone="warn">No v3 bounty #{String(id)} on the local chain.</Notice><p><a href="#/v3">Back to the v3 preview</a></p></div>;

  const role = roleOf(b, wallet.acct);
  const actions = v3Actions(b, wallet.acct, now, credit.data ?? 0n);
  const reason = b.outcome ? outcomeReason(b.outcome) : undefined;
  const hist = historyOf(b);

  const dismiss = () => { review.cancel(); setChosen(undefined); };
  const pick = (a: V3Action) => { setChosen(a); setFeedback(''); setBody(''); review.cancel(); setErr(undefined); setDone(undefined); };
  const prepare = async () => {
    setErr(undefined);
    if (!chosen || !wallet.acct) return;
    try {
      const input = actionInput(chosen, b, { feedback, body });
      const needsFb = NEEDS_FEEDBACK.includes(chosen.id) && !feedback.trim();
      if (needsFb) throw new Error('A short reason is required for this action.');
      if ((NEEDS_BODY.includes(chosen.id) || (chosen.id === 'claim' && b.mode === 'VerifiedRule')) && !body.trim()) throw new Error('Enter the exact delivery body.');
      await review.prepare(input);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const send = async () => {
    if (!plan) return;
    try {
      const r = await review.send();
      setDone(`Confirmed on local Anvil: ${r.hash}`);
      setChosen(undefined); rep.reload(); credit.reload();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <div class="wrap page v3page">
      <div class="phead">
        <div>
          <h1 class="ptitle">v3 bounty #{String(b.id)} <span class="chip">{MODE_LABEL[b.mode]}</span> <span class="chip">{b.phase}</span></h1>
          <p class="psub">Local Anvil preview · chain {pin.chainId} · block {String(rep.data.asOf)}. Not a deployment.</p>
        </div>
        <Btn kind="ghost" size="sm" href="#/v3">All local v3 bounties</Btn>
      </div>

      {b.outcome && reason && (
        <Notice tone={reason.tone === 'ok' ? 'ok' : reason.tone === 'danger' ? 'danger' : reason.tone === 'warn' ? 'warn' : 'info'} title={`Settlement: ${reason.title}.`}>
          {reason.text}
        </Notice>
      )}
      {!b.outcome && <Notice tone="info" title="In progress.">No outcome yet. {b.overdue ? 'A deadline has passed; someone must call a close.' : 'A deadline must pass before a close is possible.'}</Notice>}

      <section class="v3sec" aria-labelledby="v3-terms">
        <h2 class="sec-h" id="v3-terms">Terms</h2>
        <ul class="v3facts">
          <li>Reward R <strong>{usdcShort(b.reward)}</strong> · worker stake D <strong>{usdcShort(b.worker ? b.reward : 0n)}</strong> · fee f <strong>{usdcShort(b.fee)}</strong> (only on a successful payment) · finalizer tip T <strong>{usdcShort(b.tip)}</strong></li>
          <li>Poster <span class="mono">{b.poster}</span>{b.worker && <> · worker <span class="mono">{b.worker}</span></>}{b.judge && <> · named judge <span class="mono">{b.judge}</span> ({b.judgeAccepted ? 'accepted the terms' : 'not yet accepted'})</>}</li>
          <li>Round <strong>{b.round}</strong> · revisions used {b.revisions.length} of 3</li>
          <li>termsHash <span class="mono small">{b.termsHash}</span></li>
          {b.mode === 'VerifiedRule' && <li>ruleCommitment <span class="mono small">{b.ruleCommitment}</span> — keccak256 of the exact inline body</li>}
          {b.evidenceHash !== `0x${'0'.repeat(64)}` && <li>current evidenceHash <span class="mono small">{b.evidenceHash}</span></li>}
        </ul>
        {b.specText && <details class="v3details" open><summary>Specification (public, untrusted text)</summary><pre class="v3code small">{b.specText}</pre></details>}
      </section>

      <section class="v3sec" aria-labelledby="v3-deadlines">
        <h2 class="sec-h" id="v3-deadlines">Deadlines</h2>
        <ul class="v3facts">
          {deadlineRows(b, now).map((d) => (
            <li key={d.key}>
              {d.active ? <strong>{d.label}</strong> : d.label}: {new Date(Number(d.at) * 1000).toISOString()} ({d.passed ? 'passed — strict expiry' : 'open — inclusive deadline'})
            </li>
          ))}
        </ul>
        <p class="muted small">Action deadlines are inclusive; expiry is strict. Anyone can call a close after a deadline, but never rely on someone else calling it.</p>
      </section>

      <section class="v3sec" aria-labelledby="v3-role">
        <h2 class="sec-h" id="v3-role">Your role and actions</h2>
        {wallet.acct ? (
          <p><strong>{ROLE_LABEL[role]}</strong> · <span class="mono small">{wallet.acct}</span>{credit.data !== undefined && credit.data > 0n && <> · withdrawable credit <strong>{usdcShort(credit.data)}</strong></>}</p>
        ) : (
          <div class="v3row">
            <Btn onClick={wallet.connect} busy={wallet.busy}>Connect local wallet to act</Btn>
            <span class="muted small">Browsing works without a wallet. Actions are role-aware: connect to see what you can do.</span>
          </div>
        )}
        {wallet.err && <Notice tone="danger">{wallet.err}</Notice>}
        {actions.length === 0 && wallet.acct && <p class="muted">No action is available to you at this state and time.</p>}
        <ul class="v3actions">
          {actions.map((a) => (
            <li key={`${a.id}:${a.beneficiary ?? ''}`}>
              <div>
                <strong>{a.label}</strong>{a.danger && <span class="chip tone-danger">destructive</span>}
                <div class="muted small">{a.why}{a.reason && <> <em>{a.reason}</em></>}</div>
              </div>
              <Btn kind={a.danger ? 'danger' : 'primary'} size="sm" disabled={!a.enabled || !wallet.acct} onClick={() => pick(a)}>Choose</Btn>
            </li>
          ))}
        </ul>
        {done && <Notice tone="ok">{done}</Notice>}
      </section>

      <section class="v3sec" aria-labelledby="v3-history">
        <h2 class="sec-h" id="v3-history">Evidence and feedback history {hist.length > 0 && <span class="count">{hist.length}</span>}</h2>
        {hist.length === 0 && <p class="muted">Nothing recorded yet.</p>}
        <ol class="v3history">
          {hist.map((h, i) => (
            <li key={i} class={`v3h v3h-${h.kind}`}>
              <div class="v3h-head"><strong>{h.title}</strong> <span class="muted small">block {String(h.at)} · <span class="mono">{shortAddr(h.txHash)}</span></span></div>
              {h.detail && <div class="small v3h-detail">{h.detail}</div>}
            </li>
          ))}
        </ol>
      </section>

      {(b.credits.length > 0 || b.withdrawals.length > 0) && (
        <section class="v3sec" aria-labelledby="v3-credits">
          <h2 class="sec-h" id="v3-credits">Credits and withdrawals</h2>
          <ul class="v3facts">
            {Object.entries(b.outstandingByBeneficiary).filter(([, v]) => v > 0n).map(([who, v]) => (
              <li key={who}>Outstanding <strong>{usdcShort(v)}</strong> to <span class="mono">{who}</span></li>
            ))}
            <li>Total credited {usdcShort(b.credited)} · withdrawn {usdcShort(b.withdrawn)} · included in credits: {usdcShort(b.sunk)} to the dead-address sink (no supply burn)</li>
          </ul>
        </section>
      )}

      {chosen && !plan && (
        <Modal open onClose={dismiss} title={chosen.label}>
          <p>{chosen.why}</p>
          {(chosen.id === 'claim' && b.mode === 'VerifiedRule') && (
            <>
              <Notice tone="warn">{VERIFIED_RULE_CLAIM_RISK}</Notice>
              <label class="v3wide">Exact candidate body (1–2048 UTF-8 bytes, no trimming; checked against ruleCommitment before approval)<textarea rows={4} value={body} onInput={(e) => { review.cancel(); setBody((e.target as HTMLTextAreaElement).value); }} /></label>
            </>
          )}
          {NEEDS_BODY.includes(chosen.id) && (
            <label class="v3wide">Delivery body (inline text; its keccak256 is the artifact digest)<textarea rows={4} value={body} onInput={(e) => { review.cancel(); setBody((e.target as HTMLTextAreaElement).value); }} /></label>
          )}
          {NEEDS_FEEDBACK.includes(chosen.id) && (
            <label class="v3wide">Reason (public, stored with the decision)<textarea rows={3} value={feedback} onInput={(e) => { review.cancel(); setFeedback((e.target as HTMLTextAreaElement).value); }} /></label>
          )}
          {err && <Notice tone="danger">{err}</Notice>}
          <div class="v3row">
            <Btn onClick={prepare} disabled={!wallet.acct}>Review exact transaction</Btn>
            <Btn kind="quiet" onClick={dismiss}>Cancel</Btn>
          </div>
        </Modal>
      )}
      {plan && chosen && (
        <ConfirmPlan title={`Confirm: ${chosen.label}`} plan={plan} pin={pin} canSend={!!wallet.acct} onSend={send} onCancel={review.cancel}
          summary={`${chosen.label}. ${chosen.why}`} />
      )}
    </div>
  );
}

// Exported for tests only.
export const _v3 = { V3_LOCAL_STORAGE_KEY, validatePinnedAnvilV3, waitV3Receipt };
export type { V3BountyReplay };
