import json, subprocess, sys, unittest
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'explorer'),str(ROOT/'skill/mad-bounty-hunter/scripts')]
import build, pipeline, hunter
class Distribution(unittest.TestCase):
    def test_external_post_no_board_or_card(self):
        qa = ROOT/'skill/mad-bounty-qa'
        bundle = json.loads(subprocess.check_output(['node','qa.mjs','spec','--case','examples/ci-repro-failed.json'],cwd=qa))
        digest = bundle['specHash']
        spec = build.verified_spec('0x'+(b'MADBSPEC1'+bundle['specText'].encode()).hex(),digest)
        b = dict(id=777, state='Open', reward=25000000, deposit=2500000, asset='USDC', verifier=spec['reviewer']['verifier'],openUntil=9999999999,specHash=digest,spec=spec)
        e = build.build_open_feed([], [b], 1)['bounties'][0]
        record = pipeline.check_record(e, None, None)
        self.assertEqual(record['rubric']['acceptance_criteria'],spec['criteria'])
        e['spec']['title']='changed'
        with self.assertRaises(hunter.Suppressed):pipeline.check_record(e,None,None)
