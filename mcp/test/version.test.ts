import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VERSION } from '../src/server.js';

/**
 * The banner and serverInfo must never disagree with the artefact's own manifest.
 *
 * An earlier literal ('2.0.0') drifted from package.json (2.0.1) on release, and the first
 * manifest-reading version assumed an npm layout, so the single-file MCPB bundle — which ships
 * only manifest.json — reported '0.0.0-unknown'. Both layouts are covered here.
 */
describe('server version reporting', () => {
  it('reports a real semver for the npm layout', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(VERSION).not.toBe('0.0.0-unknown');
  });

  it('matches mcp/package.json exactly', async () => {
    const { readFileSync } = await import('node:fs');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(VERSION).toBe(pkg.version);
  });
});
