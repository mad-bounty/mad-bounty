#!/usr/bin/env python3
"""Generate text-free hero plates for the MAD Bounty explainer set on 0G.

Every plate is a photograph with no lettering and deliberate dark negative space in the upper left,
because all copy is composited in Pillow afterwards. Prompt shape follows the social-infographic rule:
subject + material + light + composition + a hard "no text" clause.

Usage: python3 generate.py [label ...]
Appends one JSON line per run to plates/runs.jsonl so the pipeline stays measurable.
"""
import json
import os
import sys
import time
import urllib.request

API = "https://router-api.0g.ai/v1/images/generations"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "plates")

STYLE = ("Cinematic product photography, single hard key light, deep cold shadows, blue rim light, "
         "fine surface texture, shallow depth of field, 35mm film grain. Subject weighted to the lower "
         "right with dark empty negative space in the upper left. Monochrome with a single blue accent. "
         "No text, no letters, no numbers, no logos, no watermark, no people, no hands.")

JOBS = {
    # 1 — the hook: escrow as a physical object
    "safe": dict(model="bytedance/seedream-5.0-flash", size="1920x2400",
                 prompt="A heavy brushed-steel safe door standing ajar in a dark concrete room, thick "
                        "bolts extended, a cold blue light spilling from the gap, dust suspended in the "
                        "beam. " + STYLE),
    # 2 — the problem: two sides, not quite connecting
    "gap": dict(model="bytedance/seedream-5.0-flash", size="1920x2400",
                prompt="Two machined steel brackets facing each other across a narrow empty gap on a dark "
                       "surface, machined threads visible, a single blue light line across the void. " + STYLE),
    # 3 — the four states: an industrial mechanism with stations
    "rail": dict(model="bytedance/seedream-5.0-flash", size="1920x2400",
                 prompt="Macro of a precision linear rail on a dark machine bed, four identical steel "
                        "carriages stopped at intervals, thin blue light under each carriage. " + STYLE),
    # 4 — the burn mechanic
    "burn": dict(model="bytedance/seedream-5.0-flash", size="1920x2400",
                 prompt="A single steel coin glowing dull orange from the inside, resting on a cold dark "
                        "steel plate, fine ash and blown sparks around it, heat haze. " + STYLE),
    # 5 — the ask: agent-first
    "chip": dict(model="qwen-image-3.0-pro", size="1200x1500",
                 prompt="Extreme macro of a bare silicon die on a dark circuit board, gold bond wires, one "
                        "blue LED reflecting in the polished substrate. " + STYLE),
}


def load_key():
    for line in open(os.path.expanduser("~/.hermes/.env")):
        if line.startswith("0G_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("0G_API_KEY not found in ~/.hermes/.env")


def run(key, label):
    job = JOBS[label]
    body = {"model": job["model"], "prompt": job["prompt"], "n": 1, "size": job["size"],
            "response_format": "url"}
    req = urllib.request.Request(API, data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {key}",
                                          "Content-Type": "application/json",
                                          "User-Agent": "Mozilla/5.0"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=300) as r:
        payload = json.loads(r.read())
    elapsed = round(time.time() - t0, 1)
    item = payload["data"][0]
    url = item.get("url")
    if url:
        data = urllib.request.urlopen(url, timeout=180).read()
    else:
        import base64
        data = base64.b64decode(item["b64_json"])
    if len(data) < 20000:
        raise SystemExit(f"{label}: suspiciously small payload ({len(data)} bytes)")
    path = os.path.join(OUT, f"plate-{label}.png")
    open(path, "wb").write(data)
    rec = dict(label=label, model=job["model"], size=job["size"], seconds=elapsed,
               bytes=len(data), cost_usd=item.get("cost", None), ts=int(t0))
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "runs.jsonl"), "a") as fh:
        fh.write(json.dumps(rec) + "\n")
    print("wrote", path, f"{len(data)/1024:.0f} KB", f"{elapsed}s")


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    key = load_key()
    for label in (sys.argv[1:] or list(JOBS)):
        run(key, label)
