import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeCrossings, labelCollisions, overlap } from '../src/metrics.mjs';
import { render } from '../src/index.mjs';

// brute-force reference: the pre-sweep pairwise definitions
const EPS = 0.5, orient = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
const axis = (a, b) => Math.abs(a.y - b.y) < EPS || Math.abs(a.x - b.x) < EPS;
const segs = (pl) => pl.points.slice(1).map((b, i) => [pl.points[i], b]);
function refCrossings(pls) {
  let n = 0;
  for (let i = 0; i < pls.length; i++) for (let j = i + 1; j < pls.length; j++) {
    if (pls[i].group === pls[j].group) continue;
    for (const [a, b] of segs(pls[i])) for (const [c, d] of segs(pls[j])) {
      if (!axis(a, b) || !axis(c, d)) { if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) n++; continue; }
      const ah = Math.abs(a.y - b.y) < EPS, ch = Math.abs(c.y - d.y) < EPS;
      if (ah === ch) continue;
      const [h0, h1, v0, v1] = ah ? [a, b, c, d] : [c, d, a, b];
      const inside = (v, lo, hi) => v > Math.min(lo, hi) + EPS && v < Math.max(lo, hi) - EPS;
      if (inside(v0.x, h0.x, h1.x) && inside(h0.y, v0.y, v1.y)) n++;
    }
  }
  return n;
}
const refLabels = (ls, bs) => ls.reduce((n, l, i) => n + ls.slice(i + 1).filter((o) => overlap(l, o)).length + bs.filter((b) => overlap(l, b)).length, 0);

test('swept crossing and label metrics equal the pairwise definitions', () => {
  let seed = 7;
  const rnd = (m) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return Math.floor((seed / 2 ** 31) * m); };
  for (let k = 0; k < 40; k++) {
    const pls = Array.from({ length: 12 }, () => {
      let p = { x: rnd(200), y: rnd(200) };
      const pts = [p];
      for (let i = 0; i < 4; i++) { p = rnd(3) ? (i % 2 ? { x: p.x, y: rnd(200) } : { x: rnd(200), y: p.y }) : { x: rnd(200), y: rnd(200) }; pts.push(p); }
      return { group: rnd(5), points: pts };
    });
    assert.equal(edgeCrossings(pls), refCrossings(pls));
    const box = () => { const x = rnd(200), y = rnd(200); return { x0: x, y0: y, x1: x + rnd(40), y1: y + rnd(20) }; };
    const ls = Array.from({ length: 15 }, box), bs = Array.from({ length: 8 }, box);
    assert.equal(labelCollisions(ls, bs), refLabels(ls, bs));
  }
});

test('metrics on a 200-state ring stay fast', async () => {
  const n = 200, states = Array.from({ length: n }, (_, i) => `s${i}: {${i ? '' : 'initial: true'}}`).join(', ');
  const tr = Array.from({ length: n }, (_, i) => `"s${i} -> s${(i + 1) % n}: t${i}"`).join(', ');
  const t0 = performance.now();
  const { metrics } = await render(`states: {${states}}\ntransitions: [${tr}]\nlayout: {engine: elk}\n`);
  assert.ok(metrics.edgeCrossings >= 0);
  assert.ok(performance.now() - t0 < 20000);
});

test('debug overlay draws dot curve geometry: control polygon, points, label anchor', async () => {
  const { svg } = await render('states: {A: {initial: true}, B: {}}\ntransitions: ["A -> B: go", B -> A]\n', { debug: true });
  const dbg = svg.slice(svg.indexOf('class="hwdiagram-debug"'));
  assert.equal((dbg.match(/<polyline /g) ?? []).length, 2);
  assert.ok((dbg.match(/<rect [^>]*width="4" height="4" fill="#16a34a"/g) ?? []).length >= 4);
  assert.equal((dbg.match(/<path d="M[^"]*h6M/g) ?? []).length, 1);
});
