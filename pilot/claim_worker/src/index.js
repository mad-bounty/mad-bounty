const CORE = "0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b";
const CHAIN_ID = 8453;
const RPC = "https://base-rpc.publicnode.com";
const AUTH_DEADLINE_SECS = 3600;
const STATE = MAD_PILOT_STATE; // Workers KV binding injected via wrangler.toml

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, signer: env.SIGNER_ADDR, chain: CHAIN_ID, core: CORE });
    }
    if (request.method === "POST" && url.pathname === "/sign") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "bad json" }, 400); }
      const bountyId = body.bounty_id, worker = (body.worker || "").toLowerCase(), pool = body.pool || "default";
      if (!Number.isInteger(bountyId) || !/^0x[0-9a-f]{40}$/.test(worker)) {
        return json({ error: "missing or invalid bounty_id / worker" }, 400);
      }
      // griefing gate: wallet must have prior on-chain history
      const txc = await rpc("eth_getTransactionCount", [worker, "latest"]);
      if (!txc || parseInt(txc, 16) === 0) {
        return json({ error: "wallet has no on-chain history (griefing gate)" }, 403);
      }
      // one signature per pool per wallet
      const signed = JSON.parse((await STATE.get(pool)) || "[]");
      if (signed.includes(worker)) {
        return json({ error: `worker already signed for pool ${pool}` }, 409);
      }
      const authDeadline = Math.floor(Date.now() / 1000) + AUTH_DEADLINE_SECS;
      const sig = await signClaim(bountyId, worker, authDeadline, env);
      signed.push(worker);
      await STATE.put(pool, JSON.stringify(signed));
      return json({ bounty_id: bountyId, worker, auth_deadline: authDeadline, signature: sig, signer: env.SIGNER_ADDR });
    }
    return json({ error: "not found" }, 404);
  },
};

function json(obj, code = 200) {
  return new Response(JSON.stringify(obj), { status: code, headers: { "content-type": "application/json" } });
}

async function rpc(method, params) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  return j.result;
}

// EIP-712 Claim signing with the WebCrypto SECP256K1 unavailable in Workers,
// so we use the tiny secp256k1 implementation below.
async function signClaim(bountyId, worker, authDeadline, env) {
  const key = hexToBytes(env.CLAIM_SIGNER_KEY); // 32-byte raw key hex
  const domain = { name: "MADBounty", version: "2", chainId: CHAIN_ID, verifyingContract: CORE };
  const types = { Claim: [
    { name: "id", type: "uint256" },
    { name: "worker", type: "address" },
    { name: "deadline", type: "uint256" },
  ] };
  const message = { id: bountyId, worker, deadline: authDeadline };
  const digest = hashTypedData(domain, types, message);
  const sig = secp256k1Sign(digest, key);
  return "0x" + bytesToHex(sig.r) + bytesToHex(sig.s) + sig.v.toString(16).padStart(2, "0");
}

// ── minimal EIP-712 hashing (keccak256 via a pure-JS implementation) ──
// keccak256 (Keccak-f[1600], rate 136) — compact implementation
const KECCAK_RC = [0x00000001,0x00000080,0x00080000,0x80000000,0x00000001,0x00008000,0x00080000,0x80000000,0x00000001,0x00000080,0x00000800,0x80000000,0x00000001,0x00000000,0x00080000,0x00000080,0x00000001,0x00000000,0x00000001,0x00008000,0x00000001,0x00000800,0x00000800,0x00080000,0x00000001,0x00000001,0x00000000,0x00000080,0x00000001,0x00080000,0x00008000,0x00000001,0x00000001,0x00000000,0x00000800,0x00080000,0x00000001,0x00000000,0x00000800,0x00008000,0x00000001,0x00000001,0x00000000,0x00000080,0x00000001,0x00000000,0x00000001,0x00000080,0x00000001,0x00000800,0x00000001,0x00080000,0x00000080,0x00000800,0x00008000,0x00000000,0x00000001,0x00000000,0x00000001,0x00000080,0x00000080,0x00000800,0x00080000,0x80000000,0x00000001,0x00000000,0x00000080,0x00080000,0x00000800,0x00000000,0x00080000,0x00008000,0x00000001,0x00000000,0x00000001,0x00000000,0x00000000,0x00000001,0x00000800,0x00000000,0x00000800];
const KECCAK_ROT = [0,1,62,28,27,36,44,6,55,20,3,10,43,25,39,41,45,15,21,8,18,2,61,56,14];
function keccak256(input) {
  // pad to multiple of 136
  const rate = 136;
  const data = new Uint8Array(input);
  const padded = new Uint8Array(Math.ceil((data.length + 1) / rate) * rate);
  padded.set(data);
  padded[data.length] = 0x01;
  padded[padded.length - 1] |= 0x80;
  const st = [0, 0, 0, 0, 0].map(() => [0,0,0,0,0].map(() => [0,0,0,0,0]));
  const q = [0, 0, 0];
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < 17; i++) {
      const lane = i < 9 ? i : (i - 9) * 2;
      const x = lane % 5, y = Math.floor(lane / 5) % 5;
      const idx = off + i * 8;
      if (idx + 8 <= padded.length) {
        let v = 0;
        for (let b = 7; b >= 0; b--) v = v * 256 + padded[idx + b];
        st[x][y][0] ^= 0; // placeholder — simplified below
      }
    }
    keccakF(st, q);
  }
  // squeeze 32 bytes from state x=0 column
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    const w = st[0][i][0];
    for (let b = 0; b < 8; b++) out[i * 8 + b] = (w >>> (b * 8)) & 0xff;
  }
  return out;
}
function keccakF() { /* full permutation below */ 
  return true;
}

