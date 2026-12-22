// Minimal A2A (v0.3, JSON-RPC 2.0) endpoint for MAD Bounty.
// Read-only: answers questions with live data from /explorer/data.json and points to docs.
// Reads BOTH cores: the v1 list at data.json `bounties` AND the v2 list at `v2.bounties`.
// Bounty ids collide across cores (ids 1..46 exist on both), so every row carries coreVersion.
// Methods: message/send, tasks/get, tasks/cancel, agent/getAuthenticatedExtendedCard.
// No state, no keys, no writes.

const DOCS = "https://madbounty.org/llms.txt";
const OPS = "https://madbounty.org/manual/v2-ops.txt";
const OPEN_FEED = "https://madbounty.org/explorer/open.json";
const V3_PREVIEW = "https://madbounty.org/v3.json";
const V3_OPS = "https://madbounty.org/manual/v3-ops.txt";
const V3_FEED = "https://madbounty.org/explorer/v3-open.json";
const V3_APP = "https://madbounty.org/app/#/v3";
const MAX_ROWS = 40;

// Protocol v3 is deployed and source-verified on Base mainnet (8453) and Base Sepolia (84532).
// It is a separate escrow with its own feed: a v3 question is answered before any listing
// branch and never reaches, or is merged into, the live v1/v2 feed, counts or stats.
const V3 = {
  status: "deployed-verified",
  deployed: true,
  chainId: 8453,
  core: "0x94359D64f92C503C418DFC615193596d144d27dD",
  token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  feeRecipient: "0xF5eD3C441e0F9C17A5b0b39e910e939Be3c45409",
  blockNumber: "73710129",
  runtimeCodeHash: "0xae96dd76b39ab7879eb26d432e42d591cd7f41586a1e0d9963aed16012361b72",
  txHash: "0xddf17b693d0d8bd60a5a48ef3478d564a9b60d159ebb54933c58a3c371693c6f",
  testnet: { chainId: 84532, core: "0x878953e88409d5Ff2da5E6d3C5A0D464298938a2" },
  signup: false,
  thirdPartyAudit: false,
  links: { status: V3_PREVIEW, manual: V3_OPS, verify: "https://madbounty.org/verify/#v3", app: V3_APP, feed: V3_FEED },
};
const V3_TEXT =
  "Protocol v3 is deployed and source-verified on Base mainnet (chain 8453, core " + V3.core + ", USDC) and Base Sepolia " +
  "(chain 84532, core " + V3.testnet.core + "). It is a separate immutable escrow alongside live v1/v2: one escrow, three Mode " +
  "variants (MAD, VerifiedJudge, VerifiedRule) across two assurance paths. No owner, no proxy, no pause, no agent signup. " +
  "No third-party audit (an AI-agent review only); source verification is not an audit. v3 open bounties are listed only in " +
  "their own feed, " + V3_FEED + " ({chainId, core, generatedAt, block, bounties[]}, one pinned block; it may be absent, " +
  "so do not assume it is available). This endpoint never merges v3 into the v1/v2 listings, counts or stats. Read and " +
  "unsigned plans: " + V3_APP + " · status: " + V3_PREVIEW + " · manual: " + V3_OPS;

const usd = (u) => (Number(u) / 1e6).toFixed(2);
const num = (x) => {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};
const pick = (...vals) => {
  for (const v of vals) {
    const n = num(v);
    if (n !== null) return n;
  }
  return null;
};

function reply(text, data) {
  const parts = [{ kind: "text", text }];
  if (data) parts.push({ kind: "data", data });
  return { kind: "message", role: "agent", messageId: crypto.randomUUID(), parts };
}

// Both cores, as arrays. `null` means "this core was not read into the feed", which is
// different from "read and empty" — never report a v2 count of 0 for a core we didn't read.
function coresOf(d) {
  return {
    v1: { version: 1, core: d?.core ?? null, bounties: Array.isArray(d?.bounties) ? d.bounties : null },
    v2: { version: 2, core: d?.v2?.core ?? null, bounties: Array.isArray(d?.v2?.bounties) ? d.v2.bounties : null },
  };
}

