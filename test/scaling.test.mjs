import { test } from 'node:test';
import assert from 'node:assert/strict';
import ELK from 'elkjs/lib/elk.bundled.js';
import { parse, COMPACT_MAX_NODES } from '../src/spec.mjs';
import { layout, MODEL_ORDER_MAX_NODES } from '../src/layout.mjs';

const chain = (n, lay) => ({
  clock: 'clk', inputs: { a: 8 }, outputs: { y: 8 },
  blocks: Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, { type: 'reg' }])),
  nets: ['a -> r0.d : 8', ...Array.from({ length: n - 1 }, (_, i) => `r${i}.q -> r${i + 1}.d : 8`), `r${n - 1}.q -> y : 8`],
  ...(lay && { layout: lay }),
});

// Lay out and return the options of the graph handed to ELK.
async function elkOptions(spec) {
  const orig = ELK.prototype.layout; let opts;
  ELK.prototype.layout = function (g, ...a) { opts = g.layoutOptions; return orig.call(this, g, ...a); };
  try { await layout(parse(spec).model); } finally { ELK.prototype.layout = orig; }
  return opts;
}
const KEY = 'elk.layered.considerModelOrder.strategy';

test('model order is kept for small graphs and dropped above MODEL_ORDER_MAX_NODES', async () => {
  assert.equal((await elkOptions(chain(3)))[KEY], 'NODES_AND_EDGES');
  assert.equal((await elkOptions(chain(MODEL_ORDER_MAX_NODES)))[KEY], 'NONE');
});

test('layout.elk still overrides the size-based model order', async () => {
  const o = await elkOptions(chain(MODEL_ORDER_MAX_NODES, { elk: { [KEY]: 'NODES_AND_EDGES' } }));
  assert.equal(o[KEY], 'NODES_AND_EDGES');
});

test('compact placement falls back to straight with a slow-layout warning above COMPACT_MAX_NODES', () => {
  const big = parse(chain(COMPACT_MAX_NODES, { placement: 'compact' }));
  const w = big.warnings.find((d) => d.code === 'slow-layout');
  assert.ok(w, 'expected slow-layout warning');
  assert.equal(w.path, 'layout.placement');
  assert.equal(w.suggestion, 'straight');
  assert.equal(big.model.layout.placement, 'straight');
  const small = parse(chain(3, { placement: 'compact' }));
  assert.equal(small.model.layout.placement, 'compact');
  assert.ok(!small.warnings.some((d) => d.code === 'slow-layout'));
});
