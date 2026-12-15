import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/spec.mjs';
import { render } from '../src/api.mjs';

const codes = (r, k = 'errors') => r[k].map((e) => e.code);
const widthOf = (m, from, to) => m.nets.find((n) => n.from === from && (!to || n.to === to)).width;

test('port width forms: name:width, {name, width}, {name: width}', () => {
  const { model, errors } = parse({ blocks: { b: { type: 'box', ports: { W: ['a:8', { name: 'c', width: 4 }, { e: 2 }, 'f'], E: ['y: 16'] } } } });
  assert.deepEqual(errors, []);
  assert.deepEqual(model.blocks.b.ports, { W: ['a', 'c', 'e', 'f'], E: ['y'], N: [], S: [] });
  assert.deepEqual(model.blocks.b.widths, { a: 8, c: 4, e: 2, y: 16 });
  assert.deepEqual(model.blocks.b.ports, parse('blocks:\n  b: {type: box, ports: {W: [a:8, c:4, e: 2, f], E: [y:16]}}').model.blocks.b.ports);
  for (const p of ['a:0', 'a:x', 'a:', { name: 'a', width: 1.5 }]) assert.ok(codes(parse({ blocks: { b: { type: 'box', ports: { W: [p] } } } })).includes('bad-width'), JSON.stringify(p));
  assert.ok(codes(parse({ blocks: { b: { type: 'box', ports: { W: [{ a: 1, b: 2 }] } } } })).includes('bad-structure'));
});

test('inference: source port width, else target port width, through widthGroups', () => {
  const spec = {
    inputs: { a: 12 }, outputs: { z: 12 },
    blocks: {
      p: { type: 'box', ports: { W: ['i'], E: ['o'] } },          // unknown widths: inherit from the nets
      r: { type: 'reg' }, n: { type: 'not' }, m: { type: 'mux' }, g: { type: 'and', n: 3 },
      k: { type: 'const' }, q: { type: 'box', ports: { W: ['i:5'], E: ['o'] } },
    },
    nets: ['a -> p.i', 'p.o -> r.d', 'r.q -> n.a', 'n.y -> m.in0', 'k.y -> m.in1', 'm.y -> z', 'q.o -> g.in0', 'g.y -> q.i'],
  };
  const { model, errors, warnings } = parse(spec);
  assert.deepEqual(errors, []);
  assert.deepEqual(codes({ warnings }, 'warnings').filter((c) => c.startsWith('width')), []);
  for (const [f, t] of [['p.o'], ['r.q'], ['n.y'], ['k.y']]) assert.equal(widthOf(model, f, t), 12, f);   // k.y: target port m.in1 via the mux group
  assert.equal(widthOf(model, 'g.y'), 5);                          // target width (q.i:5) -> and group -> in0
  assert.equal(widthOf(model, 'q.o'), 5);
  assert.deepEqual(model.blocks.r.widths, { d: 12, q: 12 });
});

test('width-mismatch on contradictions; width-unknown warning when nothing is known', () => {
  assert.ok(codes(parse('inputs: {a: 8}\nblocks:\n  b: {type: box, ports: {W: [i:4]}}\nnets: [a -> b.i]')).includes('width-mismatch'));
  // widthGroups only fill unknown ports: known widths on both sides win (e.g. an op used as a comparator)
  const g = parse('inputs: {a: 8}\noutputs: {z: 1}\nblocks:\n  r: {type: op, label: "a = 0"}\nnets: [a -> r.a, r.y -> z]');
  assert.deepEqual([g.errors, g.model.blocks.r.widths], [[], { a: 8, y: 1 }]);
  assert.ok(codes(parse('inputs: {a: 8}\noutputs: {z: 8}\nnets: ["a -> z : 4"]')).includes('width-mismatch'));
  const r = parse('blocks:\n  b: {type: box, ports: {E: [o]}}\n  c: {type: box, ports: {W: [i]}}\nnets: [b.o -> c.i]');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(codes(r, 'warnings'), []);   // box-only sketch: no width-unknown (CI-37)
  assert.equal(r.model.nets[0].width, 1);
  assert.deepEqual(codes(parse('blocks:\n  g: {type: not}\n  c: {type: box, ports: {W: [i]}}\nnets: [g.y -> c.i]'), 'warnings'), ['width-unknown', 'unconnected-port']);
  assert.deepEqual(codes(parse('blocks:\n  b: {type: box, ports: {E: [o]}}\n  c: {type: box, ports: {W: [i]}}\nnets: ["b.o -> c.i : 3"]'), 'warnings'), []);
});

test('gain_control: no errors, no width-unknown; renders well-formed', async () => {
  const r = await render(readFileSync(new URL('../examples/gain_control.yaml', import.meta.url), 'utf8'));
  assert.deepEqual(r.errors, []);
  assert.ok(!codes(r, 'warnings').includes('width-unknown'));
  assert.equal(widthOf(r.model, 'zero.y'), 8);
  assert.ok(!/NaN|Infinity|undefined/.test(r.svg));
});
