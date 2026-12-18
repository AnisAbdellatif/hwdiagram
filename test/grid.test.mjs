import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, layout, render as renderAny } from '../src/index.mjs';
import { layoutGrid } from '../src/grid.mjs';
import { fonts } from '../src/measure.mjs';

// grid is opt-in: force it on every spec in this file (strings keep their own layout keys)
const forceGrid = (x) => typeof x !== 'string' ? { ...x, layout: { engine: 'grid', ...x.layout } }
  : /^layout:\s*\{/m.test(x) ? x.replace(/^layout:\s*\{/m, 'layout: {engine: grid, ') : x + '\nlayout: {engine: grid}\n';
const render = (x) => renderAny(forceGrid(x));
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const DENSE = read('./fixtures/dense.yaml'), TRAFFIC = read('./fixtures/traffic.yaml'), UART = read('../examples/fsm.yaml');
const withLayout = (yaml, lay) => yaml.replace(/^layout:.*$/m, '') + `\nlayout: ${lay}\n`;
const paths = (svg) => svg.match(/<path d="M[^"]*C[^"]*"/g) ?? [];
const finite = (g) => {
  for (const o of [...g.children, ...g.groups]) for (const k of ['x', 'y', 'width', 'height']) assert.ok(Number.isFinite(o[k]), `${o.id}.${k}`);
  for (const e of g.edges) for (const p of [...e.curve, ...(e.labels ?? [])]) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), e.id);
};
const overlaps = (g) => {
  const c = g.children;
  for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) {
    const a = c[i], b = c[j];
    if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) return `${a.id}/${b.id}`;
  }
  return null;
};
const grid = async (yaml) => { const { model, errors } = parse(forceGrid(yaml)); assert.deepEqual(errors, []); return { model, g: await layout(model) }; };
// seeded random FSM: a spanning tree from S0 plus one extra transition per state
const randomFsm = (n, seed = 7) => {
  let s = seed;
  const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const tr = [];
  for (let i = 1; i < n; i++) tr.push(`S${Math.floor(r() * i)} -> S${i} : go${i}`);
  for (let i = 0; i < n; i++) tr.push(`S${i} -> S${Math.floor(r() * n)} : e${i}`);
  return { states: Object.fromEntries(Array.from({ length: n }, (_, i) => [`S${i}`, i ? {} : { initial: true }])), transitions: tr };
};

test('grid: deterministic, one path per transition, no overlapping states, clean metrics on the corpus', async () => {
  for (const yaml of [UART, TRAFFIC, DENSE]) {
    const a = await render(yaml), b = await render(yaml);
    assert.deepEqual(a.errors, []);
    assert.equal(a.svg, b.svg);
    assert.equal(paths(a.svg).length, a.model.transitions.length);
    const { g } = await grid(yaml);
    assert.equal(overlaps(g), null);
    assert.equal(a.metrics.labelCollisions, 0);
    assert.equal(a.metrics.droppedLabels, 0);
    assert.equal(a.metrics.edgeCrossings, 0);
  }
});

test('grid: dense FSM leads with RESET in every reading direction and keeps Burst contiguous', async () => {
  for (const [dir, k, pick] of [['right', 'x', Math.min], ['down', 'y', Math.min], ['left', 'x', Math.max], ['up', 'y', Math.max]]) {
    const { g } = await grid(withLayout(DENSE, `{direction: ${dir}}`));
    finite(g);
    assert.equal(overlaps(g), null, dir);
    const at = (c) => c[k] + (k === 'x' ? c.width : c.height) / 2;   // cell centre: states are centred in their column/row
    const reset = g.children.find((c) => c.id === 'RESET');
    assert.equal(at(reset), pick(...g.children.map(at)), dir);
    const burst = g.groups.find((G) => G.id === 'burst'), members = ['WAIT', 'BEAT', 'STALL', 'LAST'];
    for (const c of g.children) {
      const inBox = c.x >= burst.x && c.x + c.width <= burst.x + burst.width && c.y >= burst.y && c.y + c.height <= burst.y + burst.height;
      assert.equal(inBox, members.includes(c.id), `${dir} ${c.id}`);
    }
  }
});

test('grid: traffic light cycle is drawn as a loop, not a row', async () => {
  const { metrics } = await render(TRAFFIC);
  const ar = metrics.canvas.width / metrics.canvas.height;
  assert.ok(ar > 0.7 && ar < 1.6, String(ar));
});

