#!/usr/bin/env node
// hwdraw validate <spec.yaml>                      -> JSON {ok, errors[], warnings[]} on stdout, exit 1 if errors
// hwdraw render <spec.yaml> [-o out.svg] [--pdf] [--png]
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { parse } from '../src/spec.mjs';
import { layout } from '../src/layout.mjs';
import { renderSvg } from '../src/render.mjs';

const [cmd, file, ...rest] = process.argv.slice(2);
if (!['validate', 'render'].includes(cmd) || !file) {
  console.error('usage: hwdraw validate <spec.yaml>\n       hwdraw render <spec.yaml> [-o out.svg] [--pdf] [--png]');
  process.exit(2);
}
const { model, errors, warnings } = parse(readFileSync(file, 'utf8'));
if (cmd === 'validate' || errors.length) {
  console.log(JSON.stringify({ ok: !errors.length, errors, warnings }, null, 2));
  process.exit(errors.length ? 1 : 0);
}
if (warnings.length) console.error(JSON.stringify(warnings, null, 2));
const oi = rest.indexOf('-o');
const svgPath = oi >= 0 ? rest[oi + 1] : join(dirname(file), basename(file).replace(/\.ya?ml$/, '') + '.svg');
writeFileSync(svgPath, renderSvg(await layout(model), model));
const conv = (flag, args) => rest.includes(flag) && spawnSync('rsvg-convert', args, { stdio: 'inherit' });
conv('--pdf', ['-f', 'pdf', svgPath, '-o', svgPath.replace(/\.svg$/, '.pdf')]);
conv('--png', ['-w', '1600', svgPath, '-o', svgPath.replace(/\.svg$/, '.png')]);
console.log(svgPath);
