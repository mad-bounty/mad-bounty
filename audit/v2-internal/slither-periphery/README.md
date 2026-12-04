# Slither pass over periphery/src/v2

`slither .` at the repo root does **not** see `periphery/src/v2/*` (the root profile's `src = "src"` and
nothing under `src/` imports the adapters), so a single run reports 44 results and zero adapter findings.
This is the scratch project that does cover them:

    mkdir -p /tmp/sp/src/v2 /tmp/sp/periphery/src/v2
    cp ~/projects/mad-bounty/src/v2/*.sol /tmp/sp/src/v2/
    cp ~/projects/mad-bounty/periphery/src/v2/*.sol /tmp/sp/periphery/src/v2/
    ln -s ~/projects/mad-bounty/lib /tmp/sp/lib
    cp audit/v2-internal/slither-periphery/foundry.toml /tmp/sp/
    cd /tmp/sp && PATH=$PATH:$HOME/.foundry/bin ~/projects/eth-vuln-scanner/.venv/bin/slither . --filter-paths 'lib/'
    # → 57 results, 29 contracts (includes the core, which the adapters import)

`foundry.toml` here is `src = "periphery/src"` with the OZ remapping; relative imports
(`../../../src/v2/...`) keep working because the directory layout is preserved.
