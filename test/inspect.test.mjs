import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeCrossings, bendCount, backwardEdges, labelCollisions } from '../src/metrics.mjs';
import { inspect } from '../src/index.mjs';

const pl = (group, ...pts) => ({ group, points: pts.map(([x, y]) => ({ x, y })) });

test('edgeCrossings counts perpendicular crossings of different groups only', () => {
  assert.equal(edgeCrossings([pl('a', [0, 5], [10, 5]), pl('b', [5, 0], [5, 10])]), 1);
  assert.equal(edgeCrossings([pl('a', [0, 5], [10, 5]), pl('a', [5, 0], [5, 10])]), 0);   // same source: shared trunk
  assert.equal(edgeCrossings([pl('a', [0, 5], [10, 5]), pl('b', [10, 0], [10, 10])]), 0);   // touching end
  assert.equal(edgeCrossings([pl('a', [0, 5], [10, 5]), pl('b', [0, 6], [10, 6])]), 0);   // parallel
});

test('bendCount counts direction changes', () => {
  assert.equal(bendCount([pl('a', [0, 0], [5, 0], [5, 5], [9, 5])]), 2);
  assert.equal(bendCount([pl('a', [0, 0], [5, 0], [9, 0])]), 0);
});

test('backwardEdges', () => {
  assert.equal(backwardEdges([pl('a', [10, 0], [0, 0]), pl('b', [0, 0], [10, 0])]), 1);
});

test('labelCollisions: label/label and label/block', () => {
  const l = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
  assert.equal(labelCollisions([l(0, 0, 10, 10), l(5, 5, 15, 15)], []), 1);
  assert.equal(labelCollisions([l(0, 0, 10, 10)], [l(8, 8, 20, 20), l(10, 0, 20, 10)]), 1);
  assert.equal(labelCollisions([l(0, 0, 10, 10), l(20, 0, 30, 10)], []), 0);
});

test('inspect resolves ports, directions, fan-out, unconnected, metrics', async () => {
  const r = await inspect('inputs: {a: 8}\noutputs: {y: 8, z: 8}\nblocks:\n  r: {type: reg, en: true}\nnets:\n  - a -> r.d : 8 data\n  - r.q -> y, z : 8\n');
  assert.equal(r.ok, true);
  assert.deepEqual(r.blocks[0].ports.W, [{ name: 'd', dir: 'in', width: 8 }, { name: 'en', dir: 'in', width: 1 }]);
  assert.deepEqual(r.nets.find((n) => n.from === 'r.q'), { from: 'r.q', to: ['y', 'z'], width: 8, label: null, fanout: 2 });
  assert.deepEqual(r.unconnected, ['r.en']);
  for (const k of ['edgeCrossings', 'bendCount', 'labelCollisions', 'droppedLabels', 'backwardEdges']) assert.equal(typeof r.metrics[k], 'number');
  assert.ok(r.metrics.canvas.width > 0 && r.metrics.nodes.length === 4);
});

test('inspect on invalid spec reports errors', async () => {
  const r = await inspect('blocks: nope');
  assert.equal(r.ok, false);
  assert.ok(r.errors.length);
});
