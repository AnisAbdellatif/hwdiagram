import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';

const codes = (r) => [...r.errors, ...r.warnings].map((d) => d.code);
const IO = 'inputs: {a: 8}\noutputs: {z: 8}\n';

test('YAML: alias bombs and every syntax error become yaml diagnostics (C-8, CI-39)', () => {
  const lv = ['a: &a [x, x, x, x, x, x, x, x, x, x]'];
  for (let i = 1; i < 9; i++) lv.push(`${'abcdefghi'[i]}: &${'abcdefghi'[i]} [${Array(10).fill(`*${'abcdefghi'[i - 1]}`).join(', ')}]`);
  const bomb = parse(lv.join('\n'));
  assert.equal(bomb.model, null);
  assert.deepEqual(codes(bomb), ['yaml']);
  const many = parse('a: [\nb: : :\n');
  assert.ok(many.errors.length > 1 && many.errors.every((e) => e.code === 'yaml' && e.line));
});

test('numeric inputs are bounded: size, fontSize, wire, slice indices, n (C-10, C-11)', () => {
  assert.ok(codes(parse('blocks:\n  b: {type: box, size: [1000000, 1000000]}')).includes('bad-option'));
  for (const v of [1, 1e308]) assert.ok(codes(parse(`theme: {fontSize: ${v}}\n${IO}nets: [a -> z]`)).includes('bad-theme'));
  assert.ok(codes(parse(`theme: {wire: 1e9}\n${IO}nets: [a -> z]`)).includes('bad-theme'));
  assert.ok(codes(parse(`${IO}nets: ["a[${'9'.repeat(310)}] -> z"]`)).includes('bad-slice'));
  const t = Date.now(), r = parse('blocks:\n  m: {type: mux, n: 100000000}');
  assert.ok(Date.now() - t < 500);
  assert.ok(codes(r).includes('bad-option'));
  assert.equal(r.model.blocks.m.n, undefined);
  assert.equal(r.model.blocks.m.ports.W.length, 2);
});

test('an empty forced preset is reported (C-29)', () => {
  assert.ok(codes(parse(`${IO}nets: [a -> z]`, { theme: '' })).includes('bad-theme'));
});

test('Object.prototype names never crash or slip through (C-43, PAR-5, PAR-7)', () => {
  for (const side of ['constructor', '__proto__', 'toString']) {
    const r = parse(`blocks:\n  b: {type: box, ports: {${side}: [x]}}`);
    assert.ok(codes(r).includes('port-side'), side);
  }
  const th = parse(`theme: {toString: '#fff', constructor: '#000'}\n${IO}nets: [a -> z]`);
  assert.deepEqual(th.warnings.map((w) => w.path), ['theme.toString', 'theme.constructor']);
  assert.ok(!Object.hasOwn(th.model.theme, 'toString'));
  assert.ok(codes(parse('blocks:\n  constructor: {type: box}')).includes('bad-name'));
  assert.ok(codes(parse('blocks:\n  b: {type: box, ports: {W: [toString]}}')).includes('bad-name'));
});

test('colours are CSS syntax only; control characters are rejected (C-50)', () => {
  for (const c of ['url(https://x.test/a)', 'red;stroke:url(#a)', 'expression(1)']) {
    assert.ok(codes(parse(`blocks:\n  b: {type: box, fill: '${c}'}`)).includes('bad-option'), c);
  }
  for (const c of ['#abc', '#aabbccdd', 'red', 'rgb(1, 2, 3)', 'hsl(120 50% 50% / 0.5)']) {
    assert.ok(!codes(parse(`blocks:\n  b: {type: box, fill: '${c}'}`)).includes('bad-option'), c);
  }
  assert.ok(codes(parse(`theme: {box: 'url(#x)'}\n${IO}nets: [a -> z]`)).includes('bad-theme'));
  const r = parse(`title: "bad\\u0007"\n${IO}nets: ["a -> z : 8 x\\u0001"]`);
  assert.deepEqual(r.errors.map((e) => [e.code, e.path]), [['bad-char', 'title'], ['bad-char', 'nets[0]']]);
  assert.ok(codes(parse('inputs: {"a\\u0002": 1}')).includes('bad-name'));
});

test('title must be a string and honours \\n (C-79)', () => {
  assert.ok(codes(parse(`title: {a: 1}\n${IO}nets: [a -> z]`)).includes('bad-option'));
  assert.equal(parse(`title: 'a\\nb'\n${IO}nets: [a -> z]`).model.title, 'a\nb');
  assert.equal(parse(`title: 2024\n${IO}nets: [a -> z]`).model.title, '2024');
});

test('non-string net and transition entries are syntax errors (C-81)', () => {
  assert.ok(codes(parse(`${IO}nets: [[a -> z]]`)).includes('net-syntax'));
  assert.ok(codes(parse(`${IO}nets: [5]`)).includes('net-syntax'));
  assert.ok(codes(parse('states: {a: null, b: null}\ntransitions: [[a -> b]]')).includes('transition-syntax'));
});

test('port sides in/out alias W/E (C-85)', () => {
  const r = parse('blocks:\n  b: {type: box, ports: {in: [a], out: [y], Left: [c]}}');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.model.blocks.b.ports, { W: ['a', 'c'], E: ['y'], N: [], S: [] });
});

test('parse never throws on cyclic input objects', () => {
  const root = { blocks: {} }; root.blocks.b = { type: 'box', label: root };
  const r = parse(root);
  assert.ok(Array.isArray(r.errors));
});

test('config strings get the control-character check, reported against the config (review 3)', () => {
  const r = parse('blocks:\n  b: {type: t}', { defaults: { types: { t: { extends: 'box', label: 'x\u0007' } }, theme: { font: 'Ari\u0007al' } }, defaultsFile: 'cfg.yaml' });
  assert.deepEqual(r.errors.map((e) => [e.code, e.path, e.file]), [['bad-char', 'types.t.label', 'cfg.yaml'], ['bad-char', 'theme.font', 'cfg.yaml']]);
});

test('colour functions need numeric arguments, names must be CSS colours, rgb() works in net styles (review 9)', () => {
  for (const c of ['rgb(garbage)', 'notacolor', 'rgb(1, 2)', 'hsl(1 2 3 4 5)']) assert.ok(codes(parse(`blocks:\n  b: {type: box, fill: '${c}'}`)).includes('bad-option'), c);
  for (const c of ['RebeccaPurple', 'transparent', 'rgba(0, 0, 0, 50%)', 'oklch(70% 0.1 200deg / .5)']) assert.deepEqual(codes(parse(`blocks:\n  b: {type: box, fill: '${c}'}`)), [], c);
  const n = parse('inputs: {a: 1}\noutputs: {z: 1}\nnets: ["a -> z {color=rgb(0,0,0), dashed}"]');
  assert.deepEqual(codes(n), []);
  assert.deepEqual(n.model.nets[0].style, { color: 'rgb(0,0,0)', dashed: true });
});
