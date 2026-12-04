#!/usr/bin/env python3
"""Live function sweep of MAD Bounty v2 (core + FeeRouter + Panel/HashReveal/OnchainCheck + MADReceiptsV2).

Phase 6 of docs/V2-BUILD-PROMPT.md. Modeled on deployments/e2e_full.py (v1). Every result line is a real
transaction or eth_call outcome; nothing is simulated in Python.

Networks (MADB_NET):
  sepolia (default)  Base Sepolia, addresses from deployments/base-sepolia-v2.json (written by `from-broadcast`
                     after the real DeployV2 broadcast). Keys: ~/.secrets/madb-testnet-deployer{3,2,}.key
                     (agent / worker / verifier, same roles as e2e_full.py). Keys are read at run time, never printed.
  local              anvil on MADB_RPC (default http://127.0.0.1:18545, chain id 84532) with the public anvil test
                     mnemonic; USDC is the MockUSDC test artifact etched at the pinned address. Time is warped.

Commands:
  preflight       balances + deployment sanity, no transactions
  from-broadcast  build the deployment json from broadcast/DeployV2.s.sol/84532/run-latest.json (reads chain)
  now             every path that completes immediately + revert guards (eth_call); schedules timed actions
  later           runs due timed actions (abandon 1h, expiry, timeout 24h, cooling 24h, expire-burn)
  local-all       (MADB_NET=local only) now, then warp + later until nothing is pending

Paths covered: accept (EOA + settleWithSig relay), reject+finalize (burn), reverse (EOA + reverseWithSig),
timeout (after extendReview), abandon (first claim -> cancel ok; revision walk-away -> cancel blocked -> expire
burns R), revision x3 (EOA, WithSig relay, and Panel m-of-n) + 4th refused, cancel, expire (refund), postFor
(funder EIP-712 FundPost), postBatch (+ childrenOf/getParent), referral (router booking + claimReferral),
MAD-asset bounty on the testnet tMAD token (5% fee burned from supply), Panel/HashReveal/OnchainCheck adapters,
MADReceiptsV2.recordMany, fee-admin and set-once guards.
"""
import fcntl, json, os, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
NET = os.environ.get("MADB_NET", "sepolia")
LOCAL = NET == "local"
if NET not in ("sepolia", "local"):
    raise SystemExit("MADB_NET must be sepolia or local (v2 mainnet e2e is out of scope until audits + approval)")
R = os.environ.get("MADB_RPC") or ("http://127.0.0.1:18545" if LOCAL else "https://sepolia.base.org")
CHAIN_ID = 84532
SCRATCH = os.environ.get("MADB_SCRATCH", os.path.expanduser("~/.hermes/cache/scratch/e2e_v2_local"))
DEPLOY_JSON = os.environ.get("MADB_V2_JSON") or (os.path.join(SCRATCH, "local-v2.json") if LOCAL
                                                 else os.path.join(HERE, "base-sepolia-v2.json"))
_sfx = "-local" if LOCAL else ""
STATE = os.environ.get("MADB_E2E_STATE", os.path.join(SCRATCH if LOCAL else HERE, f"e2e-v2{_sfx}-state.json"))
LOG = os.path.join(SCRATCH if LOCAL else HERE, f"e2e-v2{_sfx}.log")
LOCK = os.path.join(SCRATCH if LOCAL else HERE, f".e2e-v2{_sfx}.lock")
BROADCAST = os.environ.get("MADB_BROADCAST") or os.path.join(REPO, "broadcast", "DeployV2.s.sol", str(CHAIN_ID), "run-latest.json")
SEC = os.path.expanduser("~/.secrets/")
ANVIL_MNEMONIC = "test test test test test test test test test test test junk"  # public anvil test mnemonic

DEAD, ZERO = "0x000000000000000000000000000000000000dEaD", "0x" + "0" * 40
ONE = 1_000_000                 # 1 USDC
MAD1 = 10 ** 18                 # 1 tMAD
USDC_A, MAD_A = 0, 1
PT = "(address,address,uint96,uint96,uint32,uint32,uint64,bytes32,bytes,bytes,uint8,address,address,uint256)"
ST = {0: "None", 1: "Open", 2: "Claimed", 3: "Submitted", 4: "Rejected", 5: "Paid", 6: "Burned", 7: "Cancelled"}
RB = {0: "None", 1: "Verdict", 2: "Timeout", 3: "Reverse"}
BF = ["agent", "reward", "verifier", "deposit", "claimAuthorizer", "openUntil", "workWindow", "worker",
      "reviewWindow", "deadline", "vault", "submittedAt", "round", "state", "asset", "extended", "funder",
      "hardDeadline", "everSubmitted", "resolvedBy", "reversed", "referrer", "feePaid", "evidenceHash", "parentId",
      "feeBps", "reopenExtended"]
PF = ["funder", "asset", "count", "paidCount", "totalReward", "paidReward", "specHash", "referrer", "firstId"]
RESULTS = {"pass": 0, "fail": 0}
TRANSIENT = ("HTTP error 403", "HTTP error 429", "rate limit", "request limit", "timed out", "408", "502", "503",
             "Archive requests", "connection reset")

# ------------------------------------------------------------------------------------------- cast plumbing
def cast(*a, check=True):
    for attempt in range(5):  # retry pre-broadcast transient RPC errors only
        r = subprocess.run(["cast", *a], capture_output=True, text=True)
        err = r.stderr + r.stdout
        if r.returncode == 0 or not any(t in err for t in TRANSIENT) or "nonce too low" in err: break
        time.sleep(2 + 3 * attempt)
    if check and r.returncode: raise RuntimeError(r.stderr.strip()[:500])
    return r
def out(*a): return cast(*a).stdout.strip()
def first(s): return s.split("\n")[0].split(" ")[0]
def addr(k): return out("wallet", "address", "--private-key", k)
def newkey(): return json.loads(out("wallet", "new", "--json"))[0]["private_key"]
def call(to, sig, *args): return out("call", to, sig, *args, "--rpc-url", R)
def u(to, sig, *args): return int(first(call(to, sig, *args)))
def kk(*parts): return out("keccak", *parts)
def enc(sig, *args): return out("abi-encode", sig, *args)
def sel(err): return out("sig", err)[:10].lower()
def chain_now(): return int(json.loads(out("block", "latest", "--json", "--rpc-url", R))["timestamp"], 16)

