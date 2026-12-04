# Phase A baseline (12-04)

  forge_root: 287 passed, 0 failed
  forge_periphery: 210 passed, 0 failed
  core_bytes: 24495
  core_headroom: 81
  sepolia_runtime_len: 24495
  sepolia_runtime_sha256_prefix: 51d46c440ee001d1
  sdk: 81 passed, 0 failed
  mcp: 26 passed, 0 failed
  ai_sdk: 50 passed, 0 failed
  app: 151 passed, 0 failed
  explorer_pytest: 13 passed

## Notes
- forge 1.5.1-stable
- Sepolia core 0xc03662004763e3b3Beaf2592aA679141C0aD566B runtime sha256[:16] = 51d46c440ee001d1 (24,495 B)
- This receipt is the reference for the Phase F gate: core must be byte-identical (same length + same prefix)
- All suites 0 failures
