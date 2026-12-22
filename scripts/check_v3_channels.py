"""Offline drift check for the v3 preview channels: site links, sitemap, A2A metadata and
endpoint, plugin/MCPB install metadata, and the sink-vs-burn wording.

Run from any directory with Python 3.10+:  python3 scripts/check_v3_channels.py
Also invoked by scripts/check_v3_discovery.py. Exits non-zero on the first drift.
"""
from pathlib import Path
import json, re, sys
from xml.etree import ElementTree

root = Path(__file__).resolve().parents[1]
site = root / 'site'
errors = []
ADDR = re.compile(r'0x[0-9a-fA-F]{40}')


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


# --- preview links across the public site surfaces -------------------------------
try:
    locs = [n.text for n in ElementTree.parse(site / 'sitemap.xml').iterfind('.//{*}loc')]
except Exception as e:  # noqa: BLE001
    fail('site/sitemap.xml: cannot parse: %s' % e)
    locs = []
for url in ('https://madbounty.org/v3.json', 'https://madbounty.org/manual/v3-ops.txt'):
    if url not in locs:
        fail('site/sitemap.xml: missing %s' % url)
for rel in ('site/docs.html', 'site/404.html'):
    body = text(rel)
    for href in ('/v3.json', '/manual/v3-ops.txt'):
        if href not in body:
            fail(rel + ': missing preview link ' + href)
for rel in ('site/docs.html', 'site/404.html'):
    body = text(rel)
    if 'local only' not in norm(body) or 'not deployed' not in norm(body):
        fail(rel + ': preview block without local only / not deployed markers')
# docs.html must keep the v3 block after the live content, not before it.
docs_html = text('site/docs.html')
if docs_html.find('id="v3-preview"') < docs_html.find('id="reputation"'):
    fail('site/docs.html: v3 preview must stay below the live v2 sections')

# --- A2A metadata and endpoint ---------------------------------------------------
for rel in ('site/.well-known/agent-card.json', 'site/.well-known/agent-registration.json'):
    try:
        card = json.loads(text(rel))
    except Exception as e:  # noqa: BLE001
        fail('%s: invalid JSON: %s' % (rel, e))
        continue
    p = card.get('v3Preview')
    if not isinstance(p, dict):
        fail(rel + ': missing v3Preview pointer')
        continue
    if p.get('status') != 'preview-local-only' or p.get('deployed') is not False or p.get('claimable') is not False:
        fail(rel + ': v3Preview must be preview-local-only, deployed false, claimable false')
    if p.get('statusUrl') != 'https://madbounty.org/v3.json' or p.get('manual') != 'https://madbounty.org/manual/v3-ops.txt':
        fail(rel + ': v3Preview links wrong')
    if ADDR.search(json.dumps(p)):
        fail(rel + ': v3Preview must not carry an address')
    # no v3 endpoint or contract sneaks into the live services/endpoints/contracts lists
    blob = json.dumps({k: v for k, v in card.items() if k != 'v3Preview'}).lower()
    if 'v3' in blob and ('v3.json' not in blob or 'manual/v3-ops.txt' not in blob):
        fail(rel + ': v3 appears outside v3Preview without the preview links')
    for section in ('services', 'endpoints', 'contracts'):
        if 'v3' in json.dumps(card.get(section, {})).lower():
            fail('%s: v3 listed in live %s' % (rel, section))

a2a = text('functions/a2a.js')
if 'V3_PREVIEW' not in a2a or 'V3_OPS' not in a2a:
    fail('functions/a2a.js: missing v3 preview constants')
else:
    answer = a2a.find('async function answer(')
    v3_branch = a2a.find('protocol v3', answer)
    listing = a2a.find('if (/open|list|bount|claim|work|job|task/.test(t))', answer)
    if v3_branch == -1 or listing == -1 or v3_branch > listing:
        fail('functions/a2a.js: v3 answer must come before the live listing branch')
    load = a2a.find('const d = await loadData(origin);', answer)
    if load == -1 or not (answer < v3_branch < load < listing):
        fail('functions/a2a.js: v3 branch must answer before the live feed is read')
    for token in ('preview-local-only', 'claimable: false', 'deployed: false', 'addresses: null'):
        if token not in a2a:
            fail('functions/a2a.js: v3 reply missing %r' % token)

