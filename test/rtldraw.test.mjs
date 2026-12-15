import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/spec.mjs';
import { layout } from '../src/layout.mjs';
import { renderSvg } from '../src/render.mjs';

const ex = readFileSync(new URL('../examples/gain_control.yaml', import.meta.url), 'utf8');

test('example parses clean and renders svg', async () => {
  const { model, errors } = parse(ex);
  assert.deepEqual(errors, []);
  const svg = renderSvg(await layout(model), model);
  assert.match(svg, /^<svg /);
  assert.match(svg, /gain_factor/);
});

test('unknown port error lists valid ports', () => {
  const { errors } = parse(ex.replace('s2p.smp_data -> mul.a', 's2p.nope -> mul.a'));
  const e = errors.find((x) => x.code === 'unknown-port');
  assert.ok(e && e.valid?.length);
});

test('unknown block and bad yaml are reported', () => {
  assert.ok(parse(ex.replace('gf.q ->', 'xx.q ->')).errors.some((x) => x.code === 'unknown-block'));
  assert.ok(parse('a: [').errors.some((x) => x.code === 'yaml'));
});
