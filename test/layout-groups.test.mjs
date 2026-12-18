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
  assert.match(r.svg, /stroke="#06c" stroke-width="3\.5"[^>]*marker-start="url\(#r\w+-arrc\d+_s\)" marker-end="url\(#r\w+-arrc\d+\)"/);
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

// model fields SPEC may not parse yet (integer/group layers, I/O side) are patched onto a parsed model
const laid = async (spec, patch = () => {}) => {
  const { model, errors } = parse(spec);
  assert.deepEqual(errors, []);
  patch(model);
  const g = await layout(model);
  return { model, g, x: Object.fromEntries(g.children.map((c) => [c.id, c.x + c.width / 2])) };
};
const CH4 = 'inputs: {i: 8}\noutputs: {o: 8}\nblocks: {a: {type: reg}, b: {type: reg}, c: {type: reg}, d: {type: reg}}\nnets: [i -> a.d, a.q -> b.d, b.q -> c.d, c.q -> d.d, d.q -> o]\n';

test('ELK: layer first/last on a block inside a group pins it across the hierarchy (C-64)', async () => {
  const { x } = await laid(CH4.replace('d: {type: reg}}', 'd: {type: reg, layer: first}}') + 'groups: {g: {members: [d]}}\n');
  assert.ok(x.d <= Math.min(x.a, x.b, x.c) && x.d < x.b, JSON.stringify(x));
  const { x: y } = await laid(CH4.replace('a: {type: reg}', 'a: {type: reg, layer: last}') + 'groups: {g: {members: [a, b]}}\n');
  assert.ok(y.a > Math.max(y.c, y.d), JSON.stringify(y));
});

test('ELK fsm: layer and initial reach states inside a group (PAR-10)', async () => {
  const fsm = 'states: {a: {}, b: {}, c: {}, d: {layer: first}, e: {initial: true}}\ntransitions: [e -> a, a -> b, b -> c, c -> d]\ngroups: {g: {members: [d]}, h: {members: [e]}}\nlayout: {engine: elk}\n';
  const { x } = await laid(fsm);
  assert.ok(x.d < Math.min(x.a, x.b, x.c) && x.e < Math.min(x.a, x.b, x.c), JSON.stringify(x));
});

test('ELK: integer layers order blocks as stages; a group layer applies to all members (CI-4)', async () => {
  const par = 'inputs: {i: 8}\noutputs: {o: 8, p: 8}\nblocks: {a: {type: reg}, b: {type: reg}, c: {type: reg}, w: {type: reg}}\nnets: [i -> a.d, i -> b.d, i -> c.d, a.q -> o, b.q -> p, c.q -> w.d]\n';
  const { x } = await laid(par, (m) => { m.blocks.a.layer = 2; m.blocks.b.layer = 0; m.blocks.c.layer = 1; });
  assert.ok(x.b < x.c && x.c < x.a, JSON.stringify(x));
  const { x: y } = await laid(par + 'groups: {g: {members: [a, b]}}\n', (m) => { m.groups.g.layer = 'last'; });
  assert.ok(Math.min(y.a, y.b) > Math.max(y.c, y.w), JSON.stringify(y));
});

test('empty groups are not drawn (C-89)', async () => {
  const { svg, warnings } = await render(CH4 + 'groups: {g: {label: Lonely, members: []}, h: {label: Kept, members: [a]}}\n');
  assert.ok(warnings.some((w) => w.code === 'empty-group'));
  assert.doesNotMatch(svg, /Lonely/);
  assert.match(svg, /Kept/);
});