# --- plugin / MCPB / install metadata vs released 3.0.0 ---------------------------
mcp_pkg = json.loads(text('mcp/package.json'))
mcp_ver = mcp_pkg.get('version')
mcpb = json.loads(text('mcpb/manifest.json'))
if mcpb.get('version') != mcp_ver:
    fail('mcpb/manifest.json: version %s != mcp/package.json %s' % (mcpb.get('version'), mcp_ver))
plugin = json.loads(text('hermes-plugin/plugin.json'))
if plugin.get('version') != mcp_ver:
    fail('hermes-plugin/plugin.json: version %s != %s' % (plugin.get('version'), mcp_ver))
desc = plugin.get('description', '')
if '14-tool' in desc or '14 tool' in desc:
    fail('hermes-plugin/plugin.json: stale 14-tool description')
if '26-tool' not in desc:
    fail('hermes-plugin/plugin.json: description must say 26-tool')
if '@mad-bounty/mcp@' + mcp_ver not in desc:
    fail('hermes-plugin/plugin.json: description pin is not @mad-bounty/mcp@%s' % mcp_ver)
mcp_json = json.loads(text('hermes-plugin/mcp.json'))
args = mcp_json['mcpServers']['madbounty']['args']
if ('@mad-bounty/mcp@' + mcp_ver) not in args:
    fail('hermes-plugin/mcp.json: pin is not @mad-bounty/mcp@%s' % mcp_ver)
if '@mad-bounty/mcp@' + mcp_ver not in text('hermes-plugin/README.md'):
    fail('hermes-plugin/README.md: pin is not @mad-bounty/mcp@%s' % mcp_ver)
if text('hermes-plugin/skills/mad-bounty/SKILL.md') != text('skill/mad-bounty/SKILL.md'):
    fail('hermes-plugin/skills/mad-bounty/SKILL.md: drifted from skill/mad-bounty/SKILL.md')
for rel in ('mcpb/manifest.json', 'hermes-plugin/plugin.json', 'hermes-plugin/README.md'):
    if 'v3' in text(rel).lower():
        # a v3 mention is allowed only as the preview disclaimer with both links
        body = text(rel)
        if 'local preview' not in norm(body) and 'preview only' not in norm(body):
            fail(rel + ': mentions v3 without the preview-only disclaimer')
if 'v3' in json.dumps(mcpb.get('server', {})).lower() or 'v3' in json.dumps(mcpb.get('long_description', '')).lower():
    if 'preview' not in json.dumps(mcpb).lower():
        fail('mcpb/manifest.json: v3 mentioned without preview disclaimer')

# --- obsolete wording removed: one escrow has three entry modes, value is sunk -----
arch = text('docs/V3-ARCHITECTURE.md')
ops_manual = text('site/manual/v3-ops.txt')
if 'one escrow, two modes' in norm(arch) or 'one escrow, two modes' in norm(ops_manual):
    fail('v3 docs still say "one escrow, two modes"')
for token in ('VerifiedJudge', 'VerifiedRule', 'sink', 'not a supply burn', 'dead-address'):
    if token.lower() not in arch.lower():
        fail('docs/V3-ARCHITECTURE.md: missing %r' % token)
for token in ('VerifiedJudge', 'VerifiedRule', 'NOT a supply burn', 'sunkOf', 'TimeoutPaidWorker', 'Unresolved'):
    if token not in ops_manual:
        fail('site/manual/v3-ops.txt: missing %r' % token)
if 'destroy' in ops_manual.lower() and 'WHAT "DESTROY" MEANS' not in ops_manual:
    fail('site/manual/v3-ops.txt: uses "destroy" without the sink explanation')
if 'sink' not in json.dumps(json.loads(text('site/v3.json'))).lower():
    fail('site/v3.json: missing sink rule')
if 'two modes' in json.dumps(json.loads(text('site/v3.json'))).lower():
    fail('site/v3.json: still says two modes')
# agents.md is not a v3 surface; the inventory must not claim it links the preview.
dist_text = text('docs/v3/DISTRIBUTION.md')
for line in dist_text.splitlines():
    if 'site/agents.md' in line and ('links from' in line or '/v3.json' in line or 'manual/v3-ops.txt' in line):
        fail('docs/v3/DISTRIBUTION.md: claims site/agents.md links the v3 preview')
        break
if '/v3.json' in text('site/agents.md'):
    fail('site/agents.md: unexpected v3 link (not this lane; remove from the inventory instead)')


