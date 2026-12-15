import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';
import { REGISTRY } from '../src/registry.mjs';

const codes = (r) => [...r.errors, ...r.warnings].map((d) => d.code);
const BOX = 'blocks:\n  b: {type: box, ports: {W: [a, rst_n, wclk], E: [y, dbg]}';

test('nc: suppresses unconnected-port; a net to an nc port is an error (CI-1)', () => {
  const r = parse(`inputs: {a: 1}\noutputs: {y: 1}\n${BOX}, nc: [rst_n, wclk, dbg]}\nnets: [a -> b.a, b.y -> y]`);
  assert.deepEqual(codes(r), []);
  assert.deepEqual(r.model.blocks.b.nc, ['rst_n', 'wclk', 'dbg']);
  const c = parse(`inputs: {a: 1}\n${BOX}, nc: [a]}\nnets: [a -> b.a]`);
  assert.ok(codes(c).includes('nc-connected'));
});

test('invert / clocks / nc must name ports of the block (CI-2, CI-9)', () => {
  const r = parse(`${BOX}, invert: [rst], clocks: wclk}`);
  assert.deepEqual(r.errors.map((e) => [e.code, e.path, e.suggestion]), [['bad-option', 'blocks.b.clocks', undefined], ['unknown-port', 'blocks.b.invert[0]', 'rst_n']]);
  const t = parse('types:\n  t: {extends: box, ports: {W: [a]}, invert: [x]}\nblocks:\n  b: {type: t}');
  assert.deepEqual(t.errors.map((e) => [e.code, e.path]), [['unknown-port', 'blocks.b.type']]);
  const ok = parse(`${BOX}, invert: [rst_n]}`);
  assert.deepEqual(ok.model.blocks.b.invert, ['rst_n']);
  assert.equal(ok.model.blocks.b.clocks, undefined);
});

test('clocks: nets touching listed ports get role clock; registry clocks are merged (CI-9)', () => {
  const r = parse(`inputs: {ck: 1, a: 1}\n${BOX}, clocks: [wclk]}\nnets: [ck -> b.wclk, a -> b.a]`);
  assert.deepEqual(r.model.nets.map((n) => n.role ?? null), ['clock', null]);
  REGISTRY.fifo.clocks = ['clk', 'nope'];
  try {
    const f = parse('blocks:\n  f: {type: fifo, clk: true}');
    assert.deepEqual(f.model.blocks.f.clocks, ['clk']);
  } finally { delete REGISTRY.fifo.clocks; }
});

test('layer accepts first, last or a stage index on blocks, states and groups (CI-4)', () => {
  const r = parse('blocks:\n  a: {type: box, layer: 2}\n  b: {type: box, layer: last}\ngroups:\n  g: {members: [a], layer: 0}');
  assert.deepEqual([r.model.blocks.a.layer, r.model.blocks.b.layer, r.model.groups.g.layer], [2, 'last', 0]);
  for (const v of ['-1', '1.5', 'middle', '100000']) assert.ok(codes(parse(`blocks:\n  a: {type: box, layer: ${v}}`)).includes('bad-layout'), v);
  assert.ok(codes(parse('blocks:\n  a: {type: box}\ngroups:\n  g: {members: [a], layer: -2}')).includes('bad-layout'));
  const f = parse('states: {a: {layer: 3}, b: null}\ntransitions: [a -> b]');
  assert.equal(f.model.states.a.layer, 3);
});

test('I/O object form: width, label and side (C-20, CI-11)', () => {
  const r = parse("inputs: {s_tdata: {width: 8, label: 'data'}}\noutputs: {s_tready: {width: 1, label: ready, side: west}}\nnets: [s_tdata -> s_tready : 1]");
  assert.deepEqual(r.model.ios.s_tready, { dir: 'out', width: 1, label: 'ready', side: 'W' });
  assert.deepEqual(r.model.ios.s_tdata, { dir: 'in', width: 8, label: 'data' });
  const bad = parse('inputs: {a: {width: 1, side: up, colour: red}}');
  assert.deepEqual(codes(bad), ['bad-option', 'unknown-key', 'unused-io']);
});

test('notes: free text on the spec and on blocks (CI-36)', () => {
  const r = parse("notes: 'CDC boundary between wclk and rclk'\nblocks:\n  b: {type: box, notes: two-flop sync}");
  assert.equal(r.model.notes, 'CDC boundary between wclk and rclk');
  assert.equal(r.model.blocks.b.notes, 'two-flop sync');
  assert.ok(codes(parse('notes: [1]\nblocks:\n  b: {type: box, notes: 3}')).filter((c) => c === 'bad-option').length === 2);
});