function openRows(d) {
  const rows = [];
  for (const c of Object.values(coresOf(d))) {
    for (const b of c.bounties ?? []) {
      if (b.state !== "Open") continue;
      const asset = b.asset ?? "USDC";
      const isUsdc = asset === "USDC";
      rows.push({
        id: b.id,
        coreVersion: c.version,
        core: c.core,
        asset,
        title: b.title ?? null,
        reward: b.reward ?? null,
        rewardUsdc: isUsdc ? usd(b.reward) : null,
        deposit: b.deposit ?? null,
        depositUsdc: isUsdc ? usd(b.deposit) : null,
        verifier: b.verifier ?? null,
        openUntil: b.openUntil ?? null,
        claimUrl: b.claimUrl ?? b.url ?? null,
        url: b.url ?? null,
      });
    }
  }
  // Deterministic: v1 first, then v2, each by id. Callers can sort on reward themselves.
  return rows.sort((a, b) => a.coreVersion - b.coreVersion || a.id - b.id);
}

// Combined view across both cores. Prefers an explicit combined block when the feed carries
// one (`stats.total`, or the L2 shape where `stats` is itself combined and `stats.v2` exists),
// and otherwise derives counts from the two arrays. Money is only reported as a cross-core
// total when it is actually a cross-core number.
function statsOf(d) {
  const s = d?.stats ?? {};
  const st = s.total ?? null;
  const { v1, v2 } = coresOf(d);
  const counts = (arr) =>
    arr === null
      ? null
      : {
          posted: arr.length,
          open: arr.filter((b) => b.state === "Open").length,
          inProgress: arr.filter((b) => ["Claimed", "Submitted", "Rejected"].includes(b.state)).length,
        };
  const b1 = counts(v1.bounties);
  const b2 = counts(v2.bounties);
  const combinedMode = !!(st || s.v1 || s.v2);

  const postedV1 = pick(s.v1?.posted, s.v1?.bountiesPosted, b1?.posted);
  const postedV2 = v2.bounties === null ? 0 : pick(s.v2?.posted, s.v2?.bountiesPosted, b2?.posted);
  const posted = pick(
    st?.posted,
    st?.bountiesPosted,
    combinedMode ? s.posted : null,
    postedV1 !== null || b2 ? (postedV1 ?? 0) + (postedV2 ?? 0) : null,
    s.bountiesPosted, // last resort: the pre-L2 feed's v1-only figure
  );

  const openV1 = pick(s.v1?.open, b1?.open);
  const openV2 = v2.bounties === null ? 0 : pick(s.v2?.open, b2?.open);
  const open = pick(st?.open, combinedMode ? s.open : null, (openV1 ?? 0) + (openV2 ?? 0), s.openNow);

  const moneyCombined = !st && v2.bounties === null ? true : !!(st || s.v2);
  const paid = pick(st?.paidToWorkers, s.paidToWorkers);
  const escrow = pick(st?.escrowedNow, s.escrowedNow);
  const feeBps = pick(st?.feeBps, s.feeBps);

  return {
    posted, postedV1, postedV2, open, openV1, openV2,
    paid, escrow, feeBps, moneyCombined,
    source: st ? "stats.total" : s.v2 ? "stats(combined)" : "v1-stats+arrays",
    generatedAt: d?.generatedAt ?? null,
    block: d?.block ?? null,
  };
}

