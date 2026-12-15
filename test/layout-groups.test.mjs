import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/spec.mjs';
import { layout } from '../src/layout.mjs';
import { renderSvg } from '../src/render.mjs';
import { render, inspect } from '../src/api.mjs';
import { backwardEdges } from '../src/metrics.mjs';

const ENT = '&(?:amp|lt|gt|quot|apos);';
const TAG = new RegExp(`^<(/?)([A-Za-z][\\w:-]*)((?:\\s+[\\w:-]+="(?:[^"<>&]|${ENT})*")*)\\s*(/?)>$`);
function wellFormed(svg) {
  assert.match(svg, /^<svg /);
  const stack = [];
  for (const [tok] of svg.matchAll(/<[^>]*>|[^<]+/g)) {
    if (tok[0] !== '<') { assert.ok(!new RegExp(`&(?!${ENT.slice(1)})|>`).test(tok), `bad text: ${tok}`); continue; }
    const m = TAG.exec(tok);
    assert.ok(m, `malformed tag: ${tok}`);
    if (m[1]) assert.equal(stack.pop(), m[2]); else if (!m[4]) stack.push(m[2]);
  }
  assert.deepEqual(stack, []);
}

const CHAIN = {
  inputs: { a: 8 },
  outputs: { z: 8 },
  blocks: { r1: { type: 'reg', label: 'R1' }, r2: { type: 'reg', label: 'R2' } },
  nets: ['a -> r1.d : 8', 'r1.q -> r2.d : 8', 'r2.q -> z : 8'],
};

test('layout direction: right, left, down, up and backwardEdges', async () => {
  const pos = async (direction) => {
    const r = await render({ ...CHAIN, layout: { direction } });
    assert.deepEqual(r.errors, []);
    wellFormed(r.svg);
    const byId = Object.fromEntries(r.metrics.nodes.map((n) => [n.id, n]));
    return { byId, metrics: r.metrics };
  };
  const right = await pos('right');
  assert.ok(right.byId.r1.x < right.byId.r2.x);
  assert.equal(right.metrics.backwardEdges, 0);

  const left = await pos('left');
  assert.ok(left.byId.r1.x > left.byId.r2.x);
  assert.equal(left.metrics.backwardEdges, 0);

  const down = await pos('down');
  assert.ok(down.byId.r1.y < down.byId.r2.y);
  assert.equal(down.metrics.backwardEdges, 0);

  const up = await pos('up');
  assert.ok(up.byId.r1.y > up.byId.r2.y);
  assert.equal(up.metrics.backwardEdges, 0);

  // direct backwardEdges check per direction
  assert.equal(backwardEdges([{ points: [{ x: 100, y: 0 }, { x: 10, y: 0 }] }], 'right'), 1);
  assert.equal(backwardEdges([{ points: [{ x: 10, y: 0 }, { x: 100, y: 0 }] }], 'left'), 1);
  assert.equal(backwardEdges([{ points: [{ x: 0, y: 100 }, { x: 0, y: 10 }] }], 'down'), 1);
  assert.equal(backwardEdges([{ points: [{ x: 0, y: 10 }, { x: 0, y: 100 }] }], 'up'), 1);
});

test('layout density, spacing override, and raw elk options', async () => {
  const c = await render({ ...CHAIN, layout: { density: 'compact' } });
  const n = await render({ ...CHAIN, layout: { density: 'normal' } });
  const w = await render({ ...CHAIN, layout: { density: 'wide' } });
  assert.ok(c.metrics.canvas.width < n.metrics.canvas.width);
  assert.ok(n.metrics.canvas.width < w.metrics.canvas.width);

  const sp = await render({ ...CHAIN, layout: { density: 'compact', spacing: 140 } });
  assert.ok(sp.metrics.canvas.width > w.metrics.canvas.width);

  const raw = await render({ ...CHAIN, layout: { spacing: 40, elk: { 'layered.spacing.nodeNodeBetweenLayers': '200' } } });
  assert.ok(raw.metrics.canvas.width > sp.metrics.canvas.width);
});