def words(hexdata):
    h = hexdata[2:] if hexdata.startswith("0x") else hexdata
    return [h[i:i + 64] for i in range(0, len(h), 64)]
def as_addr(w): return "0x" + w[24:]
def decode(hexdata, names, addr_fields):
    ws = words(hexdata)
    return {n: (as_addr(ws[i]).lower() if n in addr_fields else ("0x" + ws[i] if n in ("evidenceHash", "specHash") else int(ws[i], 16)))
            for i, n in enumerate(names)}

def log(msg):
    line = time.strftime("%Y-%m-%dT%H:%M:%SZ ", time.gmtime()) + msg
    print(line, flush=True)
    with open(LOG, "a") as f: f.write(line + "\n")
def check(name, ok, detail=""):
    RESULTS["pass" if ok else "fail"] += 1
    log(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))
    return ok

def send(k, to, sig=None, *args, value=None):
    head = [to, sig, *args] if sig else [to]
    extra = ["--value", value] if value else []
    o = json.loads(out("send", *head, *extra, "--private-key", k, "--rpc-url", R, "--json"))
    if int(o["status"], 16) != 1: raise RuntimeError(f"tx failed {o['transactionHash']}")
    return o
def tx(name, k, to, sig=None, *args, value=None):
    try:
        o = send(k, to, sig, *args, value=value); check(name, True, o["transactionHash"]); return o
    except Exception as e:
        check(name, False, str(e)[:240]); return None
def reverts(name, frm, to, sig, args, err):
    r = cast("call", "--from", frm, to, sig, *args, "--rpc-url", R, check=False)
    blob = (r.stderr + r.stdout).lower()
    ok = r.returncode != 0 and (sel(err) in blob or err.split("(")[0].lower() in blob)
    return check(f"{name} reverts {err.split('(')[0]}", ok, "" if ok else (r.stderr or r.stdout).strip()[:200])

# ------------------------------------------------------------------------------------------- deployment
def load_deploy():
    if not os.path.exists(DEPLOY_JSON):
        raise SystemExit(f"{DEPLOY_JSON} missing: broadcast script/DeployV2.s.sol first, then run `from-broadcast`")
    return json.load(open(DEPLOY_JSON))