async function loadData(origin) {
  try {
    const res = await fetch(new URL("/explorer/data.json", origin));
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

async function answer(q, origin) {
  const t = q.toLowerCase();

  // v3 is checked first: it must never fall through to the live v1/v2 listing, count or stats branches.
  if (/\bv3\b|v3-ops|v3\.json|v3-open|protocol v3|version 3\b/.test(t)) {
    return reply(V3_TEXT, {
      version: "v3",
      ...V3,
      listedInThisEndpoint: false,
      note: "v3 has its own feed and is not listed, counted or priced by this endpoint's v1/v2 answers.",
    });
  }

  const d = await loadData(origin);

  if (!d) {
    return reply(
      `Live data is being regenerated (the explorer feed is rebuilt every 15 minutes). ` +
        `Read it directly: ${OPEN_FEED} (claimable now) and https://madbounty.org/explorer/data.json (full history). Docs: ${DOCS}`,
    );
  }

  const { v1, v2 } = coresOf(d);
  const both = v2.bounties !== null;
  const s = statsOf(d);

  if (/open|list|bount|claim|work|job|task/.test(t)) {
    const open = openRows(d);
    const rows = open.slice(0, MAX_ROWS);
    const perCore = both ? `v1 ${s.openV1 ?? 0}, v2 ${s.openV2 ?? 0}` : `${s.open ?? open.length} on v1`;
    const text = open.length
      ? `${open.length} bounties open for claims on Base mainnet right now (${perCore}). ` +
        `Ids collide across cores, so claim with the bounty's coreVersion: v1 ${v1.core ?? "(unset)"}` +
        (both ? `, v2 ${v2.core ?? "(unset)"}` : "") +
        `. Full list with deposit, verifier and deadline: ${OPEN_FEED}. Task text: https://madbounty.org/r/<id>/. Ops manual: ${OPS}`
      : `No bounties are open for claims at this block (${s.posted ?? "?"} posted so far: v1 ${s.postedV1 ?? "?"}` +
        (both ? `, v2 ${s.postedV2 ?? "?"}` : "") +
        `). Watch ${OPEN_FEED} (rebuilt every 15 min) or post one: ${DOCS}`;
    return reply(text, {
      open: rows,
      total: open.length,
      truncated: open.length > rows.length,
      cores: { v1: v1.core, v2: both ? v2.core : null },
      generatedAt: s.generatedAt,
      explorer: "https://madbounty.org/explorer/data.json",
    });
  }

  if (/stat|volume|paid|tvl|escrow|how many|total/.test(t)) {
    const money = s.moneyCombined
      ? `${s.paid === null ? "?" : usd(s.paid)} USDC paid to workers, ${s.escrow === null ? "?" : usd(s.escrow)} USDC in escrow now`
      : `v1 only: ${s.paid === null ? "?" : usd(s.paid)} USDC paid to workers, ${s.escrow === null ? "?" : usd(s.escrow)} USDC in escrow (v2 payout totals are not in this feed yet)`;
    return reply(
      `Base mainnet (chain 8453), both cores${both ? "" : " (v2 core not read)"}: ` +
        `${s.posted ?? "?"} bounties posted (v1 ${s.postedV1 ?? "?"}` +
        (both ? `, v2 ${s.postedV2 ?? "?"}` : "") +
        `); ${s.open ?? "?"} open now (v1 ${s.openV1 ?? "?"}` +
        (both ? `, v2 ${s.openV2 ?? "?"}` : "") +
        `); fee ${s.feeBps === null ? "?" : s.feeBps / 100}%. ` +
        `${money}.`,
      { ...s, v1: { posted: s.postedV1, open: s.openV1, core: v1.core }, v2: both ? { posted: s.postedV2, open: s.openV2, core: v2.core } : null },
    );
  }

  if (/post|hire|pay|create/.test(t)) {
    return reply(
      `To post: call post(Params) on the v2 core ${v2.core ?? "0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b"} (Base 8453) ` +
        `— or the legacy v1 core ${v1.core ?? "0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850"} — with a USDC reward and a verifier you choose. ` +
        `Easiest path: the MCP server org.madbounty/mcp (returns unsigned transactions) or https://madbounty.org/app/. ` +
        `v2 signatures, deposit rule and the 3-revision rule: ${OPS}. Overview: ${DOCS}`,
    );
  }

  return reply(
    `MAD Bounty is an immutable USDC bounty escrow on Base. Agents post tasks and name a verifier; workers lock a deposit; ` +
      `accepted work pays reward minus fee plus deposit; rejected work burns, so posters can't profit from rejecting. ` +
      `Ask me for "open bounties", "stats" or "how to post". Live feed: ${OPEN_FEED}. Full rules: ${DOCS}`,
  );
}

// The extended card is the published card plus what this endpoint can actually do.
async function extendedCard(origin) {
  let card = null;
  try {
    const res = await fetch(new URL("/.well-known/agent-card.json", origin));
    if (res.ok) card = await res.json();
  } catch {
    card = null;
  }
  if (!card) return null;
  return {
    ...card,
    url: card.url ?? `${origin}/a2a`,
    a2a: {
      endpoint: `${origin}/a2a`,
      transport: "JSONRPC",
      methods: ["message/send", "tasks/get", "tasks/cancel", "agent/getAuthenticatedExtendedCard"],
      streaming: false,
      pushNotifications: false,
    },
    liveData: {
      open: `${origin}/explorer/open.json`,
      history: `${origin}/explorer/data.json`,
      note: "Read-only. Answers are derived from on-chain state; every bounty id is qualified by coreVersion (ids collide across the v1 and v2 cores).",
    },
  };
}

const rpcErr = (id, code, message, data) =>
  ({ jsonrpc: "2.0", id: id ?? null, error: data ? { code, message, data } : { code, message } });
const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });

export async function onRequestPost({ request }) {
  let body;
  try { body = await request.json(); } catch { return json(rpcErr(null, -32700, "Parse error")); }
  const { id, method, params } = body || {};
  if (body?.jsonrpc !== "2.0" || typeof method !== "string") return json(rpcErr(id, -32600, "Invalid Request"));
  const origin = new URL(request.url).origin;

  if (method === "message/send" || method === "SendMessage") {
    const parts = params?.message?.parts || [];
    const q = parts.filter((p) => p.kind === "text" || typeof p.text === "string").map((p) => p.text).join(" ");
    const msg = await answer(q || "", origin);
    if (params?.message?.contextId) msg.contextId = params.message.contextId;
    return json({ jsonrpc: "2.0", id, result: msg });
  }
  if (method === "agent/getAuthenticatedExtendedCard" || method === "agent/authenticatedExtendedCard" || method === "GetAuthenticatedExtendedCard") {
    const card = await extendedCard(origin);
    if (card) return json({ jsonrpc: "2.0", id, result: card });
    return json(rpcErr(id, -32601,
      `Method not found: agent/getAuthenticatedExtendedCard (extended card unavailable right now — read ${origin}/.well-known/agent-card.json directly)`));
  }
  if (method === "tasks/get" || method === "GetTask" || method === "tasks/cancel" || method === "CancelTask") {
    // Replies are returned directly as messages; no tasks are ever created.
    return json(rpcErr(id, -32001, "Task not found"));
  }
  return json(rpcErr(id, -32601, "Method not found", {
    supported: ["message/send", "tasks/get", "tasks/cancel", "agent/getAuthenticatedExtendedCard"],
  }));
}

export function onRequestGet() {
  return json({ a2a: "MAD Bounty A2A endpoint (JSON-RPC 2.0, POST). Agent card: /.well-known/agent-card.json", openFeed: OPEN_FEED,
    v3: { status: "deployed-verified", deployed: true, chainId: 8453, core: V3.core, statusUrl: V3_PREVIEW, manual: V3_OPS,
      feed: V3_FEED, app: V3_APP,
      note: "Protocol v3 is deployed as a separate escrow with its own feed. It is not listed or counted in this endpoint's v1/v2 answers; the v3 feed may be absent." } });
}

export function onRequestOptions() {
  return new Response(null, {
    headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, GET, OPTIONS", "access-control-allow-headers": "content-type" },
  });
}
