import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(here, 'fixtures');
const tmpDir = path.join(here, '.tmp-tests');
fs.mkdirSync(tmpDir, { recursive: true });

// Bundle unit tests (no obsidian imports at top level of tested core modules)
await esbuild.build({
  entryPoints: [path.join(here, 'core-entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['node:*'],
  alias: { obsidian: path.join(here, 'mock-obsidian.ts') },
  outfile: path.join(tmpDir, 'core.cjs.mjs'),
});

// Bundle integration tests with obsidian shimmed to mock-obsidian.ts
await esbuild.build({
  entryPoints: [path.join(here, 'integration-entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['node:*'],
  alias: { obsidian: path.join(here, 'mock-obsidian.ts') },
  outfile: path.join(tmpDir, 'integration.mjs'),
});

const core = await import(path.join(tmpDir, 'core.cjs.mjs'));
core.runCoreTests(rootDir);
await core.runHeatmapTests();

const integration = await import(path.join(tmpDir, 'integration.mjs'));
await integration.runIntegrationTests(rootDir);

console.log('\n✅ ALL MEMOFLOW TESTS PASSED');
