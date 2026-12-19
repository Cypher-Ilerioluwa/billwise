#!/usr/bin/env node
// Usage: npm run release -- 0.3.0      (omit the version to just re-sync the precache list)
// Keeps every place that carries the build number in sync so devices can detect and apply the update:
//   js/version.js, version.json, service-worker.js (BUILD + PRECACHE), package.json, js/config(.example).js APP_VERSION
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(root, p), 'utf8');
const write = (p, s) => writeFileSync(join(root, p), s);
const current = /APP_BUILD = '([^']+)'/.exec(read('js/version.js'))[1];
const next = process.argv[2] || current;
if (!/^\d+\.\d+\.\d+$/.test(next)) { console.error(`Version must look like 1.2.3 (got "${next}")`); process.exit(1); }

const list = (dir, ext) => readdirSync(join(root, dir)).filter(f => f.endsWith(ext)).sort().map(f => `./${dir}/${f}`);
const precache = [
  './', './index.html', './about.html', './manifest.webmanifest',
  ...list('css', '.css'), ...list('js', '.js').filter(f => !f.endsWith('config.example.js')),
  ...list('assets/icons', '.png'), ...list('assets/icons', '.svg'),
].filter(p => p === './' || existsSync(join(root, p)));

write('js/version.js', read('js/version.js').replace(/APP_BUILD = '[^']+'/, `APP_BUILD = '${next}'`));
write('version.json', JSON.stringify({ version: next, released: new Date().toISOString().slice(0, 10) }, null, 2) + '\n');
let sw = read('service-worker.js').replace(/const BUILD = '[^']+'/, `const BUILD = '${next}'`);
sw = sw.replace(/\/\*PRECACHE:START\*\/[\s\S]*?\/\*PRECACHE:END\*\//,
  `/*PRECACHE:START*/\nconst PRECACHE = [\n${precache.map(p => `  '${p}'`).join(',\n')},\n];\n/*PRECACHE:END*/`);
write('service-worker.js', sw);
write('package.json', read('package.json').replace(/"version": "[^"]+"/, `"version": "${next}"`));
for (const f of ['js/config.js', 'js/config.example.js']) {
  if (existsSync(join(root, f))) write(f, read(f).replace(/APP_VERSION = '[^']+'/, `APP_VERSION = '${next}'`));
}
console.log(`BillWise build ${current} -> ${next}\nPrecached ${precache.length} files.\nDeploy the whole folder; open devices will offer the update automatically.`);
