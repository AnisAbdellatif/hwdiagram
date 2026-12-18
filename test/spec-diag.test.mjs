import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';
import { THEMES } from '../src/themes.mjs';

const codes = (r) => [...r.errors, ...r.warnings].map((d) => d.code);
const IO = 'inputs: {a: 8, b: 8}\noutputs: {z: 8, w: 8}\n';

test('suggestions are computed once per name and long valid lists are left out (C-45, PAR-9)', () => {
  const ins = Array.from({ length: 50 }, (_, i) => `i${i}: 1`).join(', ');
  const nets = Array.from({ length: 400 }, () => '"i1x -> z"').join(', ');
  const r = parse(`inputs: {${ins}}\noutputs: {z: 1}\nnets: [${nets}]`);
  const ue = r.errors.filter((e) => e.code === 'unknown-endpoint');
  assert.equal(ue.length, 400);
  assert.ok(ue.every((e) => e.valid === undefined && e.suggestion === 'i1'));
  assert.deepEqual(parse(`${IO}nets: [q -> z]`).errors[0].valid, ['a', 'b', 'z', 'w']);
  const st = Array.from({ length: 200 }, (_, i) => `s${i}: null`).join(', ');
  const tr = Array.from({ length: 200 }, (_, i) => `"x${i} -> s0"`).join(', ');
  const f = parse(`states: {${st}}\ntransitions: [${tr}]`);
  assert.equal(f.errors.length, 200);
  assert.ok(JSON.stringify(f.errors).length < 40000);
});

