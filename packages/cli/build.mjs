// Bundles the CLI and analyzer into one file and ships the built UI beside it.
import fs from 'node:fs';
import { build } from 'esbuild';

const here = (p) => new URL(p, import.meta.url);
const pkg = JSON.parse(fs.readFileSync(here('package.json'), 'utf8'));
const ui = here('../ui/dist/');
if (!fs.existsSync(ui)) throw new Error('Build the UI first: npm run build -w @loomi/ui');

fs.rmSync(here('dist/'), { recursive: true, force: true });
await build({
  entryPoints: [here('src/index.ts').pathname].map(decodeURIComponent),
  outfile: decodeURIComponent(here('dist/index.js').pathname),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: Object.keys(pkg.dependencies),
  define: { __VERSION__: JSON.stringify(pkg.version) },
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'warning',
});
fs.cpSync(ui, here('dist/ui/'), { recursive: true });
fs.chmodSync(here('dist/index.js'), 0o755);
for (const name of ['README.md', 'LICENSE']) fs.copyFileSync(here(`../../${name}`), here(name)); // Shown on the npm page.

// The UI is bundled, so the licences of what is inside it have to travel along.
const lock = JSON.parse(fs.readFileSync(here('../../package-lock.json'), 'utf8')).packages;
const texts = new Map();
const collect = (name, from) => {
  let at = from;
  while (at && !lock[`${at}/node_modules/${name}`]) at = at.includes('/node_modules/') ? at.slice(0, at.lastIndexOf('/node_modules/')) : '';
  const key = `${at ? `${at}/` : ''}node_modules/${name}`;
  const entry = lock[key];
  if (!entry || entry.link || texts.has(key)) return;
  const folder = here(`../../${key}/`);
  const file = fs.existsSync(folder) && fs.readdirSync(folder).find((f) => /^licen[cs]e/i.test(f));
  texts.set(key, `${name} ${entry.version} (${entry.license})\n\n${file ? fs.readFileSync(new URL(file, folder), 'utf8').trim() : 'No licence file in the package.'}`);
  for (const next of Object.keys(entry.dependencies ?? {})) collect(next, key);
};
const buildOnly = /^(?:@types\/|@vitejs\/|@tailwindcss\/|vite$)/;
for (const name of Object.keys(lock['packages/ui'].devDependencies)) if (!buildOnly.test(name)) collect(name, 'packages/ui');
if (!texts.size) throw new Error('No licences were collected.');
fs.writeFileSync(here('dist/THIRD_PARTY_LICENSES.txt'), [...texts.values()].join(`\n\n${'-'.repeat(72)}\n\n`) + '\n');
