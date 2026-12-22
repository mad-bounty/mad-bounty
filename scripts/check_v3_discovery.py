#!/usr/bin/env python3
import json, hashlib
from pathlib import Path
root = Path(__file__).resolve().parents[1]
def load(path):
    return json.loads((root/path).read_text())
v = load('site/v3.json')
assert v['deployed'] is True and v['status']=='deployed-verified'
for chain, name in [('8453','base'),('84532','base-sepolia')]:
    record = load(f'deployments/{name}-v3.json')
    proof = load(f'deployments/{name}-v3-readback.json')
    assert proof['ok'] and not proof['failed'] and len(proof['checks'])>=42
    for key in ('core','token','feeRecipient','blockNumber','runtimeCodeHash','txHash'):
        assert v['deployments'][chain][key]==record[key], (chain,key)
for n,digest in enumerate(['eb789fafc19538986bbb3bfed4c1a5b1395b5aea07687b0fe72b366bf2018651','8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464'],1):
    assert hashlib.sha256((root/f'site/manual/v{n}.txt').read_bytes()).hexdigest()==digest
for name in ['README.md','docs/llms.txt','docs/llms-full.txt','site/agents.md','site/llms.txt','site/llms-full.txt','site/index.html','site/agents.html','site/docs.html','site/manual/v3-ops.txt','site/verify/index.html']:
    text=(root/name).read_text().lower()
    assert 'v3' in text and 'v3 is not deployed' not in text and 'preview-local-only' not in text,name
for skill in (root/'skill').glob('*/SKILL.md'):
    assert skill.read_bytes()==(root/'site/.well-known/skills'/skill.parent.name/'SKILL.md').read_bytes(),skill
assert (root/'skill/mad-bounty/SKILL.md').read_bytes()==(root/'hermes-plugin/skills/mad-bounty/SKILL.md').read_bytes()
print('Deployment, manual and skill checks passed')