test('I/O label is drawn and sizes the node; I/O side picks the diagram side (C-20, CI-11)', async () => {
  const hs = 'inputs: {s_valid: 1, s_tready: {width: 1, label: "ready\\n(back)"}}\noutputs: {m: 1}\nblocks: {u: {type: box, ports: {W: [v], E: [r, q]}}}\nnets: [s_valid -> u.v, s_tready -> u.r, u.q -> m]\n';
  const { model, g } = await laid(hs);
  const svg = renderSvg(g, model);
  assert.match(svg, /<tspan[^>]*>ready<\/tspan><tspan[^>]*>\(back\)<\/tspan>/);
  assert.doesNotMatch(svg, /<text[^>]*>s_tready</);
  const node = g.children.find((c) => c.id === 's_tready');
  assert.ok(node.height > g.children.find((c) => c.id === 's_valid').height, 'two-line label is taller');
  const { g: g2, x } = await laid(hs, (m) => { m.ios.s_tready.side = 'E'; });
  assert.ok(x.s_tready > x.u, JSON.stringify(x));
  const io = g2.children.find((c) => c.id === 's_tready');
  assert.ok(io.ports[0].x < 1, 'port faces west, back into the diagram');
  const e = g2.edges.find((x) => x.net.from === 's_tready'), pts = e.sections.flatMap((sc) => [sc.startPoint, sc.endPoint]);
  assert.ok(Math.abs(pts[0].x - (io.x + io.ports[0].x)) < 1, 'wire still starts at the input (drawn source -> sink)');
});

const fail = (r) => r.errors.filter((e) => e.severity !== 'warning');
const pt = (p) => `${Math.round(p.x)},${Math.round(p.y)}`;

test('ELK: a pinned group with connected members lays out, in both modes and at both extremes (CI-4 review #2)', async () => {
  for (const l of ['first', 'last']) {
    const r = await render(`inputs: {x: 1}\nblocks: {a: {type: reg}, b: {type: reg}, z: {type: reg}}\ngroups: {g: {members: [a, b], layer: ${l}}}\nnets: [x -> a.d, a.q -> b.d, b.q -> z.d]\n`);
    assert.deepEqual(fail(r), []);
    const { x } = await laid(`blocks: {a: {type: reg}, b: {type: reg}, z: {type: reg}}\ngroups: {g: {members: [a, b], layer: ${l}}}\nnets: [a.q -> b.d, b.q -> z.d]\n`);
    assert.ok(l === 'first' ? Math.max(x.a, x.b) < x.z : Math.min(x.a, x.b) > x.z, `${l} ${JSON.stringify(x)}`);
    const { x: s } = await laid(`states: {a: {}, b: {}, z: {}}\ngroups: {g: {members: [a, b], layer: ${l}}}\ntransitions: [a -> b, b -> z]\nlayout: {engine: elk}\n`);
    assert.ok(l === 'first' ? Math.max(s.a, s.b) < s.z : Math.min(s.a, s.b) > s.z, `fsm ${l} ${JSON.stringify(s)}`);
  }
});

test('ELK: mixed first/last members and an external predecessor keep the first member first (C-64 review #5)', async () => {
  const { x } = await laid('blocks: {a: {type: reg, layer: first}, b: {type: reg}, c: {type: reg, layer: last}, d: {type: reg}}\ngroups: {g: {members: [a, b, c]}}\nnets: [d.q -> a.d, a.q -> b.d, b.q -> c.d]\n');
  assert.ok(x.a < Math.min(x.b, x.c, x.d) && x.b < x.c, JSON.stringify(x));
  const { x: s } = await laid('states: {a: {layer: first}, b: {}, c: {layer: last}, d: {}}\ngroups: {g: {members: [a, b, c]}}\ntransitions: [d -> a, a -> b, b -> c]\nlayout: {engine: elk}\n');
  assert.ok(s.a < Math.min(s.b, s.c, s.d) && s.b < s.c, JSON.stringify(s));
});

