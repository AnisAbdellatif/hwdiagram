import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';

test('width inference reaches the end of a long reversed chain (C-44)', () => {
  const N = 800, blocks = {}, nets = [`r${N - 1}.q -> z`];
  for (let i = 0; i < N; i++) blocks[`r${i}`] = { type: i % 2 ? 'reg' : 'not' };
  for (let i = N - 1; i > 0; i--) nets.push(`r${i - 1}.${i % 2 ? 'y' : 'q'} -> r${i}.${i % 2 ? 'd' : 'a'}`);
  nets[0] = `r${N - 1}.q -> z`;
  nets.push('a -> r0.a');
  const r = parse({ inputs: { a: 8 }, outputs: { z: 8 }, blocks, nets });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.ok(r.model.nets.every((n) => n.width === 8));
});

test('deep extends chains resolve in any order (CI-43)', () => {
  const N = 300, types = {};
  for (let i = 0; i < N; i++) types[`t${i}`] = { extends: i === N - 1 ? 'reg' : `t${i + 1}`, ...(i === N - 1 && { fill: '#eee' }), ...(i === 5 && { label: 'five' }) };
  const r = parse({ types, blocks: { a: { type: 't0' }, b: { type: 't6' } } });
  assert.deepEqual(r.errors, []);
  assert.deepEqual([r.model.blocks.a.type, r.model.blocks.a.fill, r.model.blocks.a.label, r.model.blocks.b.label], ['reg', '#eee', 'five', 'reg']);
  const cyc = parse('types:\n  a: {extends: b}\n  b: {extends: a}\n  c: {extends: a}\ninputs: {i: 1}\nnets: []');
  assert.deepEqual(cyc.errors.map((e) => e.path), ['types.a.extends', 'types.b.extends']);   // c only leads into the cycle
});

test('many module definitions: interfaces and errors stay per module (CI-42)', () => {
  const modules = {};
  for (let i = 0; i < 200; i++) modules[`m${i}`] = { inputs: { a: 8 }, outputs: { y: 8 }, blocks: { r: { type: 'reg' } }, nets: ['a -> r.d', 'r.q -> y'] };
  modules.m7.nets = ['a -> r.d', 'r.qq -> y'];
  const r = parse({ inputs: { a: 8 }, outputs: { z: 8 }, modules, blocks: { u: { type: 'm0' }, v: { type: 'm1', expand: true } }, nets: ['a -> u.a', 'u.y -> v.a', 'v.y -> z'] });
  assert.deepEqual(r.errors.map((e) => [e.code, e.path]), [['unknown-port', 'modules.m7.nets[1]']]);
  assert.deepEqual(r.model.blocks.u.ports.W, ['a']);
});

test('a long extends ring reports each member once with bounded text (review 7)', () => {
  const N = 800, types = {};
  for (let i = 0; i < N; i++) types[`t${i}`] = { extends: `t${(i + 1) % N}` };
  const t = Date.now(), r = parse({ types, inputs: { i: 1 }, nets: [] });
  assert.ok(Date.now() - t < 1000);
  assert.equal(r.errors.length, N);
  assert.ok(JSON.stringify(r.errors).length < 200000);
  assert.match(r.errors[0].message, /\(800 types\)$/);
});

test('20000 disjoint single-bit slices into one bus stay fast (review 6)', () => {
  const N = 20000, nets = Array.from({ length: N }, (_, i) => `  - "a[${i}] -> y[${i}]"`).join('\n');
  const t = performance.now(), r = parse(`inputs: {a: ${N}}\noutputs: {y: ${N}}\nnets:\n${nets}`);
  assert.deepEqual(r.errors, []);
  assert.ok(performance.now() - t < 1000, `${Math.round(performance.now() - t)} ms`);
});