test('no unknown-block cascade from a block whose type failed; multi-driver names the driver (CI-10)', () => {
  const r = parse(`${IO}blocks:\n  q: {type: regg}\nnets: [a -> q.d, q.q -> z]`);
  assert.deepEqual(codes(r).filter((c) => c !== 'unused-io'), ['block-type']);
  const m = parse(`${IO}nets: [a -> z, b -> z]`).errors.find((e) => e.code === 'multi-driver');
  assert.equal(m.driver, 'a');
  assert.match(m.message, /already driven by 'a' \(net #1\)/);
});

test('multi-driver compares driven bit ranges, not text (C-49)', () => {
  const md = (nets) => codes(parse(`${IO}nets: [${nets}]`)).filter((c) => c === 'multi-driver').length;
  assert.equal(md('a -> z, "b[3:0] -> z[3:0]"'), 1);
  assert.equal(md('"a[1] -> w[1]", "a[1] -> w[1:1]"'), 1);
  assert.equal(md('"a[7:4] -> z[7:4]", "b[3:0] -> z[3:0]"'), 0);
  assert.equal(md('"a[7:4] -> z[7:4]", "b[4:1] -> z[4:1]"'), 1);
});

test('a sliced net to a clk port suppresses the auto clock (vOpus-1)', () => {
  const r = parse('clock: clk\ninputs: {alt: 2, d: 1}\noutputs: {q: 1}\nblocks:\n  r: {type: reg}\nnets: ["alt[0] -> r.clk[0]", d -> r.d, r.q -> q]');
  assert.deepEqual(r.model.nets.filter((n) => n.to === 'r.clk').map((n) => n.from), ['alt']);
  assert.ok(!codes(r).includes('multi-driver'));
});

test('width-mismatch is reported per net line (C-80)', () => {
  const r = parse('inputs: {a: 8}\noutputs: {z1: 4, z2: 4}\nnets: ["a -> z1 : 4", "a -> z2 : 4"]');
  assert.equal(r.errors.filter((e) => e.code === 'width-mismatch').length, 2);
});

test('layout.engine on a datapath warns (C-84)', () => {
  const r = parse(`layout: {engine: dot}\n${IO}nets: [a -> z, b -> w]`);
  assert.deepEqual(r.warnings.map((w) => [w.code, w.path]), [['ignored-option', 'layout.engine']]);
});

test('sharper diagnostics: split/concat part clash, unclosed slice, auto-clock wording (CI-14)', () => {
  const s = parse('blocks:\n  s: {type: split, parts: {a: 4, b: 4}}');
  assert.deepEqual(s.errors.map((e) => [e.code, e.path]), [['bad-option', 'blocks.s.parts.a']]);
  const u = parse(`${IO}nets: ["a -> z[3"]`);
  assert.deepEqual(codes(u).filter((c) => c !== 'unused-io'), ['bad-slice']);
  const c = parse('blocks:\n  r: {type: reg, clk: nosuch}').errors.find((e) => e.code === 'unknown-endpoint');
  assert.match(c.message, /^auto-clock 'r\.clk': /);
});

test("a port literally named 'name' works in the single-entry form (C-46)", () => {
  const r = parse('blocks:\n  b: {type: box, ports: {W: [{name: 8}]}}');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.model.blocks.b.ports.W, ['name']);
});

test('type ports are validated on the type, once (C-48)', () => {
  const r = parse('types:\n  t: {extends: box, ports: {INVALID: [x], W: [5]}}\nblocks:\n  b: {type: t}');
  assert.deepEqual(r.errors.map((e) => [e.code, e.path]), [['port-side', 'types.t.ports.INVALID'], ['bad-structure', 'types.t.ports.W']]);
});

test('config-origin diagnostics carry file and no spec location (C-83, PAR-12)', () => {
  const r = parse(`${IO}nets: [a -> z, b -> w]`, { defaults: { theme: { box: 'bad<' }, types: { t: { extends: 'nosuch' } } }, defaultsFile: 'hwdiagram.config.yaml' });
  assert.deepEqual(r.errors.map((e) => [e.code, e.path, e.line, e.file]), [['bad-theme', 'theme.box', null, 'hwdiagram.config.yaml'], ['bad-type-def', 'types.t.extends', null, 'hwdiagram.config.yaml']]);
  assert.equal(parse('theme: {box: 1}', { defaults: {} }).errors[0].file, undefined);
});

test("config theme colours do not override the spec's own preset (C-47)", () => {
  const spec = `theme: dark\n${IO}nets: [a -> z, b -> w]`;
  assert.equal(parse(spec, { defaults: { theme: { box: '#eef' } } }).model.theme.box, THEMES.dark.box);
  assert.equal(parse(`${IO}nets: [a -> z, b -> w]`, { defaults: { theme: { box: '#eef' } } }).model.theme.box, '#eef');
  const both = parse(`theme: {text: '#111'}\n${IO}nets: [a -> z, b -> w]`, { defaults: { theme: { preset: 'dark', box: '#eef' } } }).model.theme;
  assert.deepEqual([both.box, both.text, both.bg], ['#eef', '#111', THEMES.dark.bg]);
});

test('width conflicts through width groups are reported in any block order (review 1)', () => {
  for (const order of [['p', 'q'], ['q', 'p']]) {
    const blocks = Object.fromEntries(order.map((b) => [b, { type: 'not' }]));
    const r = parse({ inputs: { a: 8 }, outputs: { z: 4 }, blocks, nets: ['a -> p.a', 'p.y -> q.a', 'q.y -> z'] });
    assert.deepEqual(r.errors.map((e) => [e.code, e.path]), [['width-mismatch', 'nets[1]']], order.join());
  }
});

test('a rejected n keeps its made-up ports out of inference and warnings (review 10)', () => {
  const r = parse('inputs: {a: 8}\nblocks:\n  m: {type: mux, n: 100000000}\nnets: [a -> m.in0]');
  assert.deepEqual(codes(r), ['bad-option']);
  assert.deepEqual(r.model.blocks.m.widths, { in0: 8 });
});

test('a slice wider than a safe integer is rejected (review 11)', () => {
  const r = parse('blocks:\n  a: {type: box, ports: {E: [x]}}\n  b: {type: box, ports: {W: [y]}}\nnets: ["a.x[9007199254740991:0] -> b.y"]');
  assert.ok(codes(r).includes('bad-slice'));
  assert.ok(!codes(parse('blocks:\n  a: {type: box, ports: {E: [x]}}\n  b: {type: box, ports: {W: [y]}}\nnets: ["a.x[9007199254740990:0] -> b.y"]')).includes('bad-slice'));
});

test('a non-string block type is an error and only reported blocks silence their nets (review 2)', () => {
  const r = parse({ types: { t: { extends: 'box' } }, inputs: { a: 1 }, outputs: { z: 1 }, blocks: { b: { type: ['t'] } }, nets: ['a -> b.a', 'b.y -> z'] });
  assert.deepEqual(r.errors.map((e) => [e.code, e.path]), [['block-type', 'blocks.b.type']]);
});

test('type port lists are checked on the type, with the config file; instances only for what they change (review 4)', () => {
  const r = parse('types:\n  t: {extends: box, ports: {W: [a]}, clocks: [b], nc: [a]}\ninputs: {i: 1}\nnets: []');
  assert.deepEqual(r.errors.map((e) => [e.code, e.path]), [['unknown-port', 'types.t.clocks[0]']]);
  const c = parse('blocks:\n  b: {type: t}', { defaults: { types: { t: { extends: 'box', ports: { W: ['a'] }, invert: ['x'] } } }, defaultsFile: 'cfg.yaml' });
  assert.deepEqual(c.errors.map((e) => [e.code, e.path, e.file]), [['unknown-port', 'types.t.invert[0]', 'cfg.yaml']]);
  const o = parse('types:\n  t: {extends: box, ports: {W: [a, rst_n]}, invert: [rst_n]}\nblocks:\n  b: {type: t, ports: {W: [a]}}');
  assert.deepEqual(o.errors.map((e) => [e.code, e.path]), [['unknown-port', 'blocks.b.ports']]);
  const m = parse('types:\n  t: {extends: mux, invert: [in3]}\nblocks:\n  b: {type: t, n: 2}');
  assert.deepEqual(m.errors.map((e) => [e.code, e.path]), [['unknown-port', 'types.t.invert[0]']]);   // default mux has 2 inputs
});

test('config type errors are reported once, not again per module (review 5)', () => {
  const mod = { inputs: { a: 1 }, outputs: { y: 1 }, nets: ['a -> y'] };
  const r = parse({ modules: { A: mod, B: mod }, inputs: { a: 1 }, outputs: { z: 1 }, blocks: { u: { type: 'A' } }, nets: ['a -> u.a', 'u.y -> z'] },
    { defaults: { types: { Broken: { extends: 'missing' } } }, defaultsFile: 'cfg.yaml' });
  assert.deepEqual(r.errors.map((e) => [e.code, e.path, e.file]), [['bad-type-def', 'types.Broken.extends', 'cfg.yaml']]);
});

test('a config theme key the spec overrides is not validated; an inherited one is (review 8)', () => {
  const spec = "theme: {box: red}\ninputs: {a: 8, b: 8}\noutputs: {z: 8, w: 8}\nnets: [a -> z, b -> w]";
  assert.deepEqual(parse(spec, { defaults: { theme: { box: 'bad<' } } }).errors, []);
  assert.deepEqual(parse(spec, { defaults: { theme: { reg: 'bad<' } } }).errors.map((e) => [e.code, e.path, e.line]), [['bad-theme', 'theme.reg', null]]);
});

test('multi-driver: gaps around existing slices still count; three-way overlap names the first driver (review 6)', () => {
  const m = (nets) => parse(`${IO}nets: [${nets}]`).errors.filter((e) => e.code === 'multi-driver').map((e) => e.driver);
  assert.deepEqual(m('"a[2] -> z[2]", "a[5] -> z[5]", "b[7:0] -> z[7:0]", "b[3] -> z[3]"'), ['a[2]', 'b[7:0]']);
  assert.deepEqual(m('"a[2] -> z[2]", "b[1:0] -> z[1:0]", "b[3] -> z[3]"'), []);
  assert.deepEqual(m('"a[3:0] -> z[3:0]", "b[5:4] -> z[5:4]", "b[4:3] -> z[4:3]"'), ['a[3:0]']);
});