test('grid: edge cases give finite geometry', async () => {
  const cases = {
    single: { states: { A: { initial: true } } },
    singleLoop: { states: { A: null }, transitions: ['A -> A : x', 'A -> A : y', 'A -> A : "z\\nw"', 'A -> A'] },
    noTransitions: { states: { A: null, B: null, C: null } },
    disconnected: { states: { A: { initial: true }, B: null, C: null, D: null, E: null }, transitions: ['A -> B : a', 'C -> D : c', 'D -> C'] },
    parallel: { states: { A: { initial: true }, B: null }, transitions: ['A -> B : one', 'A -> B : two', 'A -> B', 'B -> A : back'] },
    labels: { states: { A: null, B: null }, transitions: ['A -> B : "line1\\nline2\\nline3"', 'B -> A', 'B -> B : ""'] },
    nested: {
      states: { A: { initial: true }, B: null, C: null, D: null },
      transitions: ['A -> B', 'B -> C', 'C -> D', 'C -> C : spin'],
      groups: { outer: { label: 'Outer', members: ['B'], groups: ['inner'] }, inner: { label: 'Inner\nTwo', members: ['C', 'D'] } },
    },
  };
  for (const [name, spec] of Object.entries(cases)) {
    for (const direction of ['right', 'down', 'left', 'up']) {
      const r = await render({ ...spec, layout: { direction } });
      assert.deepEqual(r.errors, [], name);
      assert.equal(paths(r.svg).length, r.model.transitions.length, name);
      const g = await layout(r.model);
      finite(g);
      assert.equal(overlaps(g), null, name);
    }
  }
  // parallel same-direction transitions get distinct arcs
  const { g } = await grid(cases.parallel);
  const mids = g.edges.map((e) => JSON.stringify(e.curve.map((p) => [Math.round(p.x), Math.round(p.y)])));
  assert.equal(new Set(mids).size, mids.length);
  // nested groups: outer first, enclosing inner
  const { g: n } = await grid(cases.nested);
  assert.deepEqual(n.groups.map((G) => G.id), ['outer', 'inner']);
  const [o, i] = n.groups;
  assert.ok(o.x < i.x && o.y < i.y && o.x + o.width > i.x + i.width && o.y + o.height > i.y + i.height);
});

test('grid: layer hints pin states to the first/last column, wide labels widen their gap', async () => {
  const { g } = await grid({
    states: { A: { initial: true }, B: null, C: { layer: 'first' }, D: { layer: 'last' } },
    transitions: ['A -> B', 'B -> C', 'C -> D', 'D -> A', 'A -> D'],
  });
  const x = Object.fromEntries(g.children.map((c) => [c.id, c.x + c.width / 2]));
  assert.equal(x.C, Math.min(...Object.values(x)));
  assert.equal(x.D, Math.max(...Object.values(x)));

  const label = 'a_very_long_guard_condition && another_one';
  const r = await render({ states: { A: { initial: true }, B: null }, transitions: [`A -> B : ${label}`] });
  const [a, b] = r.metrics.nodes;
  assert.ok(b.x - (a.x + a.width) > label.length * 10 * 0.58, JSON.stringify(r.metrics.nodes));
  assert.equal(r.metrics.labelCollisions, 0);
});

test('grid: engine grid is opt-in and differs from dot; auto keeps main behaviour', async () => {
  const spec = randomFsm(12), grid = await render(spec);
  assert.notEqual(grid.svg, (await renderAny({ ...spec, layout: { engine: 'dot' } })).svg);
  assert.notEqual(grid.svg, (await renderAny(spec)).svg);
});

test('grid: incremental annealing cost matches a full recompute and stays fast', () => {
  const f = fonts(11), size = () => [90, 50];
  for (const yaml of [DENSE, UART]) {
    const { model } = parse(yaml);
    assert.deepEqual(layoutGrid(model, size, f, 'RIGHT'), layoutGrid(model, size, f, 'RIGHT', { fullCost: true }));
  }
  const time = (spec) => { const { model } = parse(spec), t0 = performance.now(); layoutGrid(model, size, f, 'RIGHT'); return performance.now() - t0; };
  const dense = time(DENSE), r20 = time(randomFsm(20));
  assert.ok(dense < 1000, `dense ${dense} ms`);
  assert.ok(r20 < 2500, `20 states ${r20} ms`);
});