test('ELK: integer stages inside a group hold against descending and ascending edges (CI-4 review #6)', async () => {
  for (const [a, c] of [[2, 0], [0, 2]]) {
    const { x } = await laid(`states: {a: {layer: ${a}}, b: {layer: 1}, c: {layer: ${c}}}\ngroups: {g: {members: [a, b, c]}}\ntransitions: [a -> b, b -> c]\nlayout: {engine: elk}\n`);
    assert.ok(a > c ? x.c < x.b && x.b < x.a : x.a < x.b && x.b < x.c, `${a},${c} ${JSON.stringify(x)}`);
    const { g, x: r } = await laid(`blocks: {a: {type: reg, layer: ${a}}, b: {type: reg, layer: 1}, c: {type: reg, layer: ${c}}}\ngroups: {g: {members: [a, b, c]}}\nnets: [a.q -> b.d, b.q -> c.d]\n`);
    assert.ok(a > c ? r.c < r.a : r.a < r.c, `regs ${a},${c} ${JSON.stringify(r)}`);
    // reversed for ELK, drawn source -> sink again
    const e = g.edges.find((e) => e.net.from === 'a.q');
    assert.deepEqual([e.sources, e.targets], [['a.q'], ['b.d']]);
  }
});

test('ELK: same-side I/O pass-through renders as one wire (CI-11 review #3)', async () => {
  for (const spec of ['inputs: {i: {width: 1, side: E}}\noutputs: {o: 1}\nnets: [i -> o]\n', 'inputs: {i: 1}\noutputs: {o: {width: 1, side: W}}\nnets: [i -> o]\n',
    'inputs: {i: {width: 1, side: E}, j: 1}\noutputs: {o: 1, q: 1, p: {width: 1, side: W}}\nblocks: {r: {type: reg, layer: first}}\nnets: [i -> o, j -> p, j -> r.d, r.q -> q]\n']) {
    const r = await render(spec);
    assert.deepEqual(fail(r), [], spec);
    const { g } = await laid(spec);
    assert.ok(!g.children.some((c) => !c.io && !c.block), 'turn point is not a node');
    const io = Object.fromEntries(g.children.map((c) => [c.id, c]));
    for (const e of g.edges) {
      assert.equal(e.sections.length, 1);
      const [s] = e.sections, port = (n) => io[n] && { x: io[n].x + io[n].ports[0].x, y: io[n].y + io[n].ports[0].y };
      if (io[e.net.from]) assert.equal(pt(s.startPoint), pt(port(e.net.from)), 'starts at the source');
      if (io[e.net.to]) assert.equal(pt(s.endPoint), pt(port(e.net.to)), 'ends at the sink');
      assert.deepEqual(e.junctionPoints?.filter((j) => (s.bendPoints ?? []).slice(1).some((b) => pt(b) === pt(j))) ?? [], [], 'no junction at the turn');
    }
  }
});

test('ELK: a cross-flow I/O side moves the wire to that face (CI-11 review #8)', async () => {
  for (const [dir, side, face] of [['right', 'N', 'y1'], ['right', 'S', 'y0'], ['down', 'W', 'x1'], ['down', 'E', 'x0']]) {
    const { g } = await laid(`inputs: {i: {width: 1, side: ${side}, label: Input label}}\noutputs: {o: 1}\nblocks: {r: {type: reg}}\nnets: [i -> r.d, r.q -> o]\nlayout: {direction: ${dir}}\n`);
    const i = g.children.find((c) => c.id === 'i'), s = g.edges.find((e) => e.net.from === 'i').sections[0].startPoint;
    const want = { x0: i.x, x1: i.x + i.width, y0: i.y, y1: i.y + i.height }[face];
    assert.ok(Math.abs((face[0] === 'x' ? s.x : s.y) - want) < 1, `${dir}/${side}: wire leaves the ${face} face ${pt(s)} ${JSON.stringify(i)}`);
  }
});

test('ELK: flipped edges keep source/target and section metadata (CI-11 review #15)', async () => {
  const { g } = await laid('inputs: {i: {width: 1, side: E}}\noutputs: {o: 1}\nblocks: {r: {type: reg}}\nnets: [i -> r.d, r.q -> o]\n');
  const e = g.edges.find((e) => e.net.from === 'i'), [s] = e.sections;
  assert.deepEqual([e.sources, e.targets, s.incomingShape, s.outgoingShape], [['i:io'], ['r.d'], 'i:io', 'r.d']);
  const i = g.children.find((c) => c.id === 'i');
  assert.ok(Math.abs(s.startPoint.x - (i.x + i.ports[0].x)) < 1);
});

