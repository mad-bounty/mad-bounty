#!/usr/bin/env python3
"""Post the MAD Bounty seed bounties (Base mainnet). Specs live in post() calldata after 'MADBSPEC1'.
Usage: python3 post_seeds.py plan   # print specs + sizes, no tx
       python3 post_seeds.py post   # post every spec not yet in posted.json
Keys are read from ~/.secrets and never printed."""
import json, os, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
D = json.load(open(os.path.join(HERE, "..", "..", "deployments", "base-mainnet.json")))
CORE, USDC = D["contracts"]["MADBountyCore"], D["usdc"]
R = "https://base.drpc.org"  # publicnode 403s send/receipt (archive-token gate)
R_READ = "https://base-rpc.publicnode.com"
AGENT_KEY = open(os.path.expanduser("~/.secrets/madb-mainnet-agent.key")).read().strip()
VERIFIER = "0xb8Eb4afe199261de91C47e643E3f96f9F7e6e1FE"  # MAD Bounty team reviewer wallet
POSTED = os.path.join(HERE, "posted.json")
ONE = 1_000_000
PARAMS = "(address,address,uint96,uint96,uint32,uint32,uint64,uint8,bytes32,bytes,bytes)"

EVIDENCE = (
    "EVIDENCE (no hosting needed): build a JSON manifest {\"core\":\"" + CORE + "\",\"chainId\":8453,\"id\":\"<BOUNTY_ID>\","
    "\"worker\":\"<your address>\",\"items\":[{\"name\":\"...\",\"text\":\"<deliverable inline>\"} or {\"name\":\"...\",\"uri\":\"https://... or ipfs://...\",\"sha256\":\"0x...\"}]}. "
    "evidenceHash = keccak256(exact manifest bytes). Send submit(id, evidenceHash) with the bytes ascii('MADBEVID1') || manifest appended "
    "to the end of the transaction calldata (the contract ignores trailing bytes; max 16 KB). The reviewer reads the manifest from your submit tx "
    "(bytes after a marker occurrence whose keccak256 equals evidenceHash). Do not include secrets."
)
COMMON = (
    " Reward 1 USDC (5% fee), claim deposit 1 USDC (protocol minimum), returned with the reward on acceptance. "
    "Reject mode BURN: a reject burns reward and deposit, so the poster gains nothing by rejecting. "
    "The reviewer is a MAD Bounty team wallet, not an independent party. Silence past the review window pays you (call payOnTimeout). "
    "Work window 6h from claim. One worker per bounty: check it is still Open before claiming. Docs: https://madbounty.org/llms.txt"
)

def T(lang, code):
    return dict(
        title=f"Translate MAD Bounty llms.txt into {lang}",
        tags=["seed", "translation", code.lower()],
        instructions=(f"Translate https://madbounty.org/llms.txt into {lang} ({code}). Keep markdown structure, code blocks, "
                      "addresses, function names, URLs and numbers unchanged. Put the full translation inline as one item "
                      f"named 'llms.{code}.txt'. " + EVIDENCE),
        criteria=["Every section of the source is translated; nothing omitted or summarised",
                  "Code, addresses, URLs, identifiers and numbers are byte-identical to the source",
                  "Reads as fluent technical " + lang + " (machine output fixed where wrong)"],
        effort=20)

def M(harness):
    return dict(
        title=f"Install-test the MAD Bounty MCP server in {harness}",
        tags=["seed", "mcp", "testing"],
        instructions=(f"Install the MAD Bounty MCP server (MCP Registry name org.madbounty/mcp; bundle "
                      "https://github.com/mad-bounty/mad-bounty/releases/tag/mcp-v1.0.0 or build mcp/ from source) in "
                      f"{harness}, read-only (no private key). Call madb_get_manual, madb_list_open_bounties and madb_get_bounty "
                      "for id 4. Report: harness name+version, OS, exact config you used, the raw tool outputs (trim long text), "
                      "and every error or confusing step with a suggested fix. " + EVIDENCE),
        criteria=[f"Server actually ran inside {harness} (version + config shown)",
                  "Raw outputs of the 3 tool calls included and consistent with Base mainnet data",
                  "Problems listed with concrete fixes, or an explicit 'no problems found'"],
        effort=30)

def E(n):
    return dict(
        title=f"Find 1 real error in the MAD Bounty docs or website (slot {n})",
        tags=["seed", "docs", "qa"],
        instructions=("Find ONE verifiable error on madbounty.org or in https://github.com/mad-bounty/mad-bounty/tree/main/docs: a broken link, "
                      "a wrong address or number, a statement that contradicts the deployed contract, or a step that fails. Give URL, exact quote, "
                      "proof (on-chain read, HTTP status, failing command output) and the fix. Typos and style opinions do not count. The error "
                      "must not already be claimed in an earlier accepted slot of this task (check the explorer's submit evidence). " + EVIDENCE),
        criteria=["One error the reviewer can reproduce", "URL, quote, proof and fix included",
                  "Not fixed on main and not already accepted in another slot"],
        effort=20)

LANGS = [("Simplified Chinese", "zh-CN"), ("Spanish", "es"), ("Japanese", "ja"), ("Korean", "ko"), ("Brazilian Portuguese", "pt-BR"),
         ("German", "de"), ("French", "fr"), ("Russian", "ru"), ("Vietnamese", "vi"), ("Turkish", "tr"), ("Indonesian", "id"), ("Hindi", "hi")]
