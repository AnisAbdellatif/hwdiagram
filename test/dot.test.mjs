import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render } from '../src/index.mjs';

const spec = readFileSync(new URL('../examples/fsm.yaml', import.meta.url), 'utf8').replace(/^layout:.*$/m, '') + '\nlayout: {engine: dot, direction: down}\n';

test('fsm engine dot: curved transitions, self-loops as edges, groups as clusters', async () => {
  const { svg, errors } = await render(spec);
  assert.deepEqual(errors, []);
  const paths = svg.match(/<path d="M[^"]*C[^"]*"/g) ?? [];
  const { model } = await render(spec);
  assert.equal(paths.length, model.transitions.length);   // every transition, self-loops included, is one Bezier path
  assert.match(svg, /Frame Receive/);
  for (const v of svg.match(/-?\d+(\.\d+)?/g)) assert.ok(Number.isFinite(+v));
});

test('engine dot is rejected values-wise like other layout enums', async () => {
  const { errors } = await render('states: {A: {initial: true}}\nlayout: {engine: neato}\n');
  assert.equal(errors[0].code, 'bad-layout');
});

import { sampleCurve, edgeCrossings, bendCount, backwardEdges } from '../src/metrics.mjs';

test('curve metrics: sampling, proper crossings, turning-based bends, loops skipped', async () => {
  const P = (x, y) => ({ x, y });
  const line = sampleCurve([P(0, 0), P(1, 1), P(2, 2), P(3, 3)], P(4, 4));
  assert.deepEqual([line[0], line.at(-2), line.at(-1)], [P(0, 0), P(3, 3), P(4, 4)]);
  assert.ok(line.every((p) => Math.abs(p.x - p.y) < 1e-9));
  const a = { group: 'a', curved: true, points: [P(0, 0), P(10, 10)] }, b = { group: 'b', curved: true, points: [P(0, 10), P(10, 0)] };
  assert.equal(edgeCrossings([a, b]), 1);
  assert.equal(edgeCrossings([a, { group: 'b', curved: true, points: [P(10, 10), P(20, 0)] }]), 0);   // touching end, no crossing
  const quarter = { curved: true, points: sampleCurve([P(0, 0), P(5.5, 0), P(10, 4.5), P(10, 10)]) };
  assert.equal(bendCount([quarter]), 1);
  assert.equal(bendCount([{ ...quarter, loop: true }]), 0);
  assert.equal(backwardEdges([{ loop: true, points: [P(10, 0), P(0, 0)] }, { points: [P(10, 0), P(0, 0)] }]), 1);
});

test('fsm example metrics under dot are non-trivial', async () => {
  const { metrics: m } = await render(readFileSync(new URL('../examples/fsm.yaml', import.meta.url), 'utf8') + '\nlayout: {engine: dot}\n');
  assert.ok(m.bendCount > 0 && m.backwardEdges > 0, JSON.stringify(m));
});

import { layout } from '../src/layout.mjs';
import { renderFsmSvg } from '../src/fsm.mjs';
import { computeMetrics } from '../src/metrics.mjs';

// hand-built fsm model (states/groups the parser may reject, e.g. a backslash, or fields SPEC adds later)
const fsmModel = (states, transitions, groups = {}, layout = {}) => {
  const parent = {};
  for (const g of Object.values(groups)) for (const m of g.members) parent[m] = g.name;
  return {
    mode: 'fsm', theme: {}, layout: { engine: 'dot', ...layout }, parent, groups,
    states: Object.fromEntries(Object.entries(states).map(([name, s]) => [name, { name, label: name, shape: 'ellipse', ...s }])),
    transitions: transitions.map(([from, to, label = null], i) => ({ from, to, label, index: i + 1 })),
  };
};
const xOf = (g) => Object.fromEntries(g.children.map((c) => [c.id, c.x + c.width / 2]));

