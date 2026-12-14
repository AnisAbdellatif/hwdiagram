import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/spec.mjs';
import { render, inspect } from '../src/api.mjs';

const codes = (r) => r.errors.map((e) => e.code);
const ok = (svg) => { assert.ok(!/NaN|Infinity|undefined/.test(svg)); assert.match(svg, /<\/svg>$/); };

test('slices on inputs, block ports and targets set the net width and draw a label', async () => {
  const spec = 'inputs: {a: 16}\noutputs: {lo: 8, b3: 1, y: 8}\nblocks:\n  p: {type: box, ports: {W: [i], E: [o:8]}}\nnets: ["a[7:0] -> lo", "a[3] -> b3", "a[15:8] -> p.i", "p.o[7:4] -> y[3:0]", "p.o[3:0] -> y[7:4]"]';
  const { model, errors, warnings } = parse(spec);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings.map((w) => w.code), []);
  assert.deepEqual(model.nets.map((n) => [n.from, n.fromSlice, n.to, n.toSlice ?? null, n.width]), [
    ['a', '[7:0]', 'lo', null, 8], ['a', '[3]', 'b3', null, 1], ['a', '[15:8]', 'p', null, 8].map((v, i) => (i === 2 ? 'p.i' : v)),
    ['p.o', '[7:4]', 'y', '[3:0]', 4], ['p.o', '[3:0]', 'y', '[7:4]', 4],
  ]);
  assert.deepEqual(model.blocks.p.widths, { i: 8, o: 8 });          // p.i inferred from the slice width
  const { svg } = await render(spec);
  ok(svg);
  for (const l of ['[7:0]', '[3]', '[15:8]', '[7:4]', '[3:0]']) assert.ok(svg.includes(`>${l}</text>`), l);
  const r = await inspect(spec);
  assert.ok(r.nets.some((n) => n.from === 'a[3]' && n.to[0] === 'b3'));
});

test('bad-slice: reversed, out of range, malformed', () => {
  const IO = 'inputs: {a: 8}\noutputs: {z: 8}\n';
  for (const n of ['a[0:3] -> z', 'a[8] -> z', 'a[11:4] -> z', 'a[x] -> z', 'a[3 -> z', 'a -> z[9:2]']) {
    assert.ok(codes(parse(`${IO}nets: ["${n}"]`)).includes('bad-slice'), n);
  }
  assert.ok(codes(parse(`${IO}nets: ["a[3:0] -> z"]`)).includes('width-mismatch'));   // 4-bit slice into an 8-bit output
});

test('split/concat: ports, widths, labels; parts must sum to the bus width', async () => {
  const spec = 'inputs: {a: 16}\noutputs: {y: 16}\nblocks:\n  s: {type: split, parts: {hi: 8, lo: 8}}\n  c: {type: concat, parts: [8, 8]}\nnets: [a -> s.a, s.hi -> c.in1, s.lo -> c.in0, c.y -> y]';
  const { model, errors, warnings } = parse(spec);
  assert.deepEqual([errors, warnings], [[], []]);
  assert.deepEqual(model.blocks.s.ports, { W: ['a'], E: ['hi', 'lo'], N: [], S: [] });
  assert.deepEqual(model.blocks.c.ports, { W: ['in0', 'in1'], E: ['y'], N: [], S: [] });
  assert.deepEqual(model.blocks.s.widths, { a: 16, hi: 8, lo: 8 });
  const { svg } = await render(spec);
  ok(svg);
  for (const l of ['[15:8]', '[7:0]']) assert.ok(svg.includes(`>${l}</text>`), l);
  assert.deepEqual(parse('blocks:\n  s: {type: split, parts: [1, 3]}').model.blocks.s.widths, { o0: 1, o1: 3, a: 4 });
  assert.ok(codes(parse('inputs: {a: 12}\nblocks:\n  s: {type: split, parts: [8, 8]}\nnets: [a -> s.a]')).includes('width-mismatch'));
  assert.ok(codes(parse('outputs: {y: 8}\nblocks:\n  c: {type: concat, parts: [4, 2]}\nnets: [c.y -> y]')).includes('width-mismatch'));
  for (const p of ['[]', '[0, 8]', '[8, x]', '{"a b": 1}', '5']) assert.ok(codes(parse(`blocks:\n  s: {type: split, parts: ${p}}`)).includes('bad-option'), p);
});

test('regbank example: clean and renders', async () => {
  const r = await render(readFileSync(new URL('../examples/regbank.yaml', import.meta.url), 'utf8'));
  assert.deepEqual([r.errors, r.warnings], [[], []]);
  ok(r.svg);
  assert.equal(r.model.nets.find((n) => n.to === 'flags').width, 4);
  assert.equal(r.model.nets.filter((n) => n.role === 'clock').length, 3);
});