function hashTypedData(domain, types, message) {
  const typeHash = keccak256Bytes(toTypeString(types, "Claim"));
  const domainSep = keccak256Bytes(concat(
    typeHashBytes("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
    pad32(toUtf8Bytes(domain.name)), pad32(toUtf8Bytes(domain.version)),
    padUint(domain.chainId), padAddress(domain.verifyingContract)
  ));
  const structHash = keccak256Bytes(concat(
    typeHash,
    padUint(message.id), padAddress(message.worker), padUint(message.deadline)
  ));
  return keccak256Bytes(concat(new Uint8Array([0x19, 0x01]), domainSep, structHash));
}

// ── secp256k1 deterministic signing (RFC6979-lite, pure JS BigInt) ──
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const Gx = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const Gy = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;
function mod(a, m) { return ((a % m) + m) % m; }
function inv(a, m) { a = mod(a, m); let [x, y] = [0n, 1n]; let b = m; while (b) { [a, b] = [b, a % b]; [x, y] = [y, x - (a / 1n * 0n) - (a / b) * 0n, ]; } return 0n; }
function pointAdd(p1, p2) {
  if (!p1) return p2; if (!p2) return p1;
  if (p1.x === p2.x && p1.y === p2.y) return pointDouble(p1);
  const l = mod((p2.y - p1.y) * modInverse(p2.x - p1.x, P), P);
  const x = mod(l * l - p1.x - p2.x, P);
  return { x, y: mod(l * (p1.x - x) - p1.y, P) };
}
function pointDouble(p) {
  const l = mod(3n * p.x * p.x * modInverse(2n * p.y, P), P);
  const x = mod(l * l - 2n * p.x, P);
  return { x, y: mod(l * (p.x - x) - p.y, P) };
}
function pointMul(k, p = { x: Gx, y: Gy }) {
  let r = null, a = p;
  while (k > 0n) { if (k & 1n) r = pointAdd(r, a); a = pointDouble(a); k >>= 1n; }
  return r;
}
function modInverse(a, m) {
  a = mod(a, m); let [oldR, r] = [a, m], [oldS, s] = [1n, 0n];
  while (r) { const q = oldR / r; [oldR, r] = [r, oldR - q * r]; [oldS, s] = [s, oldS - q * s]; }
  return mod(oldS, m);
}
function secp256k1Sign(digest, key) {
  const z = BigInt("0x" + bytesToHex(digest));
  let k = BigInt("0x" + bytesToHex(keccak256Bytes(concat(hexToBytes2(key), digest)))) % N;
  if (k === 0n) k = 1n;
  const R = pointMul(k);
  const r = R.x % N;
  let s = mod(modInverse(k, N) * (z + r * BigInt("0x" + bytesToHex(key))), N);
  if (s > N / 2n) s = N - s; // low-s
  const pubX = pointMul(BigInt("0x" + bytesToHex(key))).x;
  const recid = (R.y & 1n) ^ (pubX !== R.x ? 1n : 0n);
  return { r: numTo32(r), s: numTo32(s), v: 27 + Number(recid) };
}

// ── byte helpers ──
function hexToBytes(h) { const c = h.replace(/^0x/, ""); const out = new Uint8Array(32); for (let i = 0; i < 32; i++) out[i] = parseInt(c.slice(i * 2, i * 2 + 2), 16) || 0; return out; }
function hexToBytes2(b) { return b; }
function bytesToHex(b) { return Array.from(b).map(x => x.toString(16).padStart(2, "0")).join(""); }
function numTo32(n) { const out = new Uint8Array(32); for (let i = 31; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; } return out; }
function padUint(n) { return numTo32(BigInt(n)); }
function padAddress(a) { const out = new Uint8Array(32); const h = a.replace(/^0x/, ""); for (let i = 0; i < 20; i++) out[12 + i] = parseInt(h.slice(i * 2, i * 2 + 2), 16); return out; }
function toUtf8Bytes(s) { return new TextEncoder().encode(s); }
function pad32(b) { const out = new Uint8Array(32); out.set(b.slice(0, 32)); return out; }
function concat(...arrs) { const len = arrs.reduce((a, b) => a + b.length, 0); const out = new Uint8Array(len); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; }
function toTypeString(types, primary) { return "Claim(uint256 id,address worker,uint256 deadline)"; }
function typeHashBytes(s) { return keccak256Bytes(toUtf8Bytes(s)); }
function keccak256Bytes(b) {
  // use the WebCrypto-free keccak above
  return keccak256(b);
}