# --- payout and verification basis: the corrected statements, guarded ---------------
# MAD silence pays the worker R-f+D; the tip T goes to the caller. Writing T inside the
# worker payout (R-f+T+D) double-counts the tip that _payAccepted never pays the worker.
SURFACES = [
    'docs/V3-ARCHITECTURE.md',
    'site/manual/v3-ops.txt',
    'site/v3.json',
    'README.md',
    'docs/llms.txt',
    'docs/llms-full.txt',
    'site/llms.txt',
    'site/llms-full.txt',
    'site/agents.html',
    'site/docs.html',
    'skill/mad-bounty/SKILL.md',
    'site/.well-known/skills/mad-bounty/SKILL.md',
    'hermes-plugin/skills/mad-bounty/SKILL.md',
    'docs/v3/DISTRIBUTION.md',
]
PAYOUT_BUG = re.compile(r'R\s*[-−–—]\s*f\s*\+\s*T\s*\+\s*D', re.I)
RAW_BODY = re.compile(r'\bbody\b\s*(?:itself\s*)?(?:equal\s+to|equals?|==|=)\s*(?:the\s+)?(?:poster\'?s\s+)?`?ruleCommitment', re.I)
# Self-test: the guards catch the two wrong statements and accept the correct ones.
# Explicit checks (not assert) so python -O cannot skip them.
if not (PAYOUT_BUG.search('pays the worker R-f+T+D') and PAYOUT_BUG.search('R - f + T + D')):
    fail('check self-test: payout guard did not catch R-f+T+D')
if PAYOUT_BUG.search('pays the worker R-f+D; the tip T goes to the caller'):
    fail('check self-test: payout guard rejected the correct R-f+D statement')
if not (RAW_BODY.search('an inline body equal to ruleCommitment settles') and RAW_BODY.search('the body == ruleCommitment')):
    fail('check self-test: basis guard did not catch raw body == ruleCommitment')
if RAW_BODY.search('keccak256(body) == ruleCommitment') or RAW_BODY.search('keccak256(body) = ruleCommitment'):
    fail('check self-test: basis guard rejected the correct keccak256(body) statement')
for rel in SURFACES:
    body = text(rel)
    if not body:
        continue
    n = norm(body)
    if PAYOUT_BUG.search(body):
        fail(rel + ': wrong payout: MAD silence pays the worker R-f+D; the tip T goes to the caller (never R-f+T+D)')
    if RAW_BODY.search(body):
        fail(rel + ': wrong basis: the rule compares keccak256(body) with ruleCommitment, never the raw body')
    for line in body.splitlines():
        low = line.lower()
        if 'bilateral' in low and 'judge' in low and 'not bilateral' not in low:
            fail(rel + ': named judge called bilateral; it is subjective adjudication, not bilateral')
    for token in ('VerifiedJudge', 'VerifiedRule'):
        if token not in body:
            fail(rel + ': missing %r' % token)
    if 'two modes' in n:
        fail(rel + ': older "two modes" wording; there are three Mode variants')
    if 'keccak256(body)' not in body:
        fail(rel + ': missing keccak256(body) objective-rule statement')
for rel in ('docs/V3-ARCHITECTURE.md', 'site/manual/v3-ops.txt', 'README.md',
            'docs/llms.txt', 'docs/llms-full.txt', 'site/agents.html', 'site/docs.html',
            'skill/mad-bounty/SKILL.md', 'docs/v3/DISTRIBUTION.md'):
    n = norm(text(rel))
    if 'two assurance paths' not in n and 'two kinds of assurance' not in n:
        fail(rel + ': missing the two assurance paths framing')
# The exact MAD silence payout, stated where the flow is described.
for rel, token in (('docs/V3-ARCHITECTURE.md', 'R-f+D'),
                   ('site/manual/v3-ops.txt', 'R - f + D'),
                   ('README.md', 'R-f+D'),
                   ('docs/llms-full.txt', 'R - f + D')):
    if token not in text(rel):
        fail(rel + ': missing the MAD silence payout %r' % token)
v3doc = json.loads(text('site/v3.json'))
if 'R - f + D' not in v3doc.get('rules', {}).get('silence', '') or 'caller' not in v3doc.get('rules', {}).get('silence', ''):
    fail('site/v3.json: rules.silence must pay the worker R - f + D and send the tip T to the caller')
