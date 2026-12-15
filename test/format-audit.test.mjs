import { test } from 'node:test';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import { formatSpec } from '../src/format.mjs';
import { parse } from '../src/spec.mjs';

function repair(input) {
  const result = formatSpec(input, { fix: true });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const again = formatSpec(result.text, { fix: true });
  assert.equal(again.changed, false);
  assert.deepEqual(again.fixes, []);
  return { ...result, doc: YAML.parse(result.text) };
}

test('repair resolves extends first and leaves external type options intact', () => {
  const { doc } = repair(`types:
  t: {extends: inner, parts: [4, 4]}
  inner: {extend: split}
  ext: {extends: external, labels: [A, B]}
blocks:
  s: {type: t, parts: [3, 5]}
  m: {type: configured, labels: [C, D]}
`);
  assert.equal(doc.types.inner.extends, 'split');
  assert.deepEqual(doc.types.t.parts, [4, 4]);
  assert.deepEqual(doc.types.ext.labels, ['A', 'B']);
  assert.deepEqual(doc.blocks.s.parts, [3, 5]);
  assert.deepEqual(doc.blocks.m.labels, ['C', 'D']);
});

test('root repairs respect explicit and inferred modes', () => {
  for (const input of ['inputs: {x: 1}\nstate: foo', 'states: {A: {}}\nnet: []', 'mode: fsm\nstate: {A: {}}\nnet: []']) {
    const { text } = repair(input);
    assert.deepEqual(parse(text).errors, []);
  }
});

test('layout keys follow grammar and port dedupe spans sides and syntax', () => {
  const { doc, fixes } = repair(`layout: {engin: elk, placment: straight}
blocks:
  b: {type: box, ports: {W: [a:8, a, {name: b, width: 1}], E: [{a: 8}, b, c], S: c}}
  c: {type: box, ports: {E: [a]}}`);
  assert.deepEqual(doc.layout, { engine: 'elk', placement: 'straight' });
  assert.deepEqual(doc.blocks.b.ports, { W: ['a:8', { name: 'b', width: 1 }], E: ['c'], S: [] });
  assert.deepEqual(doc.blocks.c.ports.E, ['a']);
  assert.equal(fixes.filter(f => f.code === 'dedupe-port').length, 4);
});

test('modules format and repair with local and inherited types and qualified paths', () => {
  const { doc, fixes } = repair(`types: {parent: {extends: reg}}
modules:
  child:
    nets: [x->r.d]
    blocks: {r: {typ: local, labe: FF}}
    types: {local: {extend: parent}}
    inputs: {x: 1}
    groups: {g: {member: [r]}}
blocks: {u: {type: child, expan: true}}`);
  assert.deepEqual(Object.keys(doc.modules.child), ['types', 'inputs', 'blocks', 'nets', 'groups']);
  assert.deepEqual(doc.modules.child.nets, ['x -> r.d']);
  assert.deepEqual(doc.modules.child.blocks.r, { type: 'local', label: 'FF' });
  assert.deepEqual(doc.modules.child.groups.g.members, ['r']);
  assert.equal(doc.blocks.u.expand, true);
  assert.ok(fixes.some(f => f.path === 'modules.child.blocks.r.typ'));
});

test('plain formatting preserves unknown keys and side words and quotes only connection maps', () => {
  const input = 'blocks: {b: {typ: box, ports: {west: a, e: [y], in: [u]}}}\nnets:\n  - x -> b.a : 8\n  - other: value';
  const { text, fixes } = formatSpec(input);
  assert.deepEqual(fixes, []);
  assert.deepEqual(YAML.parse(text), { blocks: { b: { typ: 'box', ports: { west: 'a', E: ['y'], in: ['u'] } } }, nets: ['x -> b.a : 8', { other: 'value' }] });
});

test('prototype names are never port sides', () => {
  const { doc } = repair('blocks: {b: {type: box, ports: {constructor: [z], __proto__: [x]}}}');
  assert.deepEqual(Object.keys(doc.blocks.b.ports), ['constructor', '__proto__']);
});

test('anchors stay before aliases across sections and inside ports', () => {
  const src = 'outputs: {y: &width 8}\ninputs: {x: *width}\nblocks: {b: {type: box, ports: {E: &p [a], W: *p}}}\nnets: [x -> y]';
  for (const fix of [false, true]) {
    const r = formatSpec(src, { fix });
    assert.equal(r.ok, true);
    assert.deepEqual(YAML.parse(r.text), YAML.parse(src));
  }
});

test('formatter reports all YAML errors with diagnostic locations', () => {
  const r = formatSpec('title: a\ntitle: b\nmode: c\nmode: d\n');
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map(({code, severity, path, line, col}) => [code, severity, path, line, col]),
    [['yaml', 'error', '', 2, 1], ['yaml', 'error', '', 4, 1]]);
});

test('indexed inherited types resolve deep forward chains and cache cycles safely', () => {
  const types = Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['t' + i, { extends: i < 299 ? 't' + (i + 1) : 'op' }]));
  const { doc } = repair(YAML.stringify({ types: { ...types, a: { extends: 'b' }, b: { extends: 'a' } },
    blocks: { b: { type: 't0', binar: true }, c: { type: 'a', labels: ['safe'] } } }));
  assert.equal(doc.blocks.b.binary, true);
  assert.deepEqual(doc.blocks.c.labels, ['safe']);
});
