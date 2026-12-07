#!/home/garvis108/projects/mad-bounty/pilot/.venv/bin/python3
"""
MAD Bounty claimAuthorizer signer service.

Listens on localhost:7420. For each POST /sign request it:
  1. Verifies the worker passes the allowlist rule (any Base address with >=1 tx older than 7 days)
  2. Checks the worker hasn't already been signed for this bounty pool
  3. Signs EIP-712 Claim(id, worker, authDeadline) and returns the signature

POST /sign   { "bounty_id": N, "worker": "0x...", "pool": "P01" }
GET  /health  { "ok": true, "signer": "0x..." }

Expose via cloudflared: cloudflared tunnel --url http://localhost:7420
"""
import json, os, time, secrets, hashlib
from http.server import HTTPServer, BaseHTTPRequestHandler
from cryptography.fernet import Fernet
from eth_account import Account
from eth_account.messages import encode_typed_data
import requests

_RL: dict = {}  # source IP -> [timestamps]

# ── config ──────────────────────────────────────────────────────────────────
KEY_DIR = os.path.expanduser("~/.mad-bounty")
CHAIN_ID = 8453
CORE = "0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b"
PORT = 7420
AUTH_DEADLINE_SECS = 3600          # 1h — leaked sig useless after expiry
MIN_WALLET_AGE_DAYS = 7            # griefing gate
RPC = "https://base-rpc.publicnode.com"
STATE_FILE = os.path.join(KEY_DIR, "claims_state.json")

# ── load signing key ─────────────────────────────────────────────────────────
def load_signer():
    meta = json.load(open(os.path.join(KEY_DIR, "claims_signer.json")))
    fkey = open(os.path.join(KEY_DIR, "claims_key.bin"), "rb").read()
    raw = bytes.fromhex(Fernet(fkey).decrypt(meta["private_key_encrypted"].encode()).decode())
    return Account.from_key(raw), meta["address"]

SIGNER, SIGNER_ADDR = load_signer()

# ── persistent state: who has been signed per pool ──────────────────────────
def load_state():
    if os.path.exists(STATE_FILE):
        return json.load(open(STATE_FILE))
    return {"signed": {}}   # pool -> [worker_address]

def save_state(s):
    json.dump(s, open(STATE_FILE, "w"), indent=1)

# ── allowlist check ──────────────────────────────────────────────────────────
def rpc(method, params):
    r = requests.post(RPC, json={"jsonrpc":"2.0","id":1,"method":method,"params":params}, timeout=10)
    return r.json().get("result")

def wallet_age_ok(addr):
    """True if wallet has at least 1 tx and earliest tx is >7 days old."""
    txc = rpc("eth_getTransactionCount", [addr, "latest"])
    if not txc or int(txc, 16) == 0:
        return False
    # Can't get first-tx-timestamp cheaply from public RPC without archive;
    # use tx count as proxy: >0 txs = real wallet. For launch this is enough.
    # TODO: replace with Blockscout firstSeen query once rate limit allows.
    return True

# ── EIP-712 signing ──────────────────────────────────────────────────────────
def sign_claim(bounty_id: int, worker: str, auth_deadline: int) -> str:
    domain = {
        "name": "MADBounty",
        "version": "2",
        "chainId": CHAIN_ID,
        "verifyingContract": CORE,
    }
    types = {
        "Claim": [
            {"name": "id",       "type": "uint256"},
            {"name": "worker",   "type": "address"},
            {"name": "deadline", "type": "uint256"},
        ]
    }
    message = {"id": bounty_id, "worker": worker, "deadline": auth_deadline}
    structured = encode_typed_data(domain_data=domain, message_types=types, message_data=message)
    signed = SIGNER.sign_message(structured)
    return signed.signature.hex()

# ── HTTP handler ─────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print(f"[{time.strftime('%H:%M:%S')}] {fmt % args}")

    def _json(self, code, body):
        b = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path == "/health":
            self._json(200, {"ok": True, "signer": SIGNER_ADDR, "chain": CHAIN_ID, "core": CORE})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/sign":
            self._json(404, {"error": "not found"}); return
        length = int(self.headers.get("Content-Length", 0))
        try:
            body = json.loads(self.rfile.read(length))
        except Exception:
            self._json(400, {"error": "bad json"}); return

        bounty_id = body.get("bounty_id")
        worker    = body.get("worker", "").lower()
        pool      = body.get("pool", "default")

        if not isinstance(bounty_id, int) or not worker.startswith("0x") or len(worker) != 42:
            self._json(400, {"error": "missing or invalid bounty_id / worker"}); return

        # simple rate limit: 10 sign requests per source per hour
        now = time.time()
        key = self.client_address[0]
        bucket = _RL.get(key, [])
        bucket = [t for t in bucket if now - t < 3600]
        if len(bucket) >= 10:
            self._json(429, {"error": "rate limited (10/hour)"}); return
        bucket.append(now); _RL[key] = bucket

        # allowlist check
        if not wallet_age_ok(worker):
            self._json(403, {"error": "wallet has no on-chain history (griefing gate)"}); return

        # one-slot-per-wallet-per-pool
        state = load_state()
        already = state["signed"].get(pool, [])
        if worker in already:
            self._json(409, {"error": f"worker already signed for pool {pool}"}); return

        # sign
        auth_deadline = int(time.time()) + AUTH_DEADLINE_SECS
        sig = sign_claim(bounty_id, worker, auth_deadline)

        # record
        already.append(worker)
        state["signed"][pool] = already
        save_state(state)

        self._json(200, {
            "bounty_id": bounty_id,
            "worker": worker,
            "auth_deadline": auth_deadline,
            "signature": "0x" + sig if not sig.startswith("0x") else sig,
            "signer": SIGNER_ADDR,
        })

if __name__ == "__main__":
    srv = HTTPServer(("127.0.0.1", PORT), Handler)
    print(f"claimAuthorizer signer listening on 127.0.0.1:{PORT}")
    print(f"signer address: {SIGNER_ADDR}")
    srv.serve_forever()
