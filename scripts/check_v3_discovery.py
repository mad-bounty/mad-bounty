"""Offline drift check for the protocol v3 preview discovery surface.

Run from any directory with Python 3.10+:  python3 scripts/check_v3_discovery.py
Exits non-zero on the first drift. Also runs scripts/check_v3_channels.py (site links,
sitemap, A2A metadata, plugin/MCPB pins, sink wording) and scripts/check_poster_docs.py.
"""
from hashlib import sha256
from pathlib import Path
import json, re, subprocess, sys

root = Path(__file__).resolve().parents[1]
site = root / 'site'
errors = []


def fail(msg):
    errors.append(msg)


def text(rel):
    p = root / rel
    if not p.is_file():
        fail('missing file: ' + rel)
        return ''
    return p.read_text(encoding='utf-8')


def norm(s):
    return s.lower().replace('-', ' ').replace('\u2014', ' ').replace('\u2013', ' ')


# Files that must carry the v3 preview with both entry links and the local-only disclaimer.
SURFACES = [
    'README.md',
    'docs/llms.txt',
    'docs/llms-full.txt',
    'site/llms.txt',
    'site/llms-full.txt',
    'site/index.html',
    'site/agents.html',
    'skill/mad-bounty/SKILL.md',
    'site/.well-known/skills/mad-bounty/SKILL.md',
    'site/manual/v3-ops.txt',
    'site/v3.json',
    'docs/v3/DISTRIBUTION.md',
]

REQUIRED_FILES = [
    'site/manual/v3-ops.txt',
    'site/v3.json',
    'docs/v3/DISTRIBUTION.md',
    'docs/V3-ARCHITECTURE.md',
    'docs/v3/ECONOMICS.md',
    'src/v3/MADBountyCoreV3.sol',
    'scripts/v3_payoffs.py',
]

for rel in REQUIRED_FILES:
    if not (root / rel).is_file():
        fail('missing required v3 file: ' + rel)

for rel in SURFACES:
    body = text(rel)
    if not body:
        continue
    n = norm(body)
    if '/manual/v3-ops.txt' not in body:
        fail(rel + ': missing link to /manual/v3-ops.txt')
    if '/v3.json' not in body:
        fail(rel + ': missing link to /v3.json')
    if 'local only' not in n:
        fail(rel + ': missing "local only" marker')
    if 'not deployed' not in n:
        fail(rel + ': missing "not deployed" marker')

# site/agents.md is guarded by tooling; if it mentions v3 it must carry the disclaimer too.
agents_md = text('site/agents.md')
if agents_md:
    if ('protocol v3' in norm(agents_md) or 'v3 preview' in norm(agents_md)) and not ('local only' in norm(agents_md) and 'not deployed' in norm(agents_md)):
        fail('site/agents.md: mentions v3 without local only / not deployed markers')
    if '/verify/' not in agents_md:
        fail('site/agents.md: lost the poster guide link')

# v3-specific files must not contain a deployment address.
ADDR = re.compile(r'0x[0-9a-fA-F]{40}')
for rel in ('site/manual/v3-ops.txt', 'site/v3.json', 'docs/v3/DISTRIBUTION.md'):
    body = text(rel)
    if ADDR.search(body):
        fail(rel + ': contains an address; v3 has no deployment addresses')
for rel in SURFACES:
    body = text(rel)
    if re.search(r'v3[^\n]{0,60}0x[0-9a-fA-F]{40}', body, re.I):
        fail(rel + ': looks like a v3 address claim')

# site/v3.json structure and references.
try:
    v3 = json.loads(text('site/v3.json'))
except Exception as e:  # noqa: BLE001
    fail('site/v3.json: invalid JSON: %s' % e)
    v3 = {}