test('dot: backslashes in state and group names survive (synthetic dot ids)', async () => {
  const m = fsmModel({ 'a\\b': { initial: true }, c: {} }, [['a\\b', 'c', 'x\\y']], { 'g\\x': { name: 'g\\x', label: 'G\\X', members: ['c'] } });
  const g = await layout(m);
  assert.deepEqual(g.children.map((c) => c.id).sort(), ['a\\b', 'c']);
  assert.equal(g.groups[0].group.name, 'g\\x');
  const svg = renderFsmSvg(g, m);
  assert.match(svg, />a\\b</);
  assert.match(svg, />G\\X</);
});

test('dot: first/last/initial and group layers apply to states inside groups (newrank)', async () => {
  const m = fsmModel({ a: {}, b: {}, c: {}, d: { layer: 'first' }, e: { initial: true } },
    [['e', 'a'], ['a', 'b'], ['b', 'c'], ['c', 'd']], { g: { name: 'g', label: 'g', members: ['d', 'e'] } });
  const x = xOf(await layout(m));
  assert.ok(x.d <= Math.min(x.a, x.b, x.c) && x.e <= Math.min(x.a, x.b, x.c), JSON.stringify(x));
  const m2 = fsmModel({ a: { initial: true }, b: {}, c: {}, d: {} }, [['a', 'b'], ['a', 'c'], ['c', 'd']],
    { g: { name: 'g', label: 'g', members: ['b'], layer: 'last' } });
  const x2 = xOf(await layout(m2));
  assert.ok(x2.b >= Math.max(x2.a, x2.c, x2.d), JSON.stringify(x2));
});

test('dot: integer layers order states as stages', async () => {
  const m = fsmModel({ x: { layer: 0 }, y: { layer: 1 }, z: { layer: 2 }, w: { layer: 1 } }, [['x', 'z'], ['x', 'y']]);
  const x = xOf(await layout(m));
  assert.ok(x.x < x.y && x.y < x.z, JSON.stringify(x));
  assert.ok(Math.abs(x.y - x.w) < 1, 'same layer, same rank');
});

test('dot: density and spacing change separation; labels reserve the measured box, never dot font metrics', async () => {
  const w = async (l) => (await layout(fsmModel({ a: { initial: true }, b: {}, c: {} }, [['a', 'b'], ['a', 'c']], {}, l))).children
    .reduce((m, c) => Math.max(m, c.x + c.width), 0);
  assert.ok(await w({ density: 'compact' }) < await w({}));
  assert.ok(await w({}) < await w({ density: 'wide' }));
  assert.ok(await w({ spacing: 300 }) > await w({}) + 200);
  const long = 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW';
  const m = fsmModel({ a: { initial: true }, b: {} }, [['a', 'b', long], ['b', 'a', long]], {}, { direction: 'down' });
  m.theme = { fontSize: 1e308 };   // would put an exponent in the dot source; now a clear error
  await assert.rejects(layout(m), /out of range for the dot engine|larger than the dot engine supports/);
  m.theme = {};
  const g = await layout(m), info = {};
  renderFsmSvg(g, m, info);
  assert.equal(computeMetrics(g, info, 'down').labelCollisions, 0);
});

test('smallest fontSize keeps transition labels visible', async () => {
  const { svg, errors } = await render('theme: {fontSize: 6}\nstates: {A: {initial: true}, B: {}}\ntransitions: ["A -> B: go"]\n');
  assert.deepEqual(errors, []);
  assert.match(svg, /font-size="5"[^>]*>go</);
});

