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

test('inverted ports touch the block and wires meet the outer circle edges', async () => {
  const { model } = parse({
    inputs: { a: 1, b: 1 }, outputs: { y: 1 },
    blocks: { g: { type: 'and', invert: ['in1', 'y'] } },
    nets: ['a -> g.in0', 'b -> g.in1', 'g.y -> y'],
  });
  const graph = await layout(model);
  const { x, width } = graph.children.find(n => n.id === 'g');
  const svg = renderSvg(graph, model);
  const centers = [...svg.matchAll(/<circle cx="([^"]+)" cy="[^"]+" r="3.2"/g)].map(m => Number(m[1]));
  const paths = [...svg.matchAll(/<path d="([^"]+)" [^>]*class="hwdiagram-net" data-name="([^ ]+)/g)];
  const wires = Object.fromEntries(paths.map(([, d, source]) => [source, d.split(/[ML]/).slice(1).map(pt => parseFloat(pt))]));
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.06, `${a} vs ${b}`);
  near(Math.min(...centers), x - 3.2);
  near(Math.max(...centers), x + width + 3.2);
  near(wires.a.at(-1), x);
  near(wires.b.at(-1), x - 6.4);
  near(wires['g.y'][0], x + width + 6.4);
});

async function inputGeometry(block, port, width = 1) {
  const { model, errors } = parse({ inputs: { i: width }, blocks: { g: block }, nets: ['i -> g.' + port] });
  assert.deepEqual(errors, []);
  const graph = await layout(model), svg = renderSvg(graph, model);
  const { x, y, width: w, height: h } = graph.children.find(n => n.id === 'g');
  const [, path, stroke] = /<path d="([^"]+)" [^>]*stroke-width="([^"]+)"[^>]*class="hwdiagram-net"/.exec(svg);
  const [ex, ey] = path.split('L').at(-1).split(' ').map(Number);
  const circle = /<circle cx="([^"]+)" cy="([^"]+)" r="3\.2"/.exec(svg);
  return { w, h, ex: ex - x, ey: ey - y, stroke: Number(stroke), svg,
    ...(circle && { cx: Number(circle[1]) - x, cy: Number(circle[2]) - y }) };
}

test('diamond bus keeps its width and ends at the sloped outline', async () => {
  const g = await inputGeometry({ type: 'box', shape: 'diamond', ports: { W: ['a', 'b'] } }, 'a', 8);
  assert.ok(Math.abs(g.ex - Math.abs(g.ey - g.h / 2) * g.w / g.h) < 0.15);
  assert.equal(g.stroke, 3);
  assert.doesNotMatch(g.svg, /<line [^>]*stroke-width="1\.4"/);
});

test('north ports follow the angled corners of a hexagon', async () => {
  const g = await inputGeometry({ type: 'box', shape: 'hexagon', size: [100, 100],
    ports: { N: ['a', 'b', 'c', 'd', 'e'] } }, 'a');
  assert.ok(g.ex < 25 && Math.abs(g.ey - (50 - 2 * g.ex)) < 0.16);
});

test('inverted inputs touch sloped and curved outlines, including the outer XOR arc', async () => {
  const ports = { W: ['a', 'b', 'c'] };
  for (const [block, port, outline] of [
    [{ type: 'box', shape: 'diamond', ports }, 'a', (u, w, h) => [w * Math.abs(u - 0.5), h * u]],
    [{ type: 'box', shape: 'ellipse', ports }, 'a', (u, w, h) => [w * (0.5 - Math.sqrt(u * (1 - u))), h * u]],
    ...['xor', 'xnor'].map(type => [{ type }, 'in0', (u, w, h) => [0.44 * u * (1 - u) * (w - (type === 'xor' ? 6 : 13)), h * u]]),
    ...['mux', 'demux'].map(type => [{ type }, 'sel', (u, w, h) => [w * u, h - Math.min(14, h * 0.18) * (type === 'mux' ? u : 1 - u)]]),
    [{ type: 'buf', en: true }, 'en', (u, w, h) => [w * u, h * (1 - u / 2)]],
    [{ type: 'alu' }, 'op', (u, w, h) => [w * u, h - Math.min(18, h * 0.22) * u]],
  ]) {
    const { w, h, ex, ey, cx, cy } = await inputGeometry({ ...block, invert: [port] }, port);
    let distance = Infinity;
    for (let i = 0; i <= 2000; i++) {
      const [x, y] = outline(i / 2000, w, h);
      distance = Math.min(distance, Math.hypot(cx - x, cy - y));
    }
    assert.ok(Math.abs(distance - 3.2) < 0.08, (block.shape ?? block.type) + ' clearance ' + distance);
    assert.ok(Math.abs(Math.hypot(cx - ex, cy - ey) - 3.2) < 0.11, block.type);
  }
});