if v3:
    if v3.get('deployed') is not False:
        fail('site/v3.json: deployed must be false')
    if v3.get('addresses') is not None:
        fail('site/v3.json: addresses must be null')
    if v3.get('status') != 'preview-local-only':
        fail('site/v3.json: status must be preview-local-only')
    if v3.get('fundsAccepted') is not False:
        fail('site/v3.json: fundsAccepted must be false')
    links = v3.get('links', {})
    if links.get('self') != 'https://madbounty.org/v3.json':
        fail('site/v3.json: links.self wrong')
    if links.get('manual') != 'https://madbounty.org/manual/v3-ops.txt':
        fail('site/v3.json: links.manual wrong')
    for key, url in links.items():
        if url.startswith('https://madbounty.org/'):
            p = site / url[len('https://madbounty.org/'):]
            if not (p.is_file() or (p / 'index.html').is_file()):
                fail('site/v3.json: links.%s points at missing site file %s' % (key, p))
        elif url.startswith('https://github.com/mad-bounty/mad-bounty/blob/main/'):
            p = root / url[len('https://github.com/mad-bounty/mad-bounty/blob/main/'):]
            if not p.is_file():
                fail('site/v3.json: links.%s points at missing repo file %s' % (key, p))
        else:
            fail('site/v3.json: links.%s is not a known reference: %s' % (key, url))
    modes = {m.get('id'): m for m in v3.get('modes', [])}
    if set(modes) != {'MAD', 'Verified'}:
        fail('site/v3.json: modes must be MAD and Verified')
    variants = {v.get('id') for v in modes.get('Verified', {}).get('variants', [])}
    if variants != {'VerifiedJudge', 'VerifiedRule'}:
        fail('site/v3.json: Verified variants must be VerifiedJudge and VerifiedRule')
    if sum(len(m.get('variants', [])) or 1 for m in modes.values()) != 3:
        fail('site/v3.json: the Mode enum has exactly three variants (MAD, VerifiedJudge, VerifiedRule)')
    if 'bilateral' not in modes.get('MAD', {}).get('kind', '') or 'not verification' not in modes.get('MAD', {}).get('kind', ''):
        fail('site/v3.json: MAD kind must be bilateral risk, not verification')
    vk = modes.get('Verified', {}).get('kind', '')
    if 'subjective' not in vk or 'not bilateral' not in vk:
        fail('site/v3.json: Verified kind must call the named judge subjective, not bilateral')
    if 'bilateral' in modes.get('Verified', {}).get('variants', [{}])[0].get('reviewer', ''):
        fail('site/v3.json: named-judge variant must not be described as bilateral')
    silence = v3.get('rules', {}).get('silence', '')
    if 'R - f + D' not in silence or 'worker' not in silence or 'caller' not in silence:
        fail('site/v3.json: rules.silence must pay the worker R - f + D and send the tip T to the caller')
    if re.search(r'R\s*[-−–—]\s*f\s*\+\s*T\s*\+\s*D', json.dumps(v3)):
        fail('site/v3.json: MAD silence double-counts T in the worker payout')
    vr = json.dumps(modes.get('Verified', {}).get('variants', [])).lower()
    if 'keccak256(body)' not in vr or 'never the raw body' not in vr:
        fail('site/v3.json: VerifiedRule must state keccak256(body) == ruleCommitment, not the raw body')
    rules = json.dumps(v3.get('rules', {})).lower()
    for token in ('floor(r / 20)', 'termshash', 'round', '5%', 'pull credits', '3 revisions', '24h-30d'):
        if token not in rules:
            fail('site/v3.json: rules missing %r' % token)
    live = v3.get('liveUnchanged', {})
    if set(live.get('versions', [])) != {'v1', 'v2'}:
        fail('site/v3.json: liveUnchanged.versions must be v1 and v2')
    if live.get('packages', {}).get('@mad-bounty/mcp') != '3.0.0':
        fail('site/v3.json: live package version drifted')

# v3 ops manual and the architecture must describe the corrected rules and basis.
ops = text('site/manual/v3-ops.txt')
for token in ('MAD mode', 'Verified mode', 'Named judge', 'Deterministic rule', 'UNRESOLVED',
              '5% of R', 'termsHash', 'expected round', 'pull credits', '3 revisions',
              '24h-30d', '30d', 'NOT as verified work', 'no fee', 'sink R', 'keccak256(body)'):
    if token not in ops:
        fail('site/manual/v3-ops.txt: missing %r' % token)
for token in ('not bilateral', 'subjective adjudication', 'never the raw body',
              'two assurance paths', 'three mode variants'):
    if token not in norm(ops):
        fail('site/manual/v3-ops.txt: missing %r' % token)
if 'r - f + d' not in ops.lower():
    fail('site/manual/v3-ops.txt: missing the MAD silence payout \'R - f + D\'')
arch = text('docs/V3-ARCHITECTURE.md')
for token in ('three variants', 'two assurance paths', 'not bilateral', 'keccak256(body)',
              'never the raw body', 'R-f+D'):
    if token not in arch:
        fail('docs/V3-ARCHITECTURE.md: missing %r' % token)
