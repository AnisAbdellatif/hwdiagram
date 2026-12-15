import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';
import { layout } from '../src/layout.mjs';
import { renderSvg } from '../src/render.mjs';
import { TYPES, REGISTRY } from '../src/registry.mjs';
import { fonts, measure } from '../src/measure.mjs';

const ctx = { fs: 11, f: fonts(11) };

test('init, lane labels and ALU titles size the block to fit measured text', () => {
  const long = 'a very long value for this field';
  for (const type of ['reg', 'dff', 'counter', 'mux', 'demux', 'alu']) {
    const option = type === 'alu' ? { label: long } : type.endsWith('mux') ? { labels: [long, '1'] } : { init: long };
    const b = parse({ blocks: { u: { type, ...option } } }).model.blocks.u;
    const [w] = REGISTRY[type].size(b, ctx);
    const expected = type === 'alu' ? measure(long, ctx.f.title) * 1.1 + 28 : measure(b.init ? 'init ' + long : long, ctx.f.mux) + 16;
    assert.ok(w >= expected, type);
  }
});

test('gates and selectors render explicit labels alongside lane labels', async () => {
  const types = ['and', 'or', 'xor', 'nand', 'nor', 'xnor', 'not', 'buf', 'mux', 'demux'];
  const blocks = Object.fromEntries(types.map(type => ['b_' + type, { type, label: 'long_' + type,
    ...(type.endsWith('mux') && { labels: ['first', 'second'] }) }]));
  const { model, errors } = parse({ blocks });
  assert.deepEqual(errors, []);
  const svg = renderSvg(await layout(model), model);
  for (const type of types) assert.ok(svg.includes('>long_' + type + '</text>'), type);
  assert.equal(svg.match(/>first<\/text>/g).length, 2);
});

test('every registry drawing renders one inversion bubble per selected port', async () => {
  const blocks = Object.fromEntries(TYPES.map(type => ['u_' + type, { type }]));
  blocks.u_box.ports = { W: ['a'], N: ['b'], E: ['c'], S: ['d'] };
  blocks.u_box.shape = 'ellipse';
  blocks.u_dff.qn = true;
  blocks.u_buf.en = true;
  const { model, errors } = parse({ blocks });
  assert.deepEqual(errors, []);
  let count = 0;
  for (const b of Object.values(model.blocks)) {
    b.invert = Object.values(b.ports).flat();
    count += b.invert.length;
  }
  const svg = renderSvg(await layout(model), model);
  assert.equal(svg.match(/<circle [^>]* r="3\.[25]"/g).length, count);
});

test('clock triangles replace names on every side, with optional inversion', async () => {
  const { model } = parse({ blocks: { b: { type: 'box', ports: { W: ['wclk'], E: ['eclk'], N: ['nclk'], S: ['sclk'] } } } });
  model.blocks.b.clocks = ['wclk', 'eclk', 'nclk', 'sclk'];
  model.blocks.b.invert = ['wclk'];
  const svg = renderSvg(await layout(model), model);
  assert.doesNotMatch(svg, />[wens]clk</);
  assert.equal(svg.match(/<path [^>]*stroke-width="1\.2"/g).length, 4);
  assert.equal(svg.match(/<circle [^>]* r="3\.2"/g).length, 1);
});

test('custom stroke without dash reaches clock triangles, bubbles and XOR arcs', async () => {
  const blocks = Object.fromEntries(['dff', 'xnor', 'not', 'nand'].map(type => [type, { type, stroke: '#c00', dash: '4 2' }]));
  blocks.dff.qn = true;
  const { model } = parse({ blocks });
  const svg = renderSvg(await layout(model), model);
  const marks = svg.match(/<(?:path|circle) [^>]*stroke-width="1\.[234]"[^>]*>/g);
  assert.equal(marks.length, 6);
  for (const mark of marks) {
    assert.match(mark, /stroke="#c00"/);
    assert.doesNotMatch(mark, /dasharray/);
  }
});
