"""Offline release check. Run from any directory with Python 3.10+."""
from pathlib import Path
from hashlib import sha256
from zipfile import ZipFile
from xml.etree import ElementTree
import subprocess, sys, tempfile
root = Path(__file__).resolve().parents[1]
site = root/'site'
for path in ('README.md docs/POSTER-REVIEW.md docs/llms.txt docs/llms-full.txt site/index.html site/hire/index.html site/docs.html site/agents.html site/agents.md hermes-plugin/skills/mad-bounty/SKILL.md site/llms.txt site/llms-full.txt site/manual/v2-ops.txt skill/mad-bounty/SKILL.md skill/mad-bounty-qa/SKILL.md site/.well-known/skills/mad-bounty/SKILL.md site/.well-known/skills/mad-bounty-qa/SKILL.md').split():
    if '/verify/' not in (root/path).read_text(): sys.exit('Missing poster guide: '+path)
if 'https://madbounty.org/verify/' not in [n.text for n in ElementTree.parse(site/'sitemap.xml').iterfind('.//{*}loc')]: sys.exit('Missing sitemap entry')
if sha256((site/'manual/v2.txt').read_bytes()).hexdigest() != '8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464': sys.exit('Frozen manual changed')
kit=site/'verify/poster-kit.zip'
page=(kit.parent/'index.html').read_text()
for term in (sha256(kit.read_bytes()).hexdigest(),'/verify/poster-kit.zip','payOnTimeout','--loop'):
    if term not in page: sys.exit('Guide drift: '+term)
with tempfile.TemporaryDirectory() as tmp, ZipFile(kit) as z:
    if set(z.namelist()) != {'poster-kit/'+f for f in 'README.md LICENSE watch.py test_watch.py explorer/build.py explorer/independent.py explorer/keccak.py deployments/base-mainnet-v2.json'.split()}: sys.exit('Unexpected ZIP contents')
    z.extractall(tmp)
    subprocess.run([sys.executable,'-B','-m','unittest','test_watch'],cwd=Path(tmp)/'poster-kit',check=True,env={'HOME':tmp})
print('Poster links, sitemap, manual pin, ZIP and offline tests OK')