test('dot: grouped initial/first/last states and integer stages hold against opposing transitions (C-58, CI-4 review #4/#7)', async () => {
  const { parse } = await import('../src/spec.mjs');
  const at = async (yaml) => { const { model, errors } = parse(yaml); assert.deepEqual(errors, []); return xOf(await layout(model)); };
  const G = 'groups: {g: {members: [a, b, c]}}\ntransitions: [a -> b, b -> c]\n';
  for (const c of ['{initial: true}', '{layer: first}']) {
    const x = await at(`states: {a: {}, b: {}, c: ${c}}\n${G}`);
    assert.ok(x.c < Math.min(x.a, x.b), `c ${c}: ${JSON.stringify(x)}`);
  }
  const l = await at(`states: {a: {initial: true, layer: last}, b: {}, c: {}}\n${G}`);
  assert.ok(l.a > Math.max(l.b, l.c), JSON.stringify(l));
  for (const g of ['', 'groups: {g: {members: [a, c]}}\n']) {
    const x = await at(`states: {a: {layer: 2}, b: {layer: 1}, c: {layer: 0}}\ntransitions: [a -> b, b -> c]\n${g}`);
    assert.ok(x.c < x.b && x.b < x.a, `${g} ${JSON.stringify(x)}`);
  }
  const s = await at('states: {a: {layer: 0}, b: {layer: 0}, c: {layer: 1}}\ngroups: {g: {members: [a, b]}}\ntransitions: [a -> b, b -> c]\n');
  assert.ok(Math.abs(s.a - s.b) < 1 && s.c > s.a, `same stage, same rank inside a group: ${JSON.stringify(s)}`);
});

test('dot: a label box beyond the dot table limit is a clear layout error, not a collapsed label (review #13)', async () => {
  const yaml = (n) => `theme: {fontSize: 72}\nstates: {a: {initial: true}, b: {}}\ntransitions: ["a -> b: ${'W'.repeat(n)}"]\n`;
  const big = await render(yaml(940));
  assert.equal(big.errors[0]?.code, 'layout-failed');
  assert.match(big.errors[0].message, /larger than the dot engine supports/);
  const ok = await render(yaml(900));
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.metrics.labelCollisions, 0);
});

test('dot: a transition dot drops under the stages is laid out again without them, with a warning (review H3)', async () => {
  const { parse } = await import('../src/spec.mjs'), { layout } = await import('../src/layout.mjs');
  const g = await layout(parse({ states: { a: { layer: 0 }, b: {}, c: {}, d: { layer: 1 } }, groups: { g: { members: ['a', 'c'], layer: 1 }, h: { members: ['g', 'b'] } }, transitions: ['a -> b', 'd -> c', 'd -> c: more'] }).model);
  assert.deepEqual(g.edges.map((e) => e.id), ['t0', 't1', 't2']);
  assert.ok(g.edges.every((e) => e.curve.length >= 4));
  assert.match(g.warnings[0].message, /stages dropped/);
});

test('dot: a free state between a later and an earlier stage does not flip the stages (review M1)', async () => {
  const { parse } = await import('../src/spec.mjs'), { layout } = await import('../src/layout.mjs');
  const g = await layout(parse({ states: { a: { layer: 1 }, b: {}, c: { layer: 0 } }, transitions: ['a -> b', 'b -> c'] }).model);
  const x = Object.fromEntries(g.children.map((c) => [c.id, c.x]));
  assert.ok(x.c < x.a && x.a < x.b, JSON.stringify(x));
  assert.deepEqual(g.warnings, []);
});