test('ELK: a layer constraint ELK still rejects is dropped instead of failing the layout', async () => {
  const { elkLayout } = await import('../src/layout.mjs');
  const n = (id) => ({ id, width: 20, height: 20, layoutOptions: { 'elk.layered.layering.layerConstraint': 'FIRST' } });
  const byId = new Map([['a', n('a')], ['b', n('b')]]);
  const out = await elkLayout({ id: 'root', layoutOptions: { 'elk.algorithm': 'layered' }, children: [...byId.values()], edges: [{ id: 'e', sources: ['a'], targets: ['b'] }] }, byId);
  assert.ok(out.children.length === 2 && [...byId.values()].some((v) => !v.layoutOptions['elk.layered.layering.layerConstraint']));
});

const lay = async (spec) => layout(parse(spec).model);
const reg = (layer) => ({ type: 'reg', ...(layer !== undefined && { layer }) });

test('H1: a wire turned for both an against-flow I/O and the stages keeps its direction', async () => {
  for (const [spec, from, to] of [
    [{ inputs: { i: { width: 1, side: 'E' } }, outputs: { o: 1 }, blocks: { a: reg(1), b: reg(2) }, groups: { g: { members: ['a', 'i'] } }, nets: ['i -> b.d', 'b.q -> a.d', 'a.q -> o'] }, 'i:io', 'b.d'],
    [{ inputs: { i: 1 }, outputs: { o: { width: 1, side: 'W' } }, blocks: { a: reg(2), b: reg(1) }, groups: { g: { members: ['a', 'o'] } }, nets: ['i -> a.d', 'a.q -> b.d', 'b.q -> o'] }, 'b.q', 'o:io'],
  ]) {
    const g = await lay(spec), e = g.edges.find((x) => x.targets[0] === to);
    assert.equal(e.sources[0], from);
    const n = g.children.find((c) => c.id === to.split(/[.:]/)[0]), end = e.sections[0].endPoint;
    assert.ok(end.x >= n.x - 1 && end.x <= n.x + n.width + 1, `arrow ends at ${to}`);
  }
});

test('H4: ELK hierarchical-port failure retries without model order', async () => {
  const g = await lay({
    inputs: { i: 1, j: { width: 1, side: 'N' } }, outputs: { o: 1, p: { width: 1, side: 'W' } },
    blocks: { a: reg('first'), b: reg(), c: reg(), d: reg(1) },
    groups: { g: { members: ['a', 'd', 'o'] }, h: { members: ['b', 'c'] } },
    nets: ['a.q -> b.d', 'c.q -> d.d', 'i -> o', 'a.q -> p', 'j -> a.d'],
  });
  assert.equal(g.edges.length, 5);
  assert.deepEqual(g.warnings, []);
});

test('H5: a pin ELK rejects is dropped (with a warning) even when names hold quotes; retries stay bounded', async () => {
  for (const p of ['p', "p'x"]) {
    const g = await lay({ blocks: { a: reg(1), b: reg(2), c: reg('last') }, groups: { "g'": { members: ['a', p] } }, outputs: { [p]: 1 }, nets: [`b.q -> ${p}`] });
    assert.equal(g.edges.length, 1);
    assert.match(g.warnings[0].message, new RegExp(`'${p}'`));
  }
  const spec = { blocks: { c: reg('last') }, groups: {}, outputs: {}, nets: [] };
  for (let k = 0; k < 30; k++) {
    Object.assign(spec.blocks, { [`a${k}`]: reg(1), [`b${k}`]: reg(2) });
    spec.outputs[`p${k}`] = 1; spec.groups[`g${k}`] = { members: [`a${k}`, `p${k}`] }; spec.nets.push(`b${k}.q -> p${k}`);
  }
  const g = await lay(spec);
  assert.equal(g.edges.length, 30);
  assert.ok(g.warnings.length <= 3, 'one relaxation per ELK retry, at most 3 that warn');
});

