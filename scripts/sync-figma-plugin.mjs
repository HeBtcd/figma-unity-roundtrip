import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';

const source = join(import.meta.dirname, '../node_modules/figma-adapter/plugin');
const target = join(import.meta.dirname, '../FigmaPlugin');
const read = path => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const manifest = read(join(source, 'manifest.json'));
const { main, ui } = JSON.parse(manifest);
if (main !== 'code.js' || ui) throw Error('Plugin entry points changed. Review the standalone package.');
const code = read(join(source, main));
new Script(code, { filename: main });
if (!/<!doctype html>/i.test(code) || /__UI_(HTML|SCRIPT)__/.test(code)) {
  throw Error('Expected a complete plugin bundle with embedded UI.');
}

const check = process.argv.includes('--check');
if (!check) mkdirSync(target, { recursive: true });
for (const [name, data] of [['manifest.json', manifest], [main, code]]) {
  const path = join(target, name);
  if (!check) writeFileSync(path, data);
  else if (read(path) !== data) throw Error('Stale FigmaPlugin/' + name + '. Run npm run sync:plugin.');
}
console.log(check ? 'FigmaPlugin matches figma-adapter.' : 'Updated FigmaPlugin/manifest.json and code.js.');