# The named judge is subjective; only VerifiedRule is objective verification.
if 'not bilateral' not in norm(v3doc.get('modes', [{}, {}])[1].get('kind', '')):
    fail('site/v3.json: Verified kind must say the named judge is not bilateral (subjective)')


# --- QA disclosures: silence tip, UI claims, local browser walkthrough ---------------
# Worker gets R - f + D; the tip T is paid once to whoever calls the close, including
# when the worker is the caller. "not to the worker" is wrong in that case.
TIP_BUG = re.compile(r'\bnot to the worker\b|\bnever to the worker\b', re.I)
if not TIP_BUG.search('the tip T goes to whoever calls expireReview, not to the worker'):
    fail('check self-test: tip guard did not catch "not to the worker"')
if TIP_BUG.search('the tip T is paid once to the caller, including when the worker is the caller'):
    fail('check self-test: tip guard rejected the correct caller statement')
for rel in ('site/v3.json', 'site/manual/v3-ops.txt', 'app/src/ui/pages/V3.tsx', 'docs/v3/LOCAL.md'):
    body = text(rel)
    if body and TIP_BUG.search(body):
        fail(rel + ': says the tip is not paid to the worker; T goes once to the caller even when the worker is the caller')
v3sil = v3doc.get('rules', {}).get('silence', '')
for token in ('R - f + D', 'once', 'worker is the caller', 'caller'):
    if token not in v3sil:
        fail('site/v3.json: rules.silence missing %r' % token)
if 'including when the worker is the caller' not in v3doc.get('rules', {}).get('tip', ''):
    fail('site/v3.json: rules.tip must say the tip is paid once, including when the worker is the caller')
manual = text('site/manual/v3-ops.txt')
if manual.count('including when the worker is the caller') < 2:
    fail('site/manual/v3-ops.txt: tip statements must say "including when the worker is the caller"')
if 'paid once' not in manual:
    fail('site/manual/v3-ops.txt: tip is not stated as paid once')

# The UI outcomes list: named judge is subjective (not bilateral, not objective), the
# tip goes once to the caller even if that is the worker, and the missing-items
# paragraph names the actual unpublished local sources instead of denying they exist.
ui = text('app/src/ui/pages/V3.tsx')
u = ui.lower()
if 'Nothing is signed or sent by the page' in text('docs/v3/LOCAL.md') or 'actions produce unsigned plans only' in text('docs/v3/LOCAL.md'):
    fail('docs/v3/LOCAL.md: claims the page only produces unsigned plans; local wallet sends are optional and confirmed')
for token in ('subjective adjudication', 'named judge', 'not bilateral', 'tip t goes once', 'even if that is the worker',
              'no public v3', 'unpublished', 'sdk source', 'mcp tools', 'ai sdk tools', 'replay cli'):
    if token not in u:
        fail('app/src/ui/pages/V3.tsx: missing disclosure %r' % token)
if 'No v3 SDK package, MCP tool, CLI command' in ui:
    fail('app/src/ui/pages/V3.tsx: still denies the unpublished local v3 SDK/MCP/AI SDK/CLI sources')

# Local browser walkthrough: successful check first, loopback-bound static server,
# unsigned export distinguished from optional confirmed injected-wallet test sends.
local = text('docs/v3/LOCAL.md')
log = local.lower()
first_anvil = local.find('anvil --host')
check_ready = local.find('successful local check')
if check_ready == -1 or first_anvil == -1 or check_ready > first_anvil:
    fail('docs/v3/LOCAL.md: browser walkthrough must require a successful local check before starting Anvil')
if 'http.server 8000 --bind 127.0.0.1' not in local:
    fail('docs/v3/LOCAL.md: static server must bind loopback (--bind 127.0.0.1)')
if 'http://localhost:8000' in local:
    fail('docs/v3/LOCAL.md: preview URL should use the loopback address 127.0.0.1')
for token in ('unsigned export', 'injected', 'confirm', 'disposable', 'test accounts'):
    if token not in log:
        fail('docs/v3/LOCAL.md: missing local-send disclosure %r' % token)


if errors:
    print('v3 channel drift:')
    for e in errors:
        print(' - ' + e)
    sys.exit(1)
print('v3 channels OK (links, sitemap, A2A, plugin/MCPB pins, sink wording)')