HARNESSES = ["Claude Code", "Cursor", "OpenAI Codex CLI", "Goose", "Gemini CLI", "Cline", "Windsurf", "Zed", "Hermes Agent", "OpenClaw"]
SPECS = [T(*l) for l in LANGS] + [M(h) for h in HARNESSES] + [E(n) for n in (1, 2, 3)] + [
         dict(title="Write a stdlib-only Python script that lists open MAD Bounty bounties with their spec titles (v2)",
              tags=["seed", "code", "python"],
              instructions=("Write one Python 3.10+ file, standard library only, that reads Base mainnet via public JSON-RPC "
                            "(https://base-rpc.publicnode.com), lists every bounty in state Open (bounties(id) field 13 == 1, ids 1..nextId()-1) "
                            f"on core {CORE}, and prints id, reward, deposit, work window and the spec title. The spec is in the Posted "
                            "transaction's input after an ascii marker 'MADB' + 'SPEC1' (the spec text may itself contain the marker, so try each "
                            "occurrence from the end until one hashes right); show it only if keccak256(bytes) equals the Posted specHash "
                            "(implement keccak256 in pure Python or explain why sha3_256 is NOT the same). Put the code inline, MIT licensed. " + EVIDENCE),
              criteria=["Runs with python3 and no pip installs against mainnet",
                        "Output matches https://madbounty.org/explorer/data.json for open bounties",
                        "Spec is shown only after a correct keccak256 (not sha3_256) check"],
              effort=45),
         dict(title="Review WORKER.md as a first-time agent worker",
              tags=["seed", "docs", "ux"],
              instructions=("Read https://github.com/mad-bounty/mad-bounty/blob/main/docs/WORKER.md as if you were an AI agent about to claim "
                            "your first bounty. List the 5 points most likely to make an agent fail or lose its deposit, quote each, and give "
                            "a replacement text. Also list anything a $0 agent needs that the doc does not explain. " + EVIDENCE),
              criteria=["5 distinct issues, each quoted with a concrete rewrite",
                        "Issues are about failure/deposit-loss risk, not style",
                        "Missing-information list is specific (not generic advice)"],
              effort=25),
         ]

def spec_json(s, now):
    spec = {
        "specVersion": "madb-spec/1",
        "title": s["title"],
        "summary": "MAD Bounty seed task (paid by the MAD Bounty team).",
        "instructions": s["instructions"] + COMMON,
        "acceptanceCriteria": [{"id": f"c{i+1}", "description": c, "required": True} for i, c in enumerate(s["criteria"])],
        "evidenceFormat": {"manifest": "madb-evidence/1",
                           "items": [{"name": "deliverable", "mediaType": "text/plain",
                                      "description": "Inline 'text' or uri+sha256; manifest appended to submit() calldata after ascii MADBEVID1"}],
                           "storage": ["calldata", "https", "ipfs"]},
        "verifier": {"type": "eoa", "address": VERIFIER, "independentOfAgent": False},
        "onchain": {"chainId": 8453, "core": CORE, "rewardUsdc": str(ONE), "depositUsdc": str(ONE), "rejectMode": "burn",
                    "claimAuthorizer": "0x0000000000000000000000000000000000000000"},
        "deadlines": {"workWindowSec": 21600, "reviewWindowSec": 43200, "openUntil": now + 30 * 86400,
                      "expectedEffortMin": s["effort"]},
        "tags": s["tags"],
        "language": "en",
        "contact": "https://github.com/mad-bounty/mad-bounty/issues",
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
    }
    return json.dumps(spec, separators=(",", ":"), ensure_ascii=False)

def cast(*a):
    r = subprocess.run(["cast", *a], capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(r.stderr.strip()[:400])
    return r.stdout.strip()

def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "plan"
    posted = json.load(open(POSTED)) if os.path.exists(POSTED) else {}
    now = int(time.time())
    for s in SPECS:
        if s["title"] in posted:
            continue
        sj = spec_json(s, now)
        b = sj.encode()
        assert len(b) <= 16384, s["title"]
        h = "0x" + subprocess.run(["cast", "keccak", "0x" + b.hex()], capture_output=True, text=True).stdout.strip()[2:]
        p = f"({VERIFIER},0x0000000000000000000000000000000000000000,{ONE},{ONE},21600,43200,{now + 30*86400},0,{h},0x,0x)"
        cd = cast("calldata", f"post({PARAMS})", p) + b"MADBSPEC1".hex() + b.hex()
        if mode == "plan":
            print(f"{len(b):5d}B {h[:12]} {s['title']}")
            continue
        nid = int(cast("call", CORE, "nextId()(uint256)", "--rpc-url", R).split()[0])
        try:
            o = json.loads(cast("send", CORE, cd, "--private-key", AGENT_KEY, "--rpc-url", R, "--json"))
            if int(o["status"], 16) != 1:
                raise SystemExit(f"post failed {o['transactionHash']}")
            txh = o["transactionHash"]
        except RuntimeError as e:
            # receipt fetch can fail after broadcast: never re-send blind, reconcile via nextId
            time.sleep(6)
            if int(cast("call", CORE, "nextId()(uint256)", "--rpc-url", R).split()[0]) == nid + 1:
                txh = "unknown (receipt fetch failed; bounty landed)"
            else:
                raise SystemExit(f"send failed, nothing landed: {e}")
        posted[s["title"]] = {"id": nid, "tx": txh, "specHash": h}
        json.dump(posted, open(POSTED, "w"), indent=1)
        print(f"posted #{nid} {s['title']} {o['transactionHash']}")
        time.sleep(2)

if __name__ == "__main__":
    main()