test('H6: a free node between a later and an earlier stage joins the later one instead of crashing ELK', async () => {
  const xs = (g) => Object.fromEntries(g.children.map((c) => [c.id, c.x]));
  for (const spec of [
    { states: { a: { layer: 2 }, b: { layer: 1 }, c: {}, d: { layer: 0 } }, transitions: ['a -> b', 'b -> c', 'c -> d'], layout: { engine: 'elk' } },
    { inputs: { i: 1 }, outputs: { o: 1 }, blocks: { a: reg(2), b: reg(1), c: reg(), d: reg(0) }, nets: ['i -> a.d', 'a.q -> b.d', 'b.q -> c.d', 'c.q -> d.d', 'd.q -> o'] },
  ]) {
    const g = await lay(spec), x = xs(g);
    assert.deepEqual(g.warnings, []);
    assert.ok(x.d < x.b && x.b < x.a, JSON.stringify(x));
    assert.equal(g.edges.find((e) => e.sources[0].startsWith('c')).targets[0][0], 'd', 'c -> d keeps its direction');
  }
});

test('M2/#5: stages ELK folds back inside a group and mixed first/last groups are reported, not silent', async () => {
  const g = await lay({ blocks: { a: reg(4), b: reg(3), c: reg(2), d: reg(1), e: reg(0) }, groups: { g: { members: ['a', 'b', 'c', 'd', 'e'] } }, nets: ['a.q -> b.d', 'b.q -> c.d', 'c.q -> d.d', 'd.q -> e.d'] });
  assert.match(g.warnings.map((w) => w.message).join(), /layer \d is not laid out after the earlier stages/);
  const m = await lay({ blocks: { a: reg('first'), b: reg(), c: reg('last'), d: reg() }, groups: { g: { members: ['a', 'b', 'c'] } }, nets: ['a.q -> b.d', 'b.q -> c.d', 'c.q -> d.d'] });
  assert.match(m.warnings[0].message, /group 'g' holds first and last members/);
  for (const spec of [CHAIN, { ...CHAIN, blocks: { r1: reg(0), r2: reg(1) } }]) assert.deepEqual((await lay(spec)).warnings, []);
});

test('straight placement aligns independent I/O labels with grouped pipeline ports', async () => {
  const { model } = parse(readFileSync(new URL('../examples/cdc_pipeline.yaml', import.meta.url), 'utf8'));
  const g = await layout(model);
  for (const id of ['din_a', 'din_b', 'dout_a', 'dout_b']) {
    const n = g.children.find(n => n.id === id);
    const [s] = g.edges.find(e => e.net.from === id || e.net.to === id).sections;
    assert.equal(s.bendPoints?.length ?? 0, 0, id);
    assert.ok(Math.abs(s.startPoint.y - s.endPoint.y) < 0.01, id);
    assert.ok(Math.abs(n.y + n.height / 2 - s.startPoint.y) < 0.01, id);
  }
  assert.ok(g.edges.find(e => e.net.to === 'fifo_empty').sections[0].bendPoints.length,
    'do not move fifo_empty through the output labels');
});

test('straight placement keeps a detour around the input register', async () => {
  const { model } = parse(readFileSync(new URL('../examples/groups.yaml', import.meta.url), 'utf8'));
  const g = await layout(model);
  const reg = g.children.find(n => n.id === 'in_reg');
  const [s] = g.edges.find(e => e.net.from === 'coeff').sections;
  assert.ok(s.endPoint.y > reg.y && s.endPoint.y < reg.y + reg.height);
  assert.ok(s.startPoint.y > reg.y + reg.height);
  assert.ok(s.bendPoints[0].x > reg.x + reg.width);
});
