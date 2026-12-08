import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, loadConfigFromFile } from 'vite';
import { expect, it } from 'vitest';

it('S11-g1 changes the precached shell revision when only the served headers change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'headers-precache-'));
  try {
    const publicDir = join(root, 'public');
    mkdirSync(publicDir);
    writeFileSync(join(root, 'index.html'),
      '<!doctype html><html><head></head><body><script type="module" src="/main.js"></script></body></html>');
    writeFileSync(join(root, 'main.js'), 'document.body.append("Shell");');
    const SCRIPT_SRC = "script-src 'self' https://static.cloudflareinsights.com";
    const buildWithHeaders = async (permissions: string, csp = SCRIPT_SRC) => {
      writeFileSync(join(publicDir, '_headers'),
        `/*\n  Content-Security-Policy: ${csp}\n  Permissions-Policy: ${permissions}\n`);
      const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' },
        fileURLToPath(new URL('../vite.config.ts', import.meta.url)));
      if (!loaded) throw new Error('App Vite config could not be loaded');
      await build({
        ...loaded.config,
        // The fixture has no React entry or lazy app dialogs to inspect.
        plugins: loaded.config.plugins?.filter((plugin) =>
          !plugin || !('name' in plugin) || plugin.name !== 'lazy-texts-stay-lazy'),
        root,
        configFile: false,
        logLevel: 'error',
      });
      const html = readFileSync(join(root, 'dist', 'index.html'), 'utf8');
      const sw = readFileSync(join(root, 'dist', 'sw.js'), 'utf8');
      const revision = sw.match(/["']?\burl["']?\s*:\s*"index\.html",\s*["']?revision["']?\s*:\s*"([a-f0-9]+)"/)?.[1];
      expect(revision).toBeDefined();
      expect(sw).not.toMatch(/["']?\burl["']?\s*:\s*"_headers"/);
      return { html, revision, sw };
    };

    const before = await buildWithHeaders('geolocation=(self)');
    const rebuilt = await buildWithHeaders('geolocation=(self)');
    expect(rebuilt.revision).toBe(before.revision);

    const after = await buildWithHeaders('geolocation=()');
    expect(after.revision).not.toBe(before.revision);
    expect(after.sw).not.toBe(before.sw);
    expect(after.html).not.toBe(before.html);

    const cspOnly = await buildWithHeaders('geolocation=(self)', `${SCRIPT_SRC}; img-src 'self'`);
    expect(cspOnly.revision).not.toBe(before.revision);
    expect(cspOnly.sw).not.toBe(before.sw);
    expect(cspOnly.html).not.toBe(before.html);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
