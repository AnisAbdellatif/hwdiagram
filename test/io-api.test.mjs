import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inspect, render, validate } from '../src/index.mjs';
import '../src/mcp.mjs';

const wire = 'inputs: {a: 1}\noutputs: {q: 1}\nnets: ["a -> q"]\n';
const invalidLayout = wire + 'layout: {elk: {algorithm: nope}}';

test('validation and metrics-free inspection keep ELK unloaded', async () => {
  assert.ok(validate(wire).ok);
  const r = await inspect(invalidLayout, { metrics: false });
  assert.equal(r.nets[0].from, 'a');
  assert.equal(r.metrics, null);
  const cache = createRequire(import.meta.url).cache;
  assert.ok(!Object.keys(cache).some((p) => p.includes('elk.bundled')));
  assert.equal((await render(wire, { metrics: false })).metrics, null);
});

test('layout failures return diagnostics from render and inspect', async () => {
  for (const fn of [render, inspect]) {
    const r = await fn(invalidLayout);
    assert.equal(r.ok, false);
    assert.equal(r.errors[0].code, 'layout-failed');
    assert.match(r.errors[0].message, /nope/);
  }
});

test('inspect separates reset fan-out in either sink order', async () => {
  for (const sinks of ['q, r.rst', 'r.rst, q']) {
    const spec = wire.replace('a -> q', 'a -> ' + sinks) + 'blocks: {r: {type: reg, rst: true}}';
    const { nets } = await inspect(spec, { metrics: false });
    assert.equal(nets.length, 2);
    assert.deepEqual(nets.find((n) => n.role === 'reset').to, ['r.rst']);
  }
});

test('inspect groups fan-out by branch style independent of key order', async () => {
  const spec = { inputs: { a: 1 }, outputs: { q: 1, r: 1, s: 1 },
    nets: ['a -> q {dashed, color=red}', 'a -> r {thick}', 'a -> s {color=red, dashed}'] };
  const { nets } = await inspect(spec, { metrics: false });
  assert.deepEqual(nets.map((n) => [n.to, n.style]), [[['q', 's'], { dashed: true, color: 'red' }], [['r'], { thick: true }]]);
});

test('layout relaxations reach render() warnings', async () => {
  const { render } = await import('../src/index.mjs');
  const r = await render('blocks: {a: {type: reg, layer: 4}, b: {type: reg, layer: 3}, c: {type: reg, layer: 2}, d: {type: reg, layer: 1}, e: {type: reg, layer: 0}}\ngroups: {g: {members: [a, b, c, d, e]}}\nnets: [a.q -> b.d, b.q -> c.d, c.q -> d.d, d.q -> e.d]\n');
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.code === 'layout-relaxed'));
});
