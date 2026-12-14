import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/spec.mjs';

const IO = 'inputs: {a: 8}\noutputs: {z: 8}\n';
const REG = 'blocks:\n  r: {type: reg}\n  m: {type: mux}\n';
const cases = [
  ['{}', 'empty-spec'],
  ['- 1', 'bad-structure'],
  ['nets: {}', 'bad-structure'],
  ['nets: [{}]', 'net-syntax'],
  ['nets: [{a -> b: 1, c: 2}]', 'net-syntax'],
  [IO + 'nets: ["a z"]', 'net-syntax'],
  ['blocks:\n  r: {type: box, ports: {N: null}}', 'bad-structure'],
  ['blocks:\n  r: {type: box, ports: {W: clk}}', 'bad-structure'],
  ['blocks:\n  r:\n', 'bad-structure'],
  ['inputs:\noutputs: {z: 1}', 'bad-structure'],
  ['inputs: {a: 0}', 'bad-width'],
  ['inputs: {a: -1}', 'bad-width'],
  ['inputs: {a: 1.5}', 'bad-width'],
  ['inputs: {a: wide}', 'bad-width'],
  [IO + 'nets: ["a -> z : 0"]', 'bad-width'],
  [IO + 'nets: ["a -> z : 1.5"]', 'bad-width'],
  [IO + 'nets: ["a -> z : -3"]', 'bad-width'],
  [IO + 'nets: ["a -> ,"]', 'bad-ref'],
  [IO + 'nets: ["a.b.c -> z"]', 'bad-ref'],
  [IO + 'nets: [" -> z"]', 'bad-ref'],
  ['inputs: {"a b": 1}', 'bad-name'],
  ['inputs: {"a.b": 1}', 'bad-name'],
  ['blocks:\n  "x,y": {type: add}', 'bad-name'],
  ['blocks:\n  b: {type: box, ports: {W: [a, a]}}', 'duplicate-port'],
  ['blocks:\n  b: {type: box, ports: {W: [a], E: [a]}}', 'duplicate-port'],
  ['inputs: {a: 1, b: 1}\nblocks:\n  r: {type: reg}\nnets: [a -> r.d, b -> r.d]', 'multi-driver'],
  ['inputs: {a: 1, b: 1}\noutputs: {z: 1}\nnets: [a -> z, b -> z]', 'multi-driver'],
  ['blocks:\n  m: {type: mux, n: 0}', 'bad-option'],
  ['blocks:\n  m: {type: mux, n: 17}', 'bad-option'],
  ['blocks:\n  m: {type: mux, n: 2.5}', 'bad-option'],
  ['blocks:\n  r: {type: reg, en: yes_}', 'bad-option'],
  ['blocks:\n  o: {type: op, binary: 1}', 'bad-option'],
  ['blocks:\n  o: {type: op, label: 3}', 'bad-option'],
  ['blocks:\n  r: {type: reg}\n  m: {type: mux}\nnets: [r.d -> m.in0]', 'direction'],
  ['blocks:\n  r: {type: reg}\n  m: {type: mux}\nnets: [m.in0 -> r.q]', 'direction'],
  ['blocks:\n  b: {type: box, ports: {W: [a]}}\nnets: [constructor.x -> b.a]', 'unknown-block'],
  ['blocks:\n  b: {type: box, ports: {W: [a]}}\nnets: [__proto__ -> b.a]', 'unknown-endpoint'],
  ['blocks:\n  b: {type: frob}', 'block-type'],
  ['blocks:\n  b: {type: box, ports: {X: [a]}}', 'port-side'],
  ['blocks:\n  b: {type: add}\nnets: [b.nope -> b.a]', 'unknown-port'],
  [IO + 'nets: [z -> a]', 'io-direction'],
  [IO + 'nets: ["a -> z : 4"]', 'width-mismatch'],
  ['inputs: {a: 1}\ninputs: {b: 1}', 'yaml'],
];
for (const [spec, code] of cases) {
  test(`${code}: ${JSON.stringify(spec).slice(0, 60)}`, () => {
    const r = parse(spec);
    assert.ok(r.errors.some((e) => e.code === code), JSON.stringify(r.errors));
    assert.ok(r.errors.every((e) => e.severity === 'error' && 'path' in e && 'line' in e));
  });
}