test('block layer: first and last pin columns', async () => {
  const spec = {
    blocks: {
      a: { type: 'reg', label: 'A', layer: 'first' },
      b: { type: 'reg', label: 'B' },
      c: { type: 'reg', label: 'C', layer: 'last' },
    },
    nets: ['b.q -> c.d : 8', 'a.q -> b.d : 8'],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  const byId = Object.fromEntries(r.metrics.nodes.map((n) => [n.id, n]));
  assert.ok(byId.a.x < byId.b.x && byId.b.x < byId.c.x);
});

test('multi-line labels emit tspan and grow block height without breaking single-line', async () => {
  const single = await render({
    inputs: { a: 8 }, outputs: { z: 8 },
    blocks: {
      r: { type: 'reg', label: 'Stage', en: true, init: 0 },
      o: { type: 'op', label: 'Shift' },
      k: { type: 'const', label: '42' },
    },
    nets: ['a -> r.d : 8', 'r.q -> o.a : 8', 'o.y -> z : 8', 'k.y -> r.en : 1'],
  });
  assert.ok(!single.svg.includes('<tspan'));

  const multi = await render({
    inputs: { a: 8 }, outputs: { z: 8 },
    blocks: {
      r: { type: 'reg', label: 'Stage\\nOne', en: true, init: 0 },
      o: { type: 'op', label: 'Shift\nRight' },
      k: { type: 'const', label: 'Const\n42' },
    },
    nets: ['a -> r.d : 8 bus\\ndata', 'r.q -> o.a : 8', 'o.y -> z : 8', 'k.y -> r.en : 1'],
  });
  assert.deepEqual(multi.errors, []);
  wellFormed(multi.svg);
  assert.match(multi.svg, /<tspan[^>]*>Stage<\/tspan><tspan[^>]*>One<\/tspan>/);
  assert.match(multi.svg, /<tspan[^>]*>Shift<\/tspan><tspan[^>]*>Right<\/tspan>/);
  assert.match(multi.svg, /<tspan[^>]*>Const<\/tspan><tspan[^>]*>42<\/tspan>/);
  assert.match(multi.svg, /<tspan[^>]*>8 bus<\/tspan><tspan[^>]*>data<\/tspan>/);

  const sh = Object.fromEntries(single.metrics.nodes.map((n) => [n.id, n.height]));
  const mh = Object.fromEntries(multi.metrics.nodes.map((n) => [n.id, n.height]));
  assert.ok(mh.r > sh.r && mh.o > sh.o && mh.k > sh.k);
});

test('net styles: dashed, bidir, thick, color and custom markers', async () => {
  const spec = {
    inputs: { a: 1, b: 8 },
    outputs: { x: 1, y: 8 },
    blocks: {
      u: { type: 'box', ports: { W: ['a', 'b'], E: ['x', 'y'] } },
    },
    nets: [
      'a -> u.a : 1 {dashed, color=#c00}',
      'b -> u.b : 8 {thick, bidir, color=#06c}',
      'u.x -> x : 1 {thick}',
      'u.y -> y : 8 {bidir}',
    ],
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  wellFormed(r.svg);
  assert.match(r.svg, /stroke="#c00"[^>]*stroke-dasharray="4 3"/);
  assert.match(r.svg, /stroke="#06c" stroke-width="4\.5"[^>]*marker-start="url\(#r\w+-arrc\d+_s\)" marker-end="url\(#r\w+-arrc\d+\)"/);
  assert.match(r.svg, /orient="auto-start-reverse"/);
  assert.match(r.svg, /<marker id="r\w+-arrc\d+"[^>]*><path[^>]*fill="#c00"\/>/);
  assert.match(r.svg, /<marker id="r\w+-arrc\d+_s"[^>]*orient="auto-start-reverse"><path[^>]*fill="#06c"\/>/);
  assert.match(r.svg, /marker-start="url\(#r\w+-arr_s\)"/);
});

test('flat and nested groups: layout alignment, SVG order, and inspect()', async () => {
  const spec = {
    inputs: { a: 8 },
    outputs: { z: 8 },
    blocks: {
      b1: { type: 'reg', label: 'R1' },
      b2: { type: 'reg', label: 'R2' },
      b3: { type: 'reg', label: 'R3' },
    },
    groups: {
      outer: { label: 'Outer\nBox', groups: ['inner'], members: ['b2'], fill: '#f0f4f8', stroke: '#336699' },
      inner: { label: 'Inner', members: ['b1'], dash: '2 2' },
      other: { label: 'Other', members: ['b3'] },
    },
    nets: ['a -> b1.d : 8', 'b1.q -> b2.d : 8', 'b2.q -> b3.d : 8', 'b3.q -> z : 8'],
  };
  const { model, errors } = parse(spec);
  assert.deepEqual(errors, []);
  const g = await layout(model);
  assert.deepEqual(g.groups.map((gr) => gr.id), ['outer', 'inner', 'other']);

  // every block-to-block edge endpoint matches its port's absolute coordinates
  const ports = new Map();
  for (const c of g.children) for (const p of c.ports ?? []) ports.set(p.id, { x: c.x + p.x, y: c.y + p.y });
  for (const e of g.edges) {
    if (e.net.from.includes('.')) {
      const sp = e.sections[0].startPoint, p = ports.get(e.net.from);
      assert.ok(Math.hypot(sp.x - p.x, sp.y - p.y) < 0.5, `start mismatch on ${e.net.from}`);
    }
    if (e.net.to.includes('.')) {
      const ep = e.sections.at(-1).endPoint, p = ports.get(e.net.to);
      assert.ok(Math.hypot(ep.x - p.x, ep.y - p.y) < 0.5, `end mismatch on ${e.net.to}`);
    }
  }

  const svg = renderSvg(g, model);
  wellFormed(svg);
  // groups are drawn before blocks (outer rect appears before inner rect, both before R1)
  const iOuter = svg.indexOf('fill="#f0f4f8"');
  const iInner = svg.indexOf('stroke-dasharray="2 2"');
  const iR1 = svg.indexOf('>R1</text>');
  assert.ok(iOuter > 0 && iOuter < iInner && iInner < iR1);

  const ins = await inspect(spec);
  assert.equal(ins.ok, true);
  assert.equal(ins.groups.length, 3);
  assert.deepEqual(ins.groups.find((x) => x.name === 'outer').members, ['b2', 'inner']);

  const insNoGroups = await inspect(CHAIN);
  assert.equal('groups' in insNoGroups, false);
});

test('negative validation: layout, layer, net styles, and groups', () => {
  const errCodes = (spec) => parse(spec).errors.map((e) => e.code);
  assert.ok(errCodes({ ...CHAIN, layout: { direction: 'diagonal' } }).includes('bad-layout'));
  assert.ok(errCodes({ ...CHAIN, layout: { density: 'huge' } }).includes('bad-layout'));
  assert.ok(errCodes({ ...CHAIN, layout: { placement: 'diagonal' } }).includes('bad-layout'));
  assert.ok(errCodes({ ...CHAIN, layout: { spacing: -10 } }).includes('bad-layout'));
  assert.ok(errCodes({ ...CHAIN, layout: { spacing: 5000 } }).includes('bad-layout'));
  assert.ok(errCodes({ ...CHAIN, layout: { elk: { a: 123 } } }).includes('bad-layout'));
  assert.ok(errCodes({ blocks: { a: { type: 'reg', layer: 'middle' } } }).includes('bad-layout'));

  assert.ok(errCodes({ inputs: { a: 1 }, outputs: { z: 1 }, nets: ['a -> z {dotted}'] }).includes('bad-net-style'));
  assert.ok(errCodes({ inputs: { a: 1 }, outputs: { z: 1 }, nets: ['a -> z {color="red"}'] }).includes('bad-net-style'));

  assert.ok(errCodes({ ...CHAIN, groups: { g: { members: ['nope'] } } }).includes('unknown-member'));
  assert.ok(errCodes({ ...CHAIN, groups: { g: { members: ['g'] } } }).includes('bad-group'));
  assert.ok(errCodes({ ...CHAIN, groups: { g1: { groups: ['g2'] }, g2: { groups: ['g1'] } } }).includes('bad-group'));
  assert.ok(errCodes({ ...CHAIN, groups: { g1: { members: ['r1'] }, g2: { members: ['r1'] } } }).includes('member-in-two-groups'));
  assert.ok(errCodes({ ...CHAIN, groups: { r1: { members: ['r2'] } } }).includes('duplicate'));
  assert.ok(parse({ ...CHAIN, groups: { empty: { label: 'Empty', members: [] } } }).warnings.some((w) => w.code === 'empty-group'));
});

test('examples/groups.yaml parses clean and renders well-formed SVG', async () => {
  const text = readFileSync(new URL('../examples/groups.yaml', import.meta.url), 'utf8');
  const r = await render(text);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  wellFormed(r.svg);
});

test('layout placement: straight (default) reduces bends and straightens rd.y -> ro.d vs compact', async () => {
  const text = readFileSync(new URL('../examples/gain_control.yaml', import.meta.url), 'utf8');
  const { model: straightModel, errors } = parse(text);
  assert.deepEqual(errors, []);
  const gStraight = await layout(straightModel);
  const rdToRo = gStraight.edges.find((e) => e.net.from === 'rd.y' && e.net.to === 'ro.d');
  assert.ok(rdToRo, 'expected rd.y -> ro.d edge');
  const rdToRoBends = (rdToRo.sections ?? []).reduce((n, s) => n + (s.bendPoints?.length ?? 0), 0);
  assert.equal(rdToRoBends, 0);

  const straightRes = await render(text);
  const compactRes = await render(`${text}\nlayout: {placement: compact}\n`);
  assert.deepEqual(straightRes.errors, []);
  assert.deepEqual(compactRes.errors, []);
  assert.ok(
    straightRes.metrics.bendCount < compactRes.metrics.bendCount,
    `expected straight (${straightRes.metrics.bendCount}) < compact (${compactRes.metrics.bendCount})`,
  );

  const bad = parse({ ...CHAIN, layout: { placement: 'invalid' } });
  assert.ok(bad.errors.some((e) => e.code === 'bad-layout'));
});
