import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, layout, renderSvg, render, DEFAULT_THEME } from '../src/index.mjs';

function assertWellFormedSvg(svg, label) {
  assert.match(svg, /^<svg/, label);
  assert.ok(!/NaN|Infinity|undefined/.test(svg), `${label}: finite coordinates`);
  let depth = 0;
  for (const [tag] of svg.matchAll(/<[^>]+>/g)) depth += tag.startsWith('</') ? -1 : tag.endsWith('/>') ? 0 : 1;
  assert.equal(depth, 0, `${label}: balanced XML tags`);
}

test('inverted logic gates (nand, nor, xnor): ports, width inference, inversion bubbles', async () => {
  const spec = {
    inputs: { a: 4, b: 4, c: 4 },
    outputs: { y1: 4, y2: 4, y3: 4 },
    blocks: {
      g1: { type: 'nand' },
      g2: { type: 'nor', n: 3 },
      g3: { type: 'xnor', n: 3 },
    },
    nets: [
      'a -> g1.in0, g2.in0, g3.in0',
      'b -> g1.in1, g2.in1, g3.in1',
      'c -> g2.in2, g3.in2',
      'g1.y -> y1',
      'g2.y -> y2',
      'g3.y -> y3',
    ],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  for (const n of r.model.nets) assert.equal(n.width, 4, `${n.from} -> ${n.to}`);
  assertWellFormedSvg(r.svg, 'inverted gates');
  const bubbles = [...r.svg.matchAll(/<circle [^>]*r="3\.5"[^>]*fill="#fff"/g)];
  assert.equal(bubbles.length, 3, 'one output bubble per inverted gate');
});

test('buf: plain and tri-state (en: true) with connected 1-bit enable', async () => {
  const spec = {
    inputs: { d: 8, oe: 1 },
    outputs: { y0: 8, y1: 8 },
    blocks: {
      b0: { type: 'buf' },
      b1: { type: 'buf', en: true },
    },
    nets: ['d -> b0.a, b1.a', 'oe -> b1.en', 'b0.y -> y0', 'b1.y -> y1'],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.model.blocks.b0.ports.S, []);
  assert.deepEqual(r.model.blocks.b1.ports.S, ['en']);
  assert.equal(r.model.nets.find((n) => n.to === 'b1.en').width, 1);
  assert.equal(r.model.nets.find((n) => n.from === 'b1.y').width, 8);
  assertWellFormedSvg(r.svg, 'buf');
  assert.match(r.svg, /class="hwdiagram-net" data-name="oe -&gt; b1.en"/);
});

test('demux: reversed trapezoid, custom labels, width inference', async () => {
  const spec = {
    inputs: { x: 16, sel: 2 },
    outputs: { o0: 16, o1: 16, o2: 16, o3: 16 },
    blocks: { dm: { type: 'demux', n: 4, labels: ['A', 'B', 'C', 'D'] } },
    nets: ['x -> dm.a', 'sel -> dm.sel', 'dm.y0 -> o0', 'dm.y1 -> o1', 'dm.y2 -> o2', 'dm.y3 -> o3'],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.model.blocks.dm.ports.E, ['y0', 'y1', 'y2', 'y3']);
  for (const k of ['o0', 'o1', 'o2', 'o3']) assert.equal(r.model.nets.find((n) => n.to === k).width, 16);
  assertWellFormedSvg(r.svg, 'demux');
  for (const lbl of ['A', 'B', 'C', 'D']) assert.ok(r.svg.includes(`>${lbl}</text>`), lbl);
});

test('alu: with and without flags, V-notch polygon and width inference', async () => {
  const spec = {
    inputs: { a: 32, b: 32, op: 4 },
    outputs: { y0: 32, y1: 32, fl: 4 },
    blocks: {
      u0: { type: 'alu' },
      u1: { type: 'alu', flags: true },
    },
    nets: ['a -> u0.a, u1.a', 'b -> u0.b, u1.b', 'op -> u0.op, u1.op', 'u0.y -> y0', 'u1.y -> y1', 'u1.flags -> fl'],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.model.blocks.u0.ports.E, ['y']);
  assert.deepEqual(r.model.blocks.u1.ports.E, ['y', 'flags']);
  assert.equal(r.model.blocks.u0.label, 'ALU');
  assert.equal(r.model.nets.find((n) => n.from === 'u0.y').width, 32);
  assertWellFormedSvg(r.svg, 'alu');
  assert.ok(r.svg.includes('>ALU</text>'));
});

test('adder: default cin/cout and cin:false/cout:false, op fill', async () => {
  const spec = {
    inputs: { a: 8, b: 8, ci: 1 },
    outputs: { s0: 8, co: 1, s1: 8 },
    blocks: {
      fa: { type: 'adder' },
      ha: { type: 'adder', cin: false, cout: false },
    },
    nets: ['a -> fa.a, ha.a', 'b -> fa.b, ha.b', 'ci -> fa.cin', 'fa.sum -> s0', 'fa.cout -> co', 'ha.sum -> s1'],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.model.blocks.fa.ports, { W: ['a', 'b', 'cin'], E: ['sum', 'cout'], N: [], S: [] });
  assert.deepEqual(r.model.blocks.ha.ports, { W: ['a', 'b'], E: ['sum'], N: [], S: [] });
  assert.equal(r.model.nets.find((n) => n.from === 'fa.cout').width, 1);
  assert.equal(r.model.nets.find((n) => n.from === 'ha.sum').width, 8);
  assertWellFormedSvg(r.svg, 'adder');
  assert.ok(r.svg.includes(`fill="${DEFAULT_THEME.op}"`));
});

test('decoder: default n=4 and custom n + en, 1-bit outputs', async () => {
  const spec = {
    inputs: { sel: 2, en: 1 },
    outputs: { y0: 1, y1: 1, y2: 1, y3: 1 },
    blocks: { dec: { type: 'decoder', en: true } },
    nets: ['sel -> dec.a', 'en -> dec.en', 'dec.y0 -> y0', 'dec.y1 -> y1', 'dec.y2 -> y2', 'dec.y3 -> y3'],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.model.blocks.dec.ports, { W: ['a', 'en'], E: ['y0', 'y1', 'y2', 'y3'], N: [], S: [] });
  for (const k of ['y0', 'y1', 'y2', 'y3']) assert.equal(r.model.nets.find((n) => n.to === k).width, 1);
  assertWellFormedSvg(r.svg, 'decoder');
  assert.ok(r.svg.includes(`fill="${DEFAULT_THEME.op}"`));
});

test('dff: qn bubble, set/rst/clk/en/init, clocked fill and triangle', async () => {
  const spec = {
    clock: 'clk',
    inputs: { d: 8, en: 1, rst: 1, set: 1 },
    outputs: { q: 8, qn: 8 },
    blocks: { ff: { type: 'dff', en: true, qn: true, rst: 'async', set: true, init: 0 } },
    nets: ['d -> ff.d', 'en -> ff.en', 'rst -> ff.rst', 'set -> ff.set', 'ff.q -> q', 'ff.qn -> qn'],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.model.blocks.ff.ports, { W: ['d', 'en'], E: ['q', 'qn'], N: [], S: ['clk', 'rst', 'set'] });
  assert.equal(r.model.nets.find((n) => n.from === 'ff.qn').width, 8);
  assert.ok(r.model.nets.some((n) => n.from === 'clk' && n.to === 'ff.clk' && n.role === 'clock'));
  assertWellFormedSvg(r.svg, 'dff');
  assert.ok(r.svg.includes(`fill="${DEFAULT_THEME.reg}"`));
  assert.ok(r.svg.includes('>init 0</text>'));
  assert.match(r.svg, /<circle [^>]*r="3\.2"[^>]*fill="#fff"/, 'qn inversion bubble');
});

test('counter: en, load+d, dir(up), ovf, clk, rst, init', async () => {
  const spec = {
    clock: 'clk',
    inputs: { en: 1, load: 1, d: 12, up: 1, rst: 1 },
    outputs: { q: 12, ovf: 1 },
    blocks: { cnt: { type: 'counter', en: true, load: true, dir: true, ovf: true, rst: 'sync', init: 0 } },
    nets: ['en -> cnt.en', 'load -> cnt.load', 'd -> cnt.d', 'up -> cnt.up', 'rst -> cnt.rst', 'cnt.q -> q', 'cnt.ovf -> ovf'],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.model.blocks.cnt.ports, { W: ['en', 'load', 'd', 'up'], E: ['q', 'ovf'], N: [], S: ['clk', 'rst'] });
  assert.equal(r.model.nets.find((n) => n.from === 'cnt.q').width, 12);
  assert.equal(r.model.nets.find((n) => n.from === 'cnt.ovf').width, 1);
  assert.ok(r.model.nets.some((n) => n.from === 'clk' && n.to === 'cnt.clk' && n.role === 'clock'));
  assertWellFormedSvg(r.svg, 'counter');
  assert.ok(r.svg.includes(`fill="${DEFAULT_THEME.reg}"`));
  assert.ok(r.svg.includes('>init 0</text>'));
});

test('ram, rom, fifo: ports, widths, box fill, and top-level clock auto-wiring', async () => {
  const spec = {
    clock: 'clk',
    inputs: { addr: 10, din: 16, we: 1, wr: 1, rd: 1, rst: 1 },
    outputs: { r_out: 16, f_out: 16, full: 1, empty: 1 },
    blocks: {
      lut: { type: 'rom' },
      mem: { type: 'ram' },
      q: { type: 'fifo', rst: 'sync' },
      comb_rom: { type: 'rom', clk: false },
    },
    nets: [
      'addr -> lut.addr, comb_rom.addr, mem.addr',
      'din -> mem.din',
      'we -> mem.we',
      'lut.dout -> q.din : 16',
      'wr -> q.wr',
      'rd -> q.rd',
      'rst -> q.rst',
      'mem.dout -> r_out',
      'q.dout -> f_out',
      'q.full -> full',
      'q.empty -> empty',
    ],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.equal(r.model.nets.find((n) => n.from === 'mem.dout').width, 16);
  assert.equal(r.model.nets.find((n) => n.from === 'q.dout').width, 16);
  assert.equal(r.model.nets.find((n) => n.from === 'q.full').width, 1);
  assert.equal(r.model.nets.find((n) => n.from === 'q.empty').width, 1);
  for (const name of ['lut', 'mem', 'q']) {
    assert.ok(r.model.nets.some((n) => n.from === 'clk' && n.to === `${name}.clk` && n.role === 'clock'), `${name}.clk auto-wired`);
  }
  assert.deepEqual(r.model.blocks.comb_rom.ports.S, [], 'clk: false opts out of auto-wiring');
  assertWellFormedSvg(r.svg, 'memories');
  assert.ok(r.svg.includes(`fill="${DEFAULT_THEME.box}"`));
});

test('examples/digital_components.yaml parses clean and renders well-formed SVG', async () => {
  const src = readFileSync(new URL('../examples/digital_components.yaml', import.meta.url), 'utf8');
  const { model, errors, warnings } = parse(src);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  const svg = renderSvg(await layout(model), model);
  assertWellFormedSvg(svg, 'digital_components');
});

test('pipereg has 1..16 independent lanes, a shared clock and a tall register outline', async () => {
  const { model, errors } = parse({
    clock: 'clock_in', inputs: { a: 12, b: 3 },
    blocks: { p: { type: 'pipereg', lanes: 2 }, single: { type: 'pipereg' }, last: { type: 'reg' } },
    nets: ['a -> p.in0', 'b -> p.in1', 'p.out0 -> single.in0', 'p.out1 -> last.d'],
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(model.blocks.p.ports, { W: ['in0', 'in1'], E: ['out0', 'out1'], N: [], S: ['clk'] });
  assert.deepEqual(model.blocks.single.ports.W, ['in0']);
  assert.deepEqual(model.nets.filter(n => n.from.startsWith('p.')).map(n => n.width), [12, 3]);
  assert.ok(model.nets.some(n => n.from === 'clock_in' && n.to === 'p.clk' && n.role === 'clock'));
  const graph = await layout(model);
  const p = graph.children.find(n => n.id === 'p');
  assert.ok(p.height > p.width);
  assert.match(renderSvg(graph, model), /<path [^>]+stroke-width="1\.2"/);
  for (const lanes of [0, 17, 1e9]) {
    const bad = parse({ blocks: { p: { type: 'pipereg', lanes } } });
    assert.ok(bad.errors.some(e => e.code === 'bad-option'));
  }
  assert.equal(parse({ blocks: { p: { type: 'pipereg', lanes: 16 } } }).model.blocks.p.ports.E.length, 16);
});

test('dcfifo links data widths and combines default and explicit clock triangles', async () => {
  const { model, errors } = parse({
    inputs: { data: 24, wr: 1, rd: 1, wc: 1, rc: 1 },
    outputs: { empty: 1, full: 1 },
    blocks: { q: { type: 'dcfifo' }, dst: { type: 'op' } },
    nets: ['data -> q.wdata', 'wr -> q.wr', 'rd -> q.rd', 'wc -> q.wclk', 'rc -> q.rclk',
      'q.rdata -> dst.a', 'q.full -> full', 'q.empty -> empty'],
  });
  assert.deepEqual(errors, []);
  assert.equal(model.nets.find(n => n.from === 'q.rdata').width, 24);
  for (const name of ['wr', 'rd', 'wclk', 'rclk', 'empty', 'full']) assert.equal(model.blocks.q.widths[name], 1);
  model.blocks.q.clocks = ['wclk', 'rd'];
  const svg = renderSvg(await layout(model), model);
  assert.doesNotMatch(svg, />(?:rclk|wclk)<\/text>/);
  assert.equal(svg.match(/<path [^>]*stroke-width="1\.2"/g).length, 3);
});
