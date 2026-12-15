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

import { sampleCurve, edgeCrossings, bendCount, backwardEdges } from '../src/metrics.mjs';

test('curve metrics: sampling, proper crossings, turning-based bends, loops skipped', async () => {
  const P = (x, y) => ({ x, y });
  const line = sampleCurve([P(0, 0), P(1, 1), P(2, 2), P(3, 3)], P(4, 4));
  assert.deepEqual([line[0], line.at(-2), line.at(-1)], [P(0, 0), P(3, 3), P(4, 4)]);
  assert.ok(line.every((p) => Math.abs(p.x - p.y) < 1e-9));
  const a = { group: 'a', curved: true, points: [P(0, 0), P(10, 10)] }, b = { group: 'b', curved: true, points: [P(0, 10), P(10, 0)] };
  assert.equal(edgeCrossings([a, b]), 1);
  assert.equal(edgeCrossings([a, { group: 'b', curved: true, points: [P(10, 10), P(20, 0)] }]), 0);   // touching end, no crossing
  const quarter = { curved: true, points: sampleCurve([P(0, 0), P(5.5, 0), P(10, 4.5), P(10, 10)]) };
  assert.equal(bendCount([quarter]), 1);
  assert.equal(bendCount([{ ...quarter, loop: true }]), 0);
  assert.equal(backwardEdges([{ loop: true, points: [P(10, 0), P(0, 0)] }, { points: [P(10, 0), P(0, 0)] }]), 1);
});

test('fsm example metrics under dot are non-trivial', async () => {
  const { metrics: m } = await render(readFileSync(new URL('../examples/fsm.yaml', import.meta.url), 'utf8') + '\nlayout: {engine: dot}\n');
  assert.ok(m.bendCount > 0 && m.backwardEdges > 0, JSON.stringify(m));
});