test('warnings', () => {
  const w = (s) => parse(s).warnings.map((x) => x.code);
  assert.deepEqual(parse(IO + 'foo: 1').errors.map((e) => e.code), []);
  assert.ok(w('inputs: {a: 1}\noutputs: {z: 1}').includes('unused-io'));
  assert.ok(w('blocks:\n  m: {type: add}').includes('unconnected-port'));
  assert.ok(w('blocks:\n  m: {type: add, colour: red}').includes('unknown-key'));
  assert.ok(w('foo: 1\nblocks:\n  m: {type: add}').includes('unknown-key'));
  const spec = 'inputs: {a: 1}\nblocks:\n  b: {type: box, ports: {W: [x], E: [y]}}\n  c: {type: box, ports: {W: [x, w]}}\nnets: ["b.y -> c.x : 8", "b.y -> c.w : 4", a -> b.x]';
  assert.ok(parse(spec).errors.some((e) => e.code === 'width-mismatch'), 'one source port cannot drive two widths');
});

test('suggestions', () => {
  const sug = (s, code) => parse(s).errors.find((e) => e.code === code)?.suggestion;
  const b = 'blocks:\n  reg1: {type: reg}\n  m: {type: mux}\n';
  assert.equal(sug('blocks:\n  b: {type: mxu}', 'block-type'), 'mux');
  assert.equal(sug(b + 'nets: [rgg1.q -> m.in0]', 'unknown-block'), 'reg1');
  assert.equal(sug(b + 'nets: [reg1.qq -> m.in0]', 'unknown-port'), 'q');
  assert.equal(sug('inputs: {clk: 1}\nnets: [clkk -> clk]', 'unknown-endpoint'), 'clk');
  assert.equal(sug('blocks:\n  b: {type: box, ports: {Q: [a]}}', 'port-side'), undefined);
  assert.equal(sug('blocks:\n  b: {type: box, ports: {wset: [a]}}', 'port-side'), 'W');
  assert.equal(parse('blocks:\n  b: {type: add, lable: x}').warnings.find((x) => x.code === 'unknown-key').suggestion, 'label');
});

test('port side aliases and defaults', () => {
  const { model, errors } = parse('blocks:\n  b: {type: box, ports: {west: [a], east: [y]}}\n  k: {type: const}\n  e: {type: box}');
  assert.deepEqual(errors, []);
  assert.deepEqual(model.blocks.b.ports.W, ['a']);
  assert.equal(model.blocks.k.label, '0');
  assert.deepEqual(model.blocks.e.ports, { W: [], E: [], N: [], S: [] });
});

test('net label vs width, pre-parsed object', () => {
  const { model } = parse({ inputs: { a: 1 }, outputs: { z: 1 }, nets: ['a -> z : 2x clk'] });
  assert.equal(model.nets[0].width, 1);
  assert.equal(model.nets[0].label, '2x clk');
  const e = parse({ inputs: { a: 1 } }).warnings[0];
  assert.equal(e.line, null);
});

test('line numbers', () => {
  const r = parse('inputs: {a: 1}\noutputs: {z: 1}\nnets:\n  - a -> z\n  - a -> nope\n');
  const e = r.errors.find((x) => x.code === 'unknown-endpoint');
  assert.deepEqual([e.path, e.line, e.col], ['nets[1]', 5, 5]);
  const k = parse('blocks:\n  m: {type: add, colour: 1}').warnings.find((x) => x.code === 'unknown-key');
  assert.deepEqual([k.path, k.line], ['blocks.m.colour', 2]);
});

test('example parses clean', () => {
  assert.deepEqual(parse(readFileSync(new URL('../examples/gain_control.yaml', import.meta.url), 'utf8')).errors, []);
});