def from_broadcast():
    """Build the deployment json from the forge broadcast artifact + on-chain reads (no transactions)."""
    if not os.path.exists(BROADCAST): raise SystemExit(f"{BROADCAST} missing (run the DeployV2 broadcast first)")
    bc = json.load(open(BROADCAST))
    names = {"MADTestToken": "MADTestToken", "SepoliaGenesisStub": "GenesisSink", "FeeRouter": "FeeRouter",
             "MADBountyCoreV2": "MADBountyCoreV2", "PanelVerifierV2": "PanelVerifierV2",
             "OnchainCheckVerifierV2": "OnchainCheckVerifierV2", "HashRevealVerifierV2": "HashRevealVerifierV2",
             "MADReceiptsV2": "MADReceiptsV2"}
    c, txs, blocks = {}, [], []
    for t, rc in zip(bc["transactions"], bc["receipts"]):
        txs.append(t["hash"]); blocks.append(int(rc["blockNumber"], 16))
        # forge suffixes the artifact with the compiler profile (e.g. "FeeRouter.corev2", foundry.toml)
        n = (t.get("contractName") or "").split(".")[0]
        if t["transactionType"] in ("CREATE", "CREATE2") and n in names:
            c[names[n]] = out("to-check-sum-address", t["contractAddress"])
    if int(out("chain-id", "--rpc-url", R)) != CHAIN_ID: raise SystemExit("RPC chain id is not 84532")
    core = c["MADBountyCoreV2"]
    # CREATE2 contracts are skipped on a re-run (already deployed): recover them from on-chain wiring
    c.setdefault("GenesisSink", out("to-check-sum-address", first(call(c["FeeRouter"], "sink()(address)"))))
    c.setdefault("MADTestToken", out("to-check-sum-address", first(call(core, "mad()(address)"))))
    c["BountyVaultV2Impl"] = out("to-check-sum-address", first(call(core, "vaultImpl()(address)")))
    commit = subprocess.run(["git", "-C", REPO, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    d = {"network": "local-anvil" if LOCAL else "base-sepolia", "chainId": CHAIN_ID, "version": "2.0.0",
         "commit": commit, "deployedAt": time.strftime("%Y-%m-%d", time.gmtime()), "deployBlock": min(blocks),
         "usdc": out("to-check-sum-address", first(call(core, "usdc()(address)"))),
         "feeAdmin": first(call(core, "feeAdmin()(address)")),
         "ops": first(call(c["FeeRouter"], "ops()(address)")),
         "deployer": first(call(core, "deployer()(address)")),
         "manualURI": call(core, "manualURI()(string)").strip('"'),
         "manualHash": first(call(core, "manualHash()(bytes32)")), "manualHashFn": "sha256",
         "contracts": c, "deployTxs": txs,
         "notes": "tMAD (MADTestToken) and GenesisSink are TESTNET stand-ins; the sink is CREATE2-predicted and "
                  "passed to FeeRouter as its immutable sink. No real token exists."}
    os.makedirs(os.path.dirname(DEPLOY_JSON), exist_ok=True)
    json.dump(d, open(DEPLOY_JSON, "w"), indent=2); open(DEPLOY_JSON, "a").write("\n")
    print(f"wrote {DEPLOY_JSON}")

D = None
CORE = USDC = ROUTER = TMAD = SINK = PANEL = OC = HR = RCPT = FEEADMIN = None
AG = WK = VK = FK = None
A = W = V = F = None

def init_ctx():
    global D, CORE, USDC, ROUTER, TMAD, SINK, PANEL, OC, HR, RCPT, FEEADMIN, AG, WK, VK, FK, A, W, V, F
    D = load_deploy(); c = D["contracts"]
    CORE, USDC, ROUTER, TMAD, SINK = c["MADBountyCoreV2"], D["usdc"], c["FeeRouter"], c["MADTestToken"], c["GenesisSink"]
    PANEL, OC, HR, RCPT = c["PanelVerifierV2"], c["OnchainCheckVerifierV2"], c["HashRevealVerifierV2"], c["MADReceiptsV2"]
    FEEADMIN = D["feeAdmin"]
    if LOCAL:
        AG, WK, VK = (out("wallet", "private-key", ANVIL_MNEMONIC, str(i)) for i in (1, 2, 3))
    else:
        def key(n): return open(SEC + n).read().strip()
        AG, WK, VK = key("madb-testnet-deployer3.key"), key("madb-testnet-deployer2.key"), key("madb-testnet-deployer.key")
    FK = VK                      # funder for postFor = the verifier wallet (must differ from the poster)
    A, W, V = addr(AG), addr(WK), addr(VK); F = V

def bal(a, token=None): return u(token or USDC, "balanceOf(address)(uint256)", a)
def bounty(i): return decode(call(CORE, "getBounty(uint256)", str(i)), BF, {"agent", "verifier", "claimAuthorizer", "worker", "vault", "funder", "referrer"})
def parent(p): return decode(call(CORE, "getParent(uint256)", str(p)), PF, {"funder", "referrer"})
def state(i): return u(CORE, "stateOf(uint256)(uint8)", str(i))
def expect_state(i, s, name=""):
    got = state(i); return check(f"#{i} state {ST[s]}{' ' + name if name else ''}", got == s, ST.get(got))
def vault_holds(i, amt, token=None):
    v = bal(bounty(i)["vault"], token); return check(f"#{i} vault holds {amt}", v == amt, str(v))
def fee_of(i): b = bounty(i); return b["reward"] * b["feeBps"] // 10_000

def params(verifier, reward=ONE, dep=None, work=3600, review=43200, open_s=86400, init="0x", auth=ZERO,
           asset=USDC_A, funder=ZERO, referrer=ZERO, spec="0x" + "5a" * 32):
    dep = dep if dep is not None else (reward + 9) // 10
    return f"({verifier},{auth},{reward},{dep},{work},{review},{chain_now() + open_s},{spec},0x,{init},{asset},{funder},{referrer},0)"
def post(name, p, k=None, fn="post"):
    i = u(CORE, "nextId()(uint256)")
    if tx(f"{name}: post #{i}", k or AG, CORE, f"post({PT})", p) is None: raise SystemExit("post failed, aborting")
    return i
def claim(i, k=None): return tx(f"#{i} claim", k or WK, CORE, "claim(uint256,uint256,bytes)", str(i), "0", "0x")
def submit(i, ev, k=None): return tx(f"#{i} submit", k or WK, CORE, "submit(uint256,bytes32)", str(i), ev)
NOTE = "0x" + "4e" * 32
def digest712(struct_hash): return kk("0x1901" + first(call(CORE, "domainSeparator()(bytes32)"))[2:] + struct_hash[2:])
def signd(k, d): return out("wallet", "sign", "--no-hash", d, "--private-key", k)
def th(name): return first(call(CORE, f"{name}()(bytes32)"))
def verdict_sig(k, i, accept, note=NOTE):
    b = bounty(i)
    return signd(k, digest712(kk(enc("f(bytes32,uint256,address,bytes32,uint8,bool,bytes32)", th("VERDICT_TYPEHASH"),
                                       str(i), b["worker"], b["evidenceHash"], str(b["round"]), "true" if accept else "false", note))))
def rr_sig(k, i, typ, note=NOTE):  # Revise / Reverse share a layout
    b = bounty(i)
    return signd(k, digest712(kk(enc("f(bytes32,uint256,address,bytes32,uint8,bytes32)", th(typ), str(i), b["worker"],
                                       b["evidenceHash"], str(b["round"]), note))))
def later_add(st, due_in, action, **kw):
    st["pending"].append({"due": chain_now() + due_in, "action": action, **kw})
def save(st): json.dump(st, open(STATE, "w"), indent=1)

# ------------------------------------------------------------------------------------------- funding
NEED = {"agent_usdc": 20 * ONE, "worker_usdc": 2 * ONE, "eth": 0.0005}
def preflight(quiet=False):
    init_ctx()
    ok = True
    if int(out("chain-id", "--rpc-url", R)) != CHAIN_ID: print("chain id != 84532"); return False
    for nm, a in (("core", CORE), ("router", ROUTER), ("tMAD", TMAD), ("sink", SINK), ("panel", PANEL), ("usdc", USDC)):
        if out("codesize", a, "--rpc-url", R) == "0": print(f"{nm} {a} has no code"); ok = False
    if not ok: return False
    print(f"agent {A}  worker {W}  verifier/funder {V}")
    for nm, a in (("agent", A), ("worker", W), ("verifier", V)):
        print(f"  {nm:9s} ETH {out('balance', a, '--ether', '--rpc-url', R)}  USDC {bal(a)/1e6}")
    if LOCAL: return True
    tot = bal(A) + bal(W) + bal(V)
    if tot < NEED["agent_usdc"] + NEED["worker_usdc"]:
        print(f"INSUFFICIENT USDC across the three wallets: {tot/1e6} < {(NEED['agent_usdc']+NEED['worker_usdc'])/1e6} (faucet.circle.com)"); ok = False
    for nm, a in (("agent", A), ("worker", W), ("verifier", V)):
        if float(out("balance", a, "--ether", "--rpc-url", R)) < NEED["eth"]: print(f"{nm} needs >= {NEED['eth']} ETH"); ok = False
    return ok

def fund(mid_run=False):
    if LOCAL:
        for a in (A, W, V): tx(f"mint 50 USDC (MockUSDC) -> {a[:8]}", AG, USDC, "mint(address,uint256)", a, str(50 * ONE))
        return
    need_a = NEED["agent_usdc"] if not mid_run else max(10 * ONE, NEED["agent_usdc"] - bal(A))
    if bal(A) < need_a and bal(W) > need_a - bal(A) + NEED["worker_usdc"]:
        tx("worker -> agent USDC top-up (mid-run)", WK, USDC, "transfer(address,uint256)", A, str(need_a - bal(A)))
    if bal(A) < need_a and bal(V) > 3 * ONE:
        tx("verifier -> agent USDC top-up (mid-run)", VK, USDC, "transfer(address,uint256)", A, str(min(bal(V) - 2 * ONE, need_a - bal(A))))

# ------------------------------------------------------------------------------------------- now
def now_phase():
    init_ctx()
    st = {"pending": [], "started": chain_now(), "core": CORE, "ids": []}
    log(f"==== v2 NOW phase ({NET}). core {CORE} router {ROUTER} agent {A} worker {W} verifier {V}")
    fund()
    for nm, k in (("agent", AG), ("worker", WK), ("verifier/funder", VK)):
        tx(f"{nm} approve USDC", k, USDC, "approve(address,uint256)", CORE, str(10 ** 12))

    # ---- views / one-way admin
    check("NAME()", call(CORE, "NAME()(string)") == '"MAD Bounty"')
    check("VERSION()", call(CORE, "VERSION()(string)") == '"2.0.0"')
    check("TERMS() mentions revisions + silence", all(w in call(CORE, "TERMS()(string)").lower() for w in ("revision", "silence")))
    check("manualHash()", first(call(CORE, "manualHash()(bytes32)")) == D["manualHash"])
    check("router() / usdc() / mad()", first(call(CORE, "router()(address)")).lower() == ROUTER.lower()
          and first(call(CORE, "usdc()(address)")).lower() == USDC.lower() and first(call(CORE, "mad()(address)")).lower() == TMAD.lower())
    check("FeeRouter.core/sink wired", first(call(ROUTER, "core()(address)")).lower() == CORE.lower()
          and first(call(ROUTER, "sink()(address)")).lower() == SINK.lower())
    check("sink.token() == tMAD", first(call(SINK, "token()(address)")).lower() == TMAD.lower())
    check("feeBps == MAX_FEE_BPS == 500", u(CORE, "feeBps()(uint256)") == 500 and u(CORE, "MAX_FEE_BPS()(uint256)") == 500)
    check("minDeposit($1) = $0.10 (10%, no $1 floor)", u(CORE, "minDeposit(uint256)(uint256)", str(ONE)) == ONE // 10)
    check("core runtime <= 24,576 B", (len(out("code", CORE, "--rpc-url", R)) - 2) // 2 <= 24_576)
    reverts("lowerFee by non-feeAdmin", A, CORE, "lowerFee(uint256)", ["100"], "NotAllowed()")
    reverts("lowerFee raise by feeAdmin", FEEADMIN, CORE, "lowerFee(uint256)", ["501"], "BadParam()")
    reverts("setMad again", D["deployer"], CORE, "setMad(address)", [TMAD], "BadState()")
    reverts("router.setCore again", D["deployer"], ROUTER, "setCore(address)", [A], "AlreadySet()")
    reverts("router.onFee by non-core", A, ROUTER, "onFee(uint256,address,uint256,uint256,address)", ["1", A, "1", "1", ZERO], "NotCore()")
    reverts("router.launch by non-sink", A, ROUTER, "launch()", [], "NotSink()")
    reverts("router.sunset before SUNSET_AT", A, ROUTER, "sunset()", [], "TooEarly()")

    # ---- post guards (eth_call, no gas)
    for nm, p in [("reward < $1", params(V, reward=ONE - 1)), ("reward > $1000", params(V, reward=1000 * ONE + 1)),
                  ("deposit < 10%", params(V, dep=ONE // 10 - 1)), ("deposit > reward", params(V, dep=ONE + 1)),
                  ("workWindow < 1h", params(V, work=3599)), ("reviewWindow < 12h", params(V, review=43199)),
                  ("openUntil in past", params(V, open_s=-10)), ("verifier = 0", params(ZERO)),
                  ("MAD reward < 500 tMAD", params(V, reward=499 * MAD1, asset=MAD_A)),
                  ("MAD with referrer", params(V, reward=500 * MAD1, asset=MAD_A, referrer=W))]:
        reverts(f"post {nm}", A, CORE, f"post({PT})", [p], "BadParam()")
    reverts("post funder != sender", A, CORE, f"post({PT})", [params(V, funder=W)], "NotAllowed()")
    reverts("post adapter w/o verifierInit (D-6)", A, CORE, f"post({PT})", [params(PANEL)], "BadParam()")
    reverts("post HashReveal window+12h > review", A, CORE, f"post({PT})",
            [params(HR, init=enc("f(bytes32,uint32)", "0x" + "ab" * 32, str(12 * 3600 + 1)))], "BadConfig()")

    # ---- 1 cancel (never submitted -> funder refunded)
    a0 = bal(A); i = post("cancel", params(V)); st["ids"].append(i)
    reverts(f"#{i} cancel by stranger", W, CORE, "cancel(uint256)", [str(i)], "NotAllowed()")
    tx(f"#{i} cancel by agent", AG, CORE, "cancel(uint256)", str(i)); expect_state(i, 7)
    check(f"#{i} agent refunded in full", bal(A) == a0, str(bal(A) - a0)); vault_holds(i, 0)

    # ---- 2 expire (refund) : openUntil +120s
    i = post("expire refund", params(V, open_s=120)); st["ids"].append(i)
    reverts(f"#{i} refundExpired early", W, CORE, "refundExpired(uint256)", [str(i)], "TooEarly()")
    later_add(st, 180, "expire_refund", id=i)

    # ---- 3 accept (EOA settle) with referral -> router booking -> claimReferral
    ref = W  # referrer must differ from the funder (agent); the worker wallet doubles as the integrator
    i = post("accept + referral", params(V, reward=10 * ONE, referrer=ref)); st["ids"].append(i)
    claim(i); vault_holds(i, 11 * ONE); submit(i, "0x" + "c3" * 32)
    reverts(f"#{i} settle by non-verifier", A, CORE, "settle(uint256,bool,bytes32)", [str(i), "true", NOTE], "NotAllowed()")
    reverts(f"#{i} payOnTimeout early", A, CORE, "payOnTimeout(uint256)", [str(i)], "TooEarly()")
    w0, r0 = bal(W), bal(ROUTER); ro0 = u(ROUTER, "referralOwed(address)(uint256)", ref)
    res0, al0 = u(ROUTER, "reserve()(uint256)"), u(ROUTER, "allocationOf(address)(uint256)", A)
    tx(f"#{i} verifier settle(accept)", VK, CORE, "settle(uint256,bool,bytes32)", str(i), "true", NOTE); expect_state(i, 5)
    f = fee_of(i); b = bounty(i)
    check(f"#{i} resolvedBy Verdict, feePaid 5%", b["resolvedBy"] == 1 and b["feePaid"] == f == 10 * ONE * 5 // 100)
    check(f"#{i} worker + R-fee+D", bal(W) - w0 == 10 * ONE - f + ONE, str(bal(W) - w0))
    check(f"#{i} router received fee", bal(ROUTER) - r0 == f); vault_holds(i, 0)
    if u(CORE, "unbookedFee(uint256)(uint256)", str(i)):
        log(f"#{i} capped onFee hook missed (cold storage, D-7) -> bookFee")
        tx(f"#{i} bookFee (permissionless)", AG, CORE, "bookFee(uint256)", str(i))
    refd = f * 1000 // 10_000
    check(f"#{i} referralOwed += 10% of fee", u(ROUTER, "referralOwed(address)(uint256)", ref) - ro0 == refd)
    check(f"#{i} reserve += 90% of fee (pre-launch)", u(ROUTER, "reserve()(uint256)") - res0 == f - refd)
    check(f"#{i} funder allocation += toReserve / P0", u(ROUTER, "allocationOf(address)(uint256)", A) - al0 == (f - refd) * 10 ** 18 // 2000)
    owed = u(ROUTER, "referralOwed(address)(uint256)", ref); w1 = bal(ref)
    tx("referrer claimReferral", WK, ROUTER, "claimReferral()")
    check("referrer received all owed referral USDC", bal(ref) - w1 == owed and u(ROUTER, "referralOwed(address)(uint256)", ref) == 0, str(owed))
    reverts(f"#{i} settle twice", V, CORE, "settle(uint256,bool,bytes32)", [str(i), "false", NOTE], "BadState()")

    # ---- 4 settleWithSig accept relayed by a stranger; replay guards
    i = post("settleWithSig accept", params(V)); st["ids"].append(i); claim(i); submit(i, "0x" + "c4" * 32)
    reverts(f"#{i} verdict signed by agent key", A, CORE, "settleWithSig(uint256,bool,bytes32,bytes)",
            [str(i), "true", NOTE, verdict_sig(AG, i, True)], "BadSig()")
    reverts(f"#{i} sig with other note", A, CORE, "settleWithSig(uint256,bool,bytes32,bytes)",
            [str(i), "true", "0x" + "00" * 32, verdict_sig(VK, i, True)], "BadSig()")
    tx(f"#{i} relayed accept sig", AG, CORE, "settleWithSig(uint256,bool,bytes32,bytes)", str(i), "true", NOTE, verdict_sig(VK, i, True))
    expect_state(i, 5)

    # ---- 5 reject -> finalize after 24h cooling (R+D burn)
    i = post("reject+finalize", params(V)); st["ids"].append(i); claim(i); submit(i, "0x" + "c5" * 32)
    tx(f"#{i} verifier reject", VK, CORE, "settle(uint256,bool,bytes32)", str(i), "false", NOTE); expect_state(i, 4)
    reverts(f"#{i} finalizeReject during cooling", A, CORE, "finalizeReject(uint256)", [str(i)], "TooEarly()")
    later_add(st, 86400 + 120, "finalize_burn", id=i)

    # ---- 6 reject -> reverse (EOA), and 7 reject relayed -> reverseWithSig
    i = post("reject+reverse", params(V)); st["ids"].append(i); claim(i); submit(i, "0x" + "c6" * 32)
    tx(f"#{i} reject", VK, CORE, "settle(uint256,bool,bytes32)", str(i), "false", NOTE)
    reverts(f"#{i} reverse by non-verifier", A, CORE, "reverse(uint256,bytes32)", [str(i), NOTE], "NotAllowed()")
    w0 = bal(W); tx(f"#{i} verifier reverse", VK, CORE, "reverse(uint256,bytes32)", str(i), NOTE); expect_state(i, 5)
    b = bounty(i); check(f"#{i} reversed flag + resolvedBy Reverse", b["reversed"] == 1 and b["resolvedBy"] == 3, RB[b["resolvedBy"]])
    check(f"#{i} worker paid after reverse", bal(W) - w0 == ONE - fee_of(i) + ONE // 10)
    i = post("reject sig + reverseWithSig", params(V)); st["ids"].append(i); claim(i); submit(i, "0x" + "c7" * 32)
    rej = verdict_sig(VK, i, False)
    tx(f"#{i} stranger relays reject sig", AG, CORE, "settleWithSig(uint256,bool,bytes32,bytes)", str(i), "false", NOTE, rej); expect_state(i, 4)
    reverts(f"#{i} reject sig reused as reverse", A, CORE, "reverseWithSig(uint256,bytes32,bytes)", [str(i), NOTE, rej], "BadSig()")
    tx(f"#{i} reverseWithSig relayed", AG, CORE, "reverseWithSig(uint256,bytes32,bytes)", str(i), NOTE, rr_sig(VK, i, "REVERSE_TYPEHASH"))
    expect_state(i, 5)

    # ---- 8 extendReview + silence -> payOnTimeout (resolvedBy Timeout)
    i = post("extendReview + timeout", params(V)); st["ids"].append(i); claim(i); submit(i, "0x" + "c8" * 32)
    d0 = bounty(i)["deadline"]
    tx(f"#{i} agent extendReview", AG, CORE, "extendReview(uint256)", str(i))
    check(f"#{i} deadline +12h", bounty(i)["deadline"] - d0 == 43200)
    reverts(f"#{i} second extendReview", V, CORE, "extendReview(uint256)", [str(i)], "NotAllowed()")
    later_add(st, 86400 + 120, "timeout", id=i)

    # ---- 9 revision x3 (EOA, WithSig relay, EOA) then 4th refused, then accept
    i = post("revision x3", params(V)); st["ids"].append(i); claim(i)
    hd = bounty(i)["hardDeadline"]
    stale = None
    for rnd in range(3):
        submit(i, "0x" + f"{0xd0 + rnd:02x}" * 32)
        if rnd == 2: stale = verdict_sig(VK, i, True)  # valid now; must die once round/evidence move on
        if rnd == 1:
            tx(f"#{i} requestRevisionWithSig relayed (round {rnd})", AG, CORE, "requestRevisionWithSig(uint256,bytes32,bytes)",
               str(i), NOTE, rr_sig(VK, i, "REVISE_TYPEHASH"))
        else:
            if rnd == 0:
                reverts(f"#{i} requestRevision by non-verifier", A, CORE, "requestRevision(uint256,bytes32)", [str(i), NOTE], "NotAllowed()")
            tx(f"#{i} requestRevision (round {rnd})", VK, CORE, "requestRevision(uint256,bytes32)", str(i), NOTE)
        b = bounty(i)
        check(f"#{i} round {rnd + 1}, state Claimed, hardDeadline fixed", b["round"] == rnd + 1 and b["state"] == 2 and b["hardDeadline"] == hd)
    submit(i, "0x" + "d3" * 32)
    reverts(f"#{i} 4th revision", V, CORE, "requestRevision(uint256,bytes32)", [str(i), NOTE], "NotAllowed()")
    reverts(f"#{i} round-2 sig stale after round 3", A, CORE, "settleWithSig(uint256,bool,bytes32,bytes)",
            [str(i), "true", NOTE, stale], "BadSig()")
    tx(f"#{i} accept after 3 revisions", VK, CORE, "settle(uint256,bool,bytes32)", str(i), "true", NOTE); expect_state(i, 5)

    # ---- 10 abandon on first claim -> reopen -> cancel allowed (never submitted)
    i = post("abandon (first claim)", params(V)); st["ids"].append(i); claim(i)
    reverts(f"#{i} reclaimAbandoned early", A, CORE, "reclaimAbandoned(uint256)", [str(i)], "TooEarly()")
    later_add(st, 3600 + 60, "abandon_then_cancel", id=i)

    # ---- 11 walk-away on a revision (C5): D burns, reopens, cancel blocked, expiry burns R
    i = post("revision walk-away", params(V, open_s=7200)); st["ids"].append(i); claim(i); submit(i, "0x" + "e1" * 32)
    tx(f"#{i} requestRevision", VK, CORE, "requestRevision(uint256,bytes32)", str(i), NOTE)
    later_add(st, 3600 + 60, "walkaway_reclaim", id=i)

    # ---- 12 postFor: funder-signed FundPost (C7)
    p = params(V, funder=F)
    ph = first(call(CORE, f"paramsHash({PT})(bytes32)", p))
    nonce = u(CORE, "fundNonce(address)(uint256)", F); dl = str(chain_now() + 3600)
    dg = first(call(CORE, "fundPostDigest(address,address,bytes32,uint256,uint256)(bytes32)", F, A, ph, str(nonce), dl))
    fsig = signd(FK, dg)
    reverts("postFor with sig by wrong key", A, CORE, f"postFor({PT},uint256,bytes)", [p, dl, signd(AG, dg)], "BadSig()")
    reverts("postFor relayed by a different poster", W, CORE, f"postFor({PT},uint256,bytes)", [p, dl, fsig], "BadSig()")
    f0, a0 = bal(F), bal(A); i = u(CORE, "nextId()(uint256)")
    tx(f"postFor #{i} (funder {F[:8]} signed, agent posts)", AG, CORE, f"postFor({PT},uint256,bytes)", p, dl, fsig)
    st["ids"].append(i); b = bounty(i)
    check(f"#{i} funder paid reward, poster paid nothing", f0 - bal(F) == ONE and bal(A) == a0)
    check(f"#{i} funder/agent recorded", b["funder"] == F.lower() and b["agent"] == A.lower())
    reverts("postFor signature replay (nonce used)", A, CORE, f"postFor({PT},uint256,bytes)", [p, dl, fsig], "BadSig()")
    f0 = bal(F); tx(f"#{i} cancel by poster refunds the FUNDER", AG, CORE, "cancel(uint256)", str(i))
    check(f"#{i} funder refunded", bal(F) - f0 == ONE)

    # ---- 13 postBatch: 3 children, one transferFrom
    if bal(A) < 10 * ONE: fund(mid_run=True)  # refill if depleted (needs ~20 USDC for the full run)
    pid = u(CORE, "nextParentId()(uint256)"); first_id = u(CORE, "nextId()(uint256)"); a0 = bal(A)
    kids = "[" + ",".join(params(V, spec="0x" + f"{0xb0 + n:02x}" * 32) for n in range(3)) + "]"
    reverts("postBatch child with parentId set", A, CORE, f"postBatch((bytes32),{PT}[])",
            ["(0x" + "ba" * 32 + ")", "[" + params(V)[:-2] + "7)]"], "BadParam()")
    o = tx(f"postBatch parent {pid} x3", AG, CORE, f"postBatch((bytes32),{PT}[])", "(0x" + "ba" * 32 + ")", kids)
    if o:
        # one transferFrom(funder -> core) for the sum. Circle USDC emits Transfer; the local MockUSDC emits none.
        tfr = kk("Transfer(address,address,uint256)")
        pulls = [lg for lg in o["logs"] if lg["address"].lower() == USDC.lower() and lg["topics"][0] == tfr
                 and lg["topics"][1][-40:].lower() == A[2:].lower()]
        check("postBatch debited funder 3 USDC" + ("" if LOCAL else " in ONE transferFrom"),
              a0 - bal(A) == 3 * ONE and (LOCAL or len(pulls) == 1), f"{len(pulls)} Transfer logs from funder")
    pr = parent(pid)
    check(f"parent {pid} count 3, firstId, totalReward", pr["count"] == 3 and pr["firstId"] == first_id and pr["totalReward"] == 3 * ONE)
    kidsv = call(CORE, "childrenOf(uint256)(uint256[])", str(pid))
    check(f"childrenOf({pid})", kidsv.replace(" ", "") == f"[{first_id},{first_id + 1},{first_id + 2}]", kidsv)
    c0 = first_id; st["ids"] += [c0, c0 + 1, c0 + 2]
    check(f"#{c0} parentId stored", bounty(c0)["parentId"] == pid)
    claim(c0); submit(c0, "0x" + "b9" * 32); tx(f"#{c0} accept child", VK, CORE, "settle(uint256,bool,bytes32)", str(c0), "true", NOTE)
    check(f"parent {pid} paidCount 1", parent(pid)["paidCount"] == 1 and parent(pid)["paidReward"] == ONE)
    for c in (c0 + 1, c0 + 2): tx(f"#{c} cancel child", AG, CORE, "cancel(uint256)", str(c)); expect_state(c, 7)

    # ---- 14 MAD-asset bounty on testnet tMAD: fee burned from supply, no router call
    for nm, k in (("agent", AG), ("worker", WK)):
        tx(f"{nm} tMAD faucet", k, TMAD, "faucet()")
        tx(f"{nm} approve tMAD", k, TMAD, "approve(address,uint256)", CORE, str(10 ** 30))
    i = post("MAD bounty", params(V, reward=500 * MAD1, asset=MAD_A)); st["ids"].append(i)
    claim(i); vault_holds(i, 550 * MAD1, TMAD); submit(i, "0x" + "ad" * 32)
    s0, w0, r0 = u(TMAD, "totalSupply()(uint256)"), bal(W, TMAD), bal(ROUTER)
    tx(f"#{i} accept MAD bounty", VK, CORE, "settle(uint256,bool,bytes32)", str(i), "true", NOTE); expect_state(i, 5)
    check(f"#{i} 25 tMAD fee burned from totalSupply", s0 - u(TMAD, "totalSupply()(uint256)") == 25 * MAD1)
    check(f"#{i} worker + 475 + 50 tMAD", bal(W, TMAD) - w0 == 525 * MAD1)
    check(f"#{i} router USDC untouched", bal(ROUTER) == r0); vault_holds(i, 0, TMAD)

    # ---- 15 Panel 2-of-3: revision via quorum, then accept via quorum
    pk = [VK, newkey(), newkey()]; panel = sorted([(addr(k), k) for k in pk], key=lambda x: int(x[0], 16))
    pa = "[" + ",".join(a for a, _ in panel) + "]"
    init = enc("f(address[],uint8,address[],uint32)", pa, "2", "[]", "0")
    i = post("Panel 2-of-3", params(PANEL, init=init)); st["ids"].append(i)
    check(f"#{i} panel isConfigured", call(PANEL, "isConfigured(uint256)(bool)", str(i)) == "true")
    claim(i); submit(i, "0x" + "f1" * 32)
    b = bounty(i)
    rd = first(call(PANEL, "reviseDigest(uint256,address,bytes32,uint8,bytes32)(bytes32)", str(i), b["worker"], b["evidenceHash"], str(b["round"]), NOTE))
    sg = [signd(k, rd) for _, k in panel]
    reverts(f"#{i} panel revise 1 sig < m", A, PANEL, "requestRevision(uint256,bytes32,address[],bytes[])",
            [str(i), NOTE, f"[{panel[0][0]}]", f"[{sg[0]}]"], "BelowThreshold()")
    reverts(f"#{i} panel unsorted signers", A, PANEL, "requestRevision(uint256,bytes32,address[],bytes[])",
            [str(i), NOTE, f"[{panel[1][0]},{panel[0][0]}]", f"[{sg[1]},{sg[0]}]"], "NotSorted()")
    tx(f"#{i} panel 2-of-3 requestRevision", AG, PANEL, "requestRevision(uint256,bytes32,address[],bytes[])",
       str(i), NOTE, f"[{panel[0][0]},{panel[1][0]}]", f"[{sg[0]},{sg[1]}]")
    check(f"#{i} round 1 after panel revise", bounty(i)["round"] == 1)
    submit(i, "0x" + "f2" * 32)
    vd = first(call(PANEL, "currentVerdictDigest(uint256,bool,bytes32)(bytes32)", str(i), "true", NOTE))
    tx(f"#{i} panel 2-of-3 accept", AG, PANEL, "resolve(uint256,bool,bytes32,address[],bytes[])", str(i), "true", NOTE,
       f"[{panel[1][0]},{panel[2][0]}]", "[" + ",".join(signd(k, vd) for _, k in panel[1:]) + "]"); expect_state(i, 5)

    # ---- 16 HashReveal: wrong answer refused, correct reveal pays
    ans = "0x" + b"e2e-v2-answer-7c1f".hex()
    i = post("HashReveal", params(HR, init=enc("f(bytes32,uint32)", kk(enc("f(bytes)", ans)), "3600"), review=46800)); st["ids"].append(i)
    claim(i); submit(i, "0x" + "a3" * 32)
    reverts(f"#{i} reveal by non-worker", A, HR, "reveal(uint256,bytes)", [str(i), ans], "NotWorker()")
    reverts(f"#{i} wrong answer", W, HR, "reveal(uint256,bytes)", [str(i), "0x" + b"nope".hex()], "WrongAnswer()")
    reverts(f"#{i} rejectUnrevealed early", A, HR, "rejectUnrevealed(uint256)", [str(i)], "TooEarly()")
    tx(f"#{i} correct reveal", WK, HR, "reveal(uint256,bytes)", str(i), ans); expect_state(i, 5)

    # ---- 17 OnchainCheck (needs an E2EFlag-style target: done(uint256)->bool, set(uint256))
    flag = os.environ.get("E2E_FLAG") or st.get("flag")
    if LOCAL and not flag:
        o = json.loads(subprocess.run([os.path.expanduser("~/.foundry/bin/forge"), "create", "script/E2EFlag.sol:E2EFlag", "--rpc-url", R, "--private-key", AG,
                                       "--broadcast", "--json"], capture_output=True, text=True, cwd=REPO).stdout or "{}")
        flag = o.get("deployedTo"); check("local: deploy E2EFlag fixture", bool(flag), str(flag))
    if flag and out("codesize", flag, "--rpc-url", R) != "0":
        nid = u(CORE, "nextId()(uint256)")
        init = enc("f(address,bytes,bytes32,uint32)", flag, out("calldata", "done(uint256)", str(nid)), kk(enc("f(bool)", "true")), "3600")
        i = post("OnchainCheck accept", params(OC, init=init, review=46800)); st["ids"].append(i); claim(i); submit(i, "0x" + "0c" * 32)
        reverts(f"#{i} resolve while check false", A, OC, "resolve(uint256)", [str(i)], "CheckFailed()")
        reverts(f"#{i} rejectUnmet before window", A, OC, "rejectUnmet(uint256)", [str(i)], "TooEarly()")
        tx(f"#{i} worker does the on-chain work", WK, flag, "set(uint256)", str(i))
        tx(f"#{i} stranger resolves", AG, OC, "resolve(uint256)", str(i)); expect_state(i, 5)
        nid = u(CORE, "nextId()(uint256)")
        init = enc("f(address,bytes,bytes32,uint32)", flag, out("calldata", "done(uint256)", str(nid)), kk(enc("f(bool)", "true")), "3600")
        i = post("OnchainCheck zero-work", params(OC, init=init, review=46800)); st["ids"].append(i); claim(i); submit(i, "0x" + "0d" * 32)
        later_add(st, 3600 + 60, "reject_unmet", id=i)
    else:
        log("SKIP OnchainCheck: set E2E_FLAG to a deployed script/E2EFlag.sol (v1 Sepolia sweep used one)")

    save(st)
    log(f"==== NOW done: {RESULTS['pass']} pass, {RESULTS['fail']} fail; {len(st['pending'])} pending timed actions")

# ------------------------------------------------------------------------------------------- later
def later_phase():
    init_ctx()
    st = json.load(open(STATE)); now = chain_now(); keep = []
    global CORE
    CORE = st.get("core", CORE)
    log(f"==== v2 LATER phase ({len(st['pending'])} pending)")
    def again(due_in, action, i): keep.append({"due": chain_now() + due_in, "action": action, "id": i})
    for p in st["pending"]:
        if p["due"] > now: keep.append(p); continue
        i, act = p["id"], p["action"]
        try:
            if act == "expire_refund":
                reverts(f"#{i} claim after openUntil", W, CORE, "claim(uint256,uint256,bytes)", [str(i), "0", "0x"], "TooLate()")
                a0 = bal(A); tx(f"#{i} stranger refundExpired", WK, CORE, "refundExpired(uint256)", str(i))
                expect_state(i, 7); check(f"#{i} funder got R back", bal(A) - a0 == ONE)
            elif act == "abandon_then_cancel":
                d0 = bal(DEAD); tx(f"#{i} reclaimAbandoned", AG, CORE, "reclaimAbandoned(uint256)", str(i)); expect_state(i, 1, "(reopened)")
                check(f"#{i} D burned to 0x…dEaD", bal(DEAD) - d0 == ONE // 10)
                check(f"#{i} abandonedBy[0] = worker", first(call(CORE, "abandonedBy(uint256,uint256)(address)", str(i), "0")).lower() == W.lower())
                tx(f"#{i} cancel reopened (never submitted)", AG, CORE, "cancel(uint256)", str(i)); expect_state(i, 7)
            elif act == "walkaway_reclaim":
                d0 = bal(DEAD); tx(f"#{i} reclaimAbandoned after revision walk-away", AG, CORE, "reclaimAbandoned(uint256)", str(i))
                expect_state(i, 1, "(reopened)"); check(f"#{i} D burned", bal(DEAD) - d0 == ONE // 10)
                b = bounty(i); check(f"#{i} everSubmitted kept", b["everSubmitted"] == 1)
                reverts(f"#{i} cancel after work existed (C5)", A, CORE, "cancel(uint256)", [str(i)], "BadState()")
                keep.append({"due": b["openUntil"] + 60, "action": "expire_burn", "id": i})
            elif act == "expire_burn":
                d0 = bal(DEAD); tx(f"#{i} refundExpired on ever-submitted", WK, CORE, "refundExpired(uint256)", str(i))
                expect_state(i, 6); check(f"#{i} R burned (not refunded)", bal(DEAD) - d0 == ONE)
            elif act == "timeout":
                reverts(f"#{i} late verdict", V, CORE, "settle(uint256,bool,bytes32)", [str(i), "false", NOTE], "TooLate()")
                tx(f"#{i} payOnTimeout", AG, CORE, "payOnTimeout(uint256)", str(i)); expect_state(i, 5)
                check(f"#{i} resolvedBy Timeout", bounty(i)["resolvedBy"] == 2)
            elif act == "finalize_burn":
                reverts(f"#{i} reverse after cooling (as its verifier)", bounty(i)["verifier"], CORE, "reverse(uint256,bytes32)",
                        [str(i), NOTE], "TooLate()")
                d0 = bal(DEAD); tx(f"#{i} finalizeReject", WK, CORE, "finalizeReject(uint256)", str(i)); expect_state(i, 6)
                check(f"#{i} R+D burned", bal(DEAD) - d0 == ONE + ONE // 10); vault_holds(i, 0)
            elif act == "reject_unmet":
                tx(f"#{i} rejectUnmet", AG, OC, "rejectUnmet(uint256)", str(i)); expect_state(i, 4)
                again(86400 + 120, "finalize_burn", i)
        except Exception as e:
            check(f"#{i} {act}", False, str(e)[:200])
    st["pending"] = keep; save(st)
    if not keep:  # everything terminal: seal receipts
        ids = sorted(set(st.get("ids", [])))
        if ids and not st.get("receipts_done"):
            tx(f"MADReceiptsV2.recordMany({len(ids)} ids)", AG, RCPT, "recordMany(uint256[])", "[" + ",".join(map(str, ids)) + "]")
            raw = call(RCPT, "posterStats(address,uint8)", A, "0"); ws = words(raw)
            check("receipts: agent posted > 0 and paid > 0 (USDC)", int(ws[0], 16) > 0 and int(ws[1], 16) > 0, f"posted {int(ws[0],16)} paid {int(ws[1],16)}")
            st["receipts_done"] = True; save(st)
    log(f"==== LATER done: {RESULTS['pass']} pass, {RESULTS['fail']} fail; {len(keep)} still pending" +
        (f", next due {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(min(p['due'] for p in keep)))} (chain time)" if keep else ""))

def local_all():
    if not LOCAL: raise SystemExit("local-all is for MADB_NET=local (anvil) only")
    now_phase()
    for _ in range(10):
        st = json.load(open(STATE))
        if not st["pending"]:
            later_phase(); break   # seals receipts
        gap = max(1, min(p["due"] for p in st["pending"]) - chain_now() + 1)
        out("rpc", "evm_increaseTime", str(gap), "--rpc-url", R); out("rpc", "evm_mine", "--rpc-url", R)
        log(f"(local) warped {gap}s")
        later_phase()
    log(f"==== TOTAL: {RESULTS['pass']} pass, {RESULTS['fail']} fail")

if __name__ == "__main__":
    if len(sys.argv) < 2: raise SystemExit(__doc__)
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    cmd = sys.argv[1]
    if cmd == "from-broadcast": from_broadcast(); sys.exit(0)
    if cmd == "preflight": sys.exit(0 if preflight() else 1)
    lk = open(LOCK, "w")
    try: fcntl.flock(lk, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: raise SystemExit("another e2e_v2 run holds the lock (nonce collisions otherwise)")
    if cmd in ("now", "local-all") and not LOCAL and not preflight():
        raise SystemExit("preflight failed: fund the wallets first (no transactions sent)")
    {"now": now_phase, "later": later_phase, "local-all": local_all}[cmd]()
    sys.exit(1 if RESULTS["fail"] else 0)
