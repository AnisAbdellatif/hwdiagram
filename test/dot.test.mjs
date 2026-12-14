import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render } from '../src/index.mjs';

const spec = readFileSync(new URL('../examples/fsm.yaml', import.meta.url), 'utf8').replace(/^layout:.*$/m, '') + '\nlayout: {engine: dot, direction: down}\n';

test('fsm engine dot: curved transitions, self-loops as edges, groups as clusters', async () => {
  const { svg, errors } = await render(spec);
  assert.deepEqual(errors, []);
  const paths = svg.match(/<path d="M[^"]*C[^"]*"/g) ?? [];
  const { model } = await render(spec);
  assert.equal(paths.length, model.transitions.length);   // every transition, self-loops included, is one Bezier path
  assert.match(svg, /Frame Receive/);
  for (const v of svg.match(/-?\d+(\.\d+)?/g)) assert.ok(Number.isFinite(+v));
});

test('engine dot is rejected values-wise like other layout enums', async () => {
  const { errors } = await render('states: {A: {initial: true}}\nlayout: {engine: neato}\n');
  assert.equal(errors[0].code, 'bad-layout');
});
