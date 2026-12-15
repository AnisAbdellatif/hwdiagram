import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';
import { render } from '../src/api.mjs';
import { DEFAULT_THEME } from '../src/measure.mjs';

const codes = (r) => r.errors.map((e) => e.code);
const balanced = (svg) => {
  let depth = 0;
  for (const [tag] of svg.matchAll(/<[^>]+>/g)) depth += tag.startsWith('</') ? -1 : tag.endsWith('/>') ? 0 : 1;
  return depth === 0 && !/NaN|Infinity|undefined/.test(svg);
};

test('reg clk/rst/init options add S ports and an init label', async () => {
  const spec = 'inputs: {d: 8, c: 1, r: 1}\noutputs: {q: 8}\nblocks:\n  x: {type: reg, clk: true, rst: async, init: 5}\nnets: [d -> x.d, c -> x.clk, r -> x.rst, x.q -> q]';
  const { model, errors, warnings } = parse(spec);
  assert.deepEqual([errors, warnings], [[], []]);
  assert.deepEqual(model.blocks.x.ports.S, ['clk', 'rst']);
  assert.deepEqual(model.blocks.x.widths, { d: 8, q: 8, clk: 1, rst: 1 });
  assert.deepEqual(model.nets.map((n) => n.role ?? null), [null, 'clock', 'reset', null]);
  const { svg } = await render(spec);
  assert.ok(balanced(svg));
  assert.match(svg, />init 5</);
  assert.match(svg, />rst</);
  assert.doesNotMatch(svg, />clk</, 'the clk port is drawn as the triangle, not a text label');
  assert.match(svg, new RegExp(`stroke="${DEFAULT_THEME.muted}" stroke-width="[\\d.]+" stroke-dasharray="4 3"`));
  assert.match(svg, /marker-end="url\(#r\w+-arrm\)"/);
});

test('clock: <name> declares a 1-bit input and wires every reg clk', () => {
  const { model, errors, warnings } = parse('clock: clk\ninputs: {d: 4}\nblocks:\n  a: {type: reg}\n  b: {type: reg, clk: false}\n  c: {type: reg}\nnets: [d -> a.d, a.q -> c.d, d -> b.d, clk -> c.clk]');
  assert.deepEqual(errors, []);
  assert.deepEqual(model.ios.clk, { dir: 'in', width: 1 });
  assert.deepEqual([model.blocks.a.ports.S, model.blocks.b.ports.S], [['clk'], []]);
  const clkNets = model.nets.filter((n) => n.to.endsWith('.clk'));
  assert.deepEqual(clkNets.map((n) => [n.from, n.to, n.role, n.width]), [['clk', 'c.clk', 'clock', 1], ['clk', 'a.clk', 'clock', 1]]);   // explicit net kept, not duplicated
  assert.ok(!warnings.some((w) => /clk/.test(w.message)));
});

test('clock: implicit hides clk ports but keeps the triangle; clk: <name> wires from that input', async () => {
  const imp = 'clock: implicit\ninputs: {d: 1}\nblocks:\n  a: {type: reg, clk: true}\nnets: [d -> a.d]';
  const { model } = parse(imp);
  assert.deepEqual(model.blocks.a.ports.S, []);
  assert.match((await render(imp)).svg, /<path d="M[\d. ]+L[\d. ]+L[\d. ]+" fill="none"/);
  const named = parse('inputs: {d: 1, ck2: 1}\nblocks:\n  a: {type: reg, clk: ck2}\nnets: [d -> a.d]');
  assert.deepEqual(named.errors, []);
  assert.ok(named.model.nets.some((n) => n.from === 'ck2' && n.to === 'a.clk' && n.role === 'clock'));
});

test('clock/reset diagnostics', () => {
  assert.ok(codes(parse('clock: clk\ninputs: {clk: 8}')).includes('bad-clock'));
  assert.ok(codes(parse('clock: clk\noutputs: {clk: 1}')).includes('bad-clock'));
  assert.ok(codes(parse('clock: "a b"\ninputs: {d: 1}')).includes('bad-structure'));
  const e = parse('blocks:\n  a: {type: reg, clk: nope}').errors.find((x) => x.code === 'unknown-endpoint');
  assert.equal(e.path, 'blocks.a.clk');
  assert.ok(codes(parse('blocks:\n  a: {type: reg, rst: maybe}')).includes('bad-option'));
  assert.ok(codes(parse('blocks:\n  a: {type: reg, init: [1]}')).includes('bad-option'));
  assert.ok(codes(parse('inputs: {c: 4}\nblocks:\n  a: {type: reg, clk: true}\nnets: [c -> a.clk]')).includes('width-mismatch'));
});