test('circular & auto FSM engine: topology detection, auto selection, explicit circular, radial initial arrow', async () => {
  const { parse } = await import('../src/spec.mjs');
  const { isCyclicFsm } = await import('../src/dot.mjs');

  const ring = {
    states: { IDLE: { initial: true, shape: 'circle' }, FETCH: { shape: 'circle' }, EXEC: { shape: 'circle' }, WB: { shape: 'circle' } },
    transitions: ['IDLE -> FETCH : req', 'FETCH -> EXEC : ok', 'EXEC -> EXEC : stall', 'EXEC -> WB : done', 'WB -> IDLE : ack', 'EXEC -> IDLE : err {dashed}'],
  };
  const pipe = {
    states: { S0: { initial: true }, S1: null, S2: null, S3: null },
    transitions: ['S0 -> S1 : a', 'S1 -> S2 : b', 'S2 -> S3 : c'],
  };

  assert.equal(isCyclicFsm(parse(ring).model).isCyclic, true);
  assert.equal(isCyclicFsm(parse(pipe).model).isCyclic, false);

  // auto (default): cyclic ring -> circular, acyclic pipeline -> dot
  const gRing = await layout(parse(ring).model);
  assert.equal(gRing.engine, 'circular');
  assert.equal(gRing.edges.length, 6);

  const gPipe = await layout(parse(pipe).model);
  assert.equal(gPipe.engine, 'dot');

  // explicit direction or layer forces dot even on a cyclic FSM
  const gDir = await layout(parse({ ...ring, layout: { direction: 'down' } }).model);
  assert.equal(gDir.engine, 'dot');
  const gLayer = await layout(parse({ ...ring, states: { ...ring.states, WB: { shape: 'circle', layer: 'last' } } }).model);
  assert.equal(gLayer.engine, 'dot');

  // explicit circular works on both acyclic and grouped FSMs, and warns if direction is set
  const rCirc = await render({ ...pipe, layout: { engine: 'circular', direction: 'right' } });
  assert.deepEqual(rCirc.errors, []);
  assert.ok(rCirc.warnings.some((w) => w.code === 'ignored-option' && w.path === 'layout.direction'));
  assert.ok(rCirc.svg.includes('r="3"'));

  // ring renders cleanly with 0 crossings, 0 label collisions, and 0 label-vs-edge overlaps
  const rRing = await render(ring);
  assert.deepEqual(rRing.errors, []);
  assert.equal(rRing.metrics.edgeCrossings, 0);
  assert.equal(rRing.metrics.labelCollisions, 0);
  const { segHitsBox } = await import('../src/dot.mjs');
  const { DEFAULT_THEME, measure, fonts, extraH } = await import('../src/measure.mjs');
  const f = fonts(DEFAULT_THEME.fontSize);
  const polys = gRing.edges.map((e) => sampleCurve(e.curve, e.tip));
  for (const e of gRing.edges) {
    const str = e.transition.label, lb = e.labels?.[0];
    if (!str || !lb) continue;
    const hw = measure(str, f.bus) / 2, hh = (extraH(str, f.bus) + 1.3 * f.bus) / 2;
    const box = { x0: lb.x - hw, x1: lb.x + hw, y0: lb.y - hh, y1: lb.y + hh };
    for (const pts of polys) for (let k = 1; k < pts.length; k++) {
      assert.equal(segHitsBox(pts[k - 1], pts[k], box), false, `label '${str}' overlaps an edge`);
    }
  }
});

test('group shapes: circle and ellipse outlines + validation', async () => {
  const { parse } = await import('../src/spec.mjs');
  const bad = parse({ states: { A: null, B: null }, transitions: ['A -> B'], groups: { g: { shape: 'circl', members: ['A'] } } });
  assert.equal(bad.errors[0].code, 'bad-option');
  assert.equal(bad.errors[0].suggestion, 'circle');

  const spec = {
    layout: { engine: 'circular' },
    states: { A: { initial: true, shape: 'circle' }, B1: { shape: 'circle' }, B2: { shape: 'circle' }, C: { shape: 'circle' } },
    transitions: ['A -> B1', 'B1 -> B2', 'B2 -> B1', 'B2 -> C'],
    groups: { B: { label: 'State B', shape: 'circle', members: ['B1', 'B2'] } },
  };
  const rCircle = await render(spec);
  assert.deepEqual(rCircle.errors, []);
  assert.match(rCircle.svg, /class="hwdiagram-group"[^>]*>.*?<circle /);
  assert.ok(rCircle.svg.includes('State B'));

  const rEllipse = await render({ ...spec, groups: { B: { label: 'State B', shape: 'ellipse', members: ['B1', 'B2'] } } });
  assert.deepEqual(rEllipse.errors, []);
  assert.match(rEllipse.svg, /class="hwdiagram-group"[^>]*>.*?<ellipse /);
});
