#!/usr/bin/env python3
"""Publish mcp/server.json to the official MCP Registry (HTTP ed25519 auth).

Auth: POST /v0/auth/http with {domain, timestamp (RFC3339 Z), signed_timestamp (hex ed25519
sig of the timestamp string)}. The public key must be live at
https://<domain>/.well-known/mcp-registry-auth. Response field is `registry_token`.

Usage:
  python3 scripts/publish_registry.py            # publish mcp/server.json
  python3 scripts/publish_registry.py --dry-run   # auth + show payload, do not publish
"""
import argparse, base64, json, os, sys, time, urllib.request, urllib.error
from datetime import datetime, timezone

from nacl.signing import SigningKey

KEY = os.path.expanduser("~/.secrets/madb-mcp-registry-ed25519.pem")
DOMAIN = "madbounty.org"
REPO = os.path.expanduser("~/projects/mad-bounty")
BASE = "https://registry.modelcontextprotocol.io"


def post(url, payload, token=None, timeout=45):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json",
                                          "User-Agent": "madbounty-publish/1.0"},
                                 method="POST")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return None, repr(e)


def load_key():
    """Key file is a raw ed25519 seed (32 bytes) or PEM; handle both."""
    raw = open(KEY, "rb").read()
    if raw.startswith(b"-----BEGIN"):
        from cryptography.hazmat.primitives import serialization
        if b"PRIVATE KEY" in raw and b"PUBLIC KEY" not in raw:
            k = serialization.load_pem_private_key(raw, password=None)
            seed = k.private_bytes(
                encoding=serialization.Encoding.Raw,
                format=serialization.PrivateFormat.Raw,
                encryption_algorithm=serialization.NoEncryption())
            return SigningKey(seed)
        raise SystemExit("unexpected PEM key type")
    return SigningKey(raw[:32])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    server = json.load(open(os.path.join(REPO, "mcp/server.json")))
    print(f"server.json: {server['name']} v{server['version']}")
    print(f"description ({len(server['description'])} chars): {server['description']}")

    sk = load_key()
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    sig = sk.sign(ts.encode()).signature.hex()
    print(f"timestamp: {ts}")

    st, body = post(f"{BASE}/v0/auth/http",
                    {"domain": DOMAIN, "timestamp": ts, "signed_timestamp": sig})
    print(f"auth HTTP {st}: {body[:300]}")
    if st != 200:
        print("AUTH FAILED — the pubkey must be live at "
              f"https://{DOMAIN}/.well-known/mcp-registry-auth", file=sys.stderr)
        sys.exit(1)
    token = json.loads(body).get("registry_token")
    if not token:
        print(f"no registry_token in response: {body[:400]}", file=sys.stderr)
        sys.exit(1)

    if a.dry_run:
        print("dry run: auth ok, not publishing")
        return

    st, body = post(f"{BASE}/v0/publish", server, token=token)
    print(f"publish HTTP {st}: {body[:600]}")
    if st not in (200, 201):
        sys.exit(1)

    # Confirm isLatest
    time.sleep(2)
    req = urllib.request.Request(f"{BASE}/v0/servers?search={server['name']}",
                                 headers={"User-Agent": "madbounty-publish/1.0"})
    with urllib.request.urlopen(req, timeout=40) as r:
        d = json.load(r)
    for e in d.get("servers", []):
        m = e["server"]
        meta = e.get("_meta", {}).get("io.modelcontextprotocol.registry/official", {})
        print(f"  registry: v{m['version']} isLatest={meta.get('isLatest')} "
              f"desc={m['description'][:70]}")


if __name__ == "__main__":
    main()
