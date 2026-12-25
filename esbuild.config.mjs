import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const prod = process.argv.includes('production');
const outdir = path.resolve('dist');

const common = {
  bundle: true,
  external: ['obsidian', 'electron'],
  format: 'cjs',
  platform: 'node',
  target: 'es2022',
  sourcemap: prod ? false : 'inline',
  logLevel: 'info',
};

await esbuild.build({
  ...common,
  entryPoints: ['src/main.ts'],
  outfile: path.join(outdir, 'main.js'),
  minify: prod,
});

fs.mkdirSync(outdir, { recursive: true });
fs.copyFileSync('manifest.json', path.join(outdir, 'manifest.json'));
fs.copyFileSync('styles.css', path.join(outdir, 'styles.css'));
