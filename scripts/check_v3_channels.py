#!/usr/bin/env python3
import json, hashlib
from pathlib import Path
root = Path(__file__).resolve().parents[1]
def load(path):
    return json.loads((root/path).read_text())
v = load('site/v3.json')
for key, folder in [('sdk','sdk'),('mcp','mcp'),('aiSdk','integrations/ai-sdk')]:
    package=load(folder+'/package.json')
    lock=load(folder+'/package-lock.json')
    version=package['version']
    assert version==lock['version']==v['clients'][key]['publishedLatest']
    if key!='sdk':
        assert package['dependencies']['@mad-bounty/sdk']==lock['packages']['node_modules/@mad-bounty/sdk']['version']==v['clients']['sdk']['publishedLatest']
version=v['clients']['mcp']['publishedLatest']
for path in ['mcp/server.json','mcpb/manifest.json','hermes-plugin/plugin.json']:
    assert load(path)['version']==version,path
assert '@mad-bounty/mcp@'+version in (root/'hermes-plugin/mcp.json').read_text()
for path in ['agent-card','agent-registration']:
    card=load('site/.well-known/'+path+'.json')
    assert 'v3Preview' not in card and v['deployments']['8453']['core'] in json.dumps(card['v3'])
for tool in v['clients']['v3Tools']:
    assert tool in (root/'mcp/src/v3Tools.ts').read_text(),tool
print('Client and channel checks passed')
