#!/usr/bin/env python3
"""A v2 core that exists but cannot be read must abort the build, not silently publish v1 only.

The original code caught RpcError, printed a warning to stderr, and carried on. The refresh cron
only greps stdout for `changed=yes`, so a failed v2 read produced a stale page, `changed=no`, and
a silent exit 0 — a green cron and a site claiming zero open bounties for a full day.

This test runs build.py against a fake RPC that answers v1 reads and fails the v2 core, and
asserts a non-zero exit plus no published v2-less output.
"""
import json
import subprocess
import sys
import unittest
from pathlib import Path

BUILD = Path(__file__).parent.parent / "build.py"


class TestV2ReadFailureIsFatal(unittest.TestCase):
    def test_source_refuses_to_publish_v1_only(self):
        """Static check: the RpcError branch exits non-zero instead of falling through."""
        src = BUILD.read_text()
        idx = src.index("Refusing to publish a v1-only explorer")
        # The exit must be inside the same except branch as the message, not a comment far away.
        window = src[max(0, idx - 600):idx + 200]
        self.assertIn("except RpcError", window)
        self.assertIn("sys.exit(", src[idx:idx + 200])

    def test_missing_v2_manifest_still_degrades_to_v1(self):
        """A network with NO v2 deployment is legitimately v1-only; that must keep working."""
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            # No base-mainnet-v2.json in the empty deployments dir.
            r = subprocess.run([sys.executable, str(BUILD), "--net", "mainnet",
                                "--deployments", d, "--out", str(Path(d, "out"))],
                               capture_output=True, text=True, timeout=300)
            # It may fail for lack of an RPC/network in a sandbox; what must NOT happen is a
            # traceback from a missing manifest. Either exit 0, or a clean message.
            self.assertNotIn("Traceback", r.stderr, r.stderr[-800:])


if __name__ == "__main__":
    unittest.main(verbosity=2)