if re.search(r'R\s*[-−–—]\s*f\s*\+\s*T\s*\+\s*D', arch + ops):
    fail('v3 docs: MAD silence double-counts T in the worker payout (worker gets R-f+D; T goes to caller)')
if re.search(r'\bbody\b\s*(?:itself\s*)?(?:equal\s+to|equals?|==|=)\s*(?:the\s+)?`?ruleCommitment', arch + ops):
    fail('v3 docs: objective rule stated as raw body == ruleCommitment; compare keccak256(body)')

# Live v1/v2 surface must be intact.
LIVE = ['README.md', 'docs/llms.txt', 'docs/llms-full.txt', 'site/llms.txt',
        'site/llms-full.txt', 'site/agents.md', 'site/agents.html',
        'skill/mad-bounty/SKILL.md', 'site/.well-known/skills/mad-bounty/SKILL.md']
V1 = '0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850'
V2 = '0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b'
for rel in LIVE:
    body = text(rel)
    if V1 not in body:
        fail(rel + ': lost v1 core address')
    if V2 not in body:
        fail(rel + ': lost v2 core address')
    if rel not in ('site/index.html', 'site/agents.html') and '3.0.0' not in body:
        fail(rel + ': lost the 3.0.0 package version')
    if '/verify/' not in body:
        fail(rel + ': lost the /verify/ poster guide link')
    if rel != 'docs/llms.txt' and '/manual/v2-ops.txt' not in body:
        fail(rel + ': lost the /manual/v2-ops.txt link')

for rel in ('README.md', 'docs/llms.txt', 'docs/llms-full.txt', 'site/llms.txt', 'site/llms-full.txt'):
    if 'manual/v2.txt' not in text(rel):
        fail(rel + ': lost the frozen v2 manual reference')

for pkg in ('mcp/package.json', 'sdk/package.json'):
    data = json.loads((root / pkg).read_text())
    if data.get('version') != '3.0.0':
        fail('%s: version is not 3.0.0 (%s)' % (pkg, data.get('version')))

pins = {
    'site/manual/v1.txt': 'eb789fafc19538986bbb3bfed4c1a5b1395b5aea07687b0fe72b366bf2018651',
    'site/manual/v2.txt': '8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464',
}
for rel, digest in pins.items():
    p = root / rel
    if not p.is_file() or sha256(p.read_bytes()).hexdigest() != digest:
        fail('frozen manual changed: ' + rel)
if not (site / 'manual/v2-ops.txt').is_file():
    fail('missing site/manual/v2-ops.txt')

if text('docs/llms-full.txt') != text('site/llms-full.txt'):
    fail('docs/llms-full.txt and site/llms-full.txt differ')

# Channel inventory must cover the named channels.
dist = text('docs/v3/DISTRIBUTION.md').lower()
for channel in ('cli', 'a2a', 'registry', 'plugin', 'docs', 'explorer'):
    if channel not in dist:
        fail('docs/v3/DISTRIBUTION.md: missing channel %r' % channel)

# Channel-level drift (links, A2A metadata, plugin/MCPB pins, sink wording) lives in its own
# checker so it can be run alone: python3 scripts/check_v3_channels.py
_r = subprocess.run([sys.executable, str(root / 'scripts/check_v3_channels.py')],
                    capture_output=True, text=True)
if _r.returncode != 0:
    print(_r.stdout.strip() or _r.stderr.strip())
    sys.exit(1)

if errors:
    print('v3 discovery drift:')
    for e in errors:
        print(' - ' + e)
    sys.exit(1)

# The existing poster-docs check must still pass.
r = subprocess.run([sys.executable, str(root / 'scripts/check_poster_docs.py')],
                   capture_output=True, text=True)
if r.returncode != 0:
    print('check_poster_docs.py failed:\n' + r.stdout + r.stderr)
    sys.exit(1)

# Self-test: the v3 descriptor must say it is not deployed and carries no addresses.
v3 = json.loads(text('site/v3.json'))
if v3.get('deployed') is not False or v3.get('addresses') is not None:
    print('v3 preview discovery drift: v3.json claims a deployment')
    sys.exit(1)

print('v3 preview discovery OK (%d surfaces)' % len(SURFACES))
print(r.stdout.strip().splitlines()[-1])
