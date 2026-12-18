// FSM layout (layout.engine: grid): states on grid cells placed by seeded simulated annealing, transitions as
// straight lines or arcs, self-loops on the freest side, labels placed greedily. Returns layoutDot's graph shape.
import { measure, extraH } from './measure.mjs';
import { stateLayer } from './dot.mjs';

const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const cross = (a, b, c, d) => {   // proper segment intersection
  const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
};
// integer cost terms: incremental sums stay exact, so annealing decisions match a full recompute bit for bit
const Q = (v) => Math.round(v * 1024);
const THRU = Q(8), CROSS = Q(5), OUTSIDER = Q(12);

/**
 * Grid placement in a canonical frame where "forward" = +column. links: [from, to] state indices (no loops);
 * groups: descendant-state index lists; layer[i]: 'first'|'last'|undefined; ux/uy: cell pitch (row pitch of the
 * final drawing = 1); vert: columns become rows in the final drawing. full: recompute the whole cost every move (test hook).
 */
function place(n, links, initial, groups, layer, { ux, uy, vert }, full) {
  const distinctStages = new Set(layer.filter((l) => typeof l === 'number')).size;
  const hasFirst = layer.includes('first'), hasLast = layer.includes('last');
  const minCols = distinctStages + (hasFirst ? 1 : 0) + (hasLast ? 1 : 0);
  const C = Math.max(Math.ceil(Math.sqrt(2 * n)) + 1, minCols + 1);
  const pairs = [...new Set(links.map(([a, b]) => (a < b ? `${a}|${b}` : `${b}|${a}`)))].map((k) => k.split('|').map(Number));
  const np = pairs.length, PA = pairs.map((p) => p[0]), PB = pairs.map((p) => p[1]);
  const pairsOf = Array.from({ length: n }, () => []), linksOf = Array.from({ length: n }, () => []);
  pairs.forEach(([a, b], p) => { pairsOf[a].push(p); pairsOf[b].push(p); });
  links.forEach(([a, b], l) => { linksOf[a].push(l); linksOf[b].push(l); });
  const depth = Array(n).fill(Infinity), adj = Array.from({ length: n }, () => []);
  for (const [a, b] of links) adj[a].push(b);
  if (initial >= 0) { depth[initial] = 0; const q = [initial]; while (q.length) { const a = q.shift(); for (const b of adj[a]) if (depth[b] === Infinity) { depth[b] = depth[a] + 1; q.push(b); } } }
  const inG = groups.map((g) => { const s = new Uint8Array(n); for (const m of g) s[m] = 1; return s; });
  const col = new Int32Array(n), row = new Int32Array(n), X = new Float64Array(n), Y = new Float64Array(n);
  const bx0 = new Float64Array(np), bx1 = new Float64Array(np), by0 = new Float64Array(np), by1 = new Float64Array(np);   // pair bboxes
  const set = (i, c, r) => {
    col[i] = c; row[i] = r; X[i] = c * ux; Y[i] = r * uy;
    for (const p of pairsOf[i]) { const a = PA[p], b = PB[p]; bx0[p] = Math.min(X[a], X[b]); bx1[p] = Math.max(X[a], X[b]); by0[p] = Math.min(Y[a], Y[b]); by1[p] = Math.max(Y[a], Y[b]); }
  };

  const lenT = (p) => Q(Math.hypot(X[PA[p]] - X[PB[p]], Y[PA[p]] - Y[PB[p]]));
  const thruT = (p, w) => {   // edge through a node: node centre within 0.4 of the segment
    const a = PA[p], b = PB[p];
    if (w === a || w === b || X[w] < bx0[p] - 0.4 || X[w] > bx1[p] + 0.4 || Y[w] < by0[p] - 0.4 || Y[w] > by1[p] + 0.4) return 0;
    const dx = X[b] - X[a], dy = Y[b] - Y[a], t = Math.max(0, Math.min(1, ((X[w] - X[a]) * dx + (Y[w] - Y[a]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(X[a] + t * dx - X[w], Y[a] + t * dy - Y[w]) < 0.4 ? THRU : 0;
  };
  const o = (p, q, r) => Math.sign((X[q] - X[p]) * (Y[r] - Y[p]) - (Y[q] - Y[p]) * (X[r] - X[p]));
  const crossT = (p, q) => {
    const a = PA[p], b = PB[p], c = PA[q], d = PB[q];
    if (bx1[p] < bx0[q] || bx1[q] < bx0[p] || by1[p] < by0[q] || by1[q] < by0[p] || a === c || a === d || b === c || b === d) return 0;
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0 ? CROSS : 0;
  };
  const fwdT = ([a, b]) => { const d = X[b] - X[a]; return Q(d < 0 ? 0.25 : -0.3 * d / (1 + Math.min(depth[a], 9))); };   // early edges read forward
  // Pre-bucket numeric layers once so glob() computes exact inter-layer violation cost in O(n + K*C) instead of O(n^2)
  const numLayerBuckets = (() => {
    const byVal = new Map();
    for (let i = 0; i < n; i++) {
      if (typeof layer[i] !== 'number') continue;
      let list = byVal.get(layer[i]);
      if (!list) byVal.set(layer[i], list = []);
      list.push(i);
    }
    return [...byVal.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
  })();
  const layerCnt = new Int32Array(C);
  const layerGeCnt = new Int32Array(C);
  const layerGeSum = new Int32Array(C);
  const glob = () => {   // O(n) terms: extent, aspect, area, initial at the reading start, layer hints, group contiguity
    let c0 = 1e9, c1 = -1e9, r0 = 1e9, r1 = -1e9;
    for (let i = 0; i < n; i++) { c0 = Math.min(c0, col[i]); c1 = Math.max(c1, col[i]); r0 = Math.min(r0, row[i]); r1 = Math.max(r1, row[i]); }
    const W = (c1 - c0) * ux + ux, H = (r1 - r0) * uy + uy, ar = vert ? H / W : W / H;
    let s = Q(0.15 * W * H + 4 * Math.max(0, Math.log(ar / 1.9), Math.log(1.2 / ar)));
    if (initial >= 0) s += Q(3 * ((col[initial] - c0) + 0.3 * (row[initial] - r0)));
    for (let i = 0; i < n; i++) {
      if (layer[i] === 'first') s += Q(6 * (col[i] - c0));
      else if (layer[i] === 'last') s += Q(6 * (c1 - col[i]));
    }
    if (numLayerBuckets.length >= 2) {
      layerCnt.fill(0);
      let violSum = 0;
      for (let b = 0; b < numLayerBuckets.length; b++) {
        const bucket = numLayerBuckets[b];
        if (b > 0) {
          let runCnt = 0, runSum = 0;
          for (let c = C - 1; c >= 0; c--) {
            runCnt += layerCnt[c];
            runSum += layerCnt[c] * c;
            layerGeCnt[c] = runCnt;
            layerGeSum[c] = runSum;
          }
          for (let k = 0; k < bucket.length; k++) {
            const cj = col[bucket[k]];
            violSum += layerGeSum[cj] + (1 - cj) * layerGeCnt[cj];
          }
        }
        for (let k = 0; k < bucket.length; k++) layerCnt[col[bucket[k]]]++;
      }
      if (violSum > 0) s += Q(6 * violSum);
    }
    groups.forEach((g, k) => {   // contiguous groups: no outsider inside the members' bbox
      let gx0 = 1e9, gx1 = -1e9, gy0 = 1e9, gy1 = -1e9;
      for (const m of g) { gx0 = Math.min(gx0, col[m]); gx1 = Math.max(gx1, col[m]); gy0 = Math.min(gy0, row[m]); gy1 = Math.max(gy1, row[m]); }
      for (let w = 0; w < n; w++) if (!inG[k][w] && col[w] >= gx0 && col[w] <= gx1 && row[w] >= gy0 && row[w] <= gy1) s += OUTSIDER;
      s += Q(0.3 * ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) - g.length));
    });
    return s;
  };
  // cached pair terms: lengths, through-node flags (pair x node), crossings (pair x pair), forward terms
  const LEN = new Int32Array(np), TH = new Int32Array(np * n), CR = new Int32Array(np * np), FW = new Int32Array(links.length);
  const mark = new Int32Array(np), lmark = new Int32Array(links.length), ALL = Array.from({ length: n }, (_, i) => i);
  let epoch = 0;
  /** change of every pair/link term involving a node of M since the cache was last written; write: store the new values */
  const delta = (M, write) => {
    let s = 0, v;
    const touched = [];
    epoch++;
    for (const m of M) for (const p of pairsOf[m]) if (mark[p] !== epoch) { mark[p] = epoch; touched.push(p); }
    for (const p of touched) {
      v = lenT(p); s += v - LEN[p]; if (write) LEN[p] = v;
      for (let w = 0, k = p * n; w < n; w++, k++) { v = thruT(p, w); s += v - TH[k]; if (write) TH[k] = v; }
      for (let q = 0; q < np; q++) if (mark[q] !== epoch || q > p) { v = crossT(p, q); s += v - CR[p * np + q]; if (write) CR[p * np + q] = CR[q * np + p] = v; }
    }
    if (touched.length < np) for (let p = 0; p < np; p++) if (mark[p] !== epoch) for (const m of M) { v = thruT(p, m); s += v - TH[p * n + m]; if (write) TH[p * n + m] = v; }
    for (const m of M) for (const l of linksOf[m]) if (lmark[l] !== epoch) { lmark[l] = epoch; v = fwdT(links[l]); s += v - FW[l]; if (write) FW[l] = v; }
    return s;
  };

  let best = null, bestC = Infinity;
  for (let restart = 0; restart < 4; restart++) {
    const rnd = rng(1234 + restart), occ = new Int32Array(C * C).fill(-1);
    for (let i = 0; i < n; i++) { set(i, i % C, Math.floor(i / C)); occ[i] = i; }
    for (const A of [LEN, TH, CR, FW]) A.fill(0);
    let g = glob(), cur = g + delta(ALL, !full);   // full mode never writes the cache, so delta(ALL) is the whole pair cost
    const iters = 6000 + 600 * n;
    for (let it = 0; it < iters; it++) {
      const T = 3 * Math.pow(0.002, it / iters);
      const i = Math.floor(rnd() * n), c = Math.floor(rnd() * C), r = Math.floor(rnd() * C), j = occ[r * C + c];
      if (j === i) continue;
      const oc = col[i], or = row[i], M = j < 0 ? [i] : [i, j];
      set(i, c, r); if (j >= 0) set(j, oc, or);
      const ng = glob(), nc = full ? ng + delta(ALL, false) : cur - g + ng + delta(M, false);
      if (nc <= cur || rnd() < Math.exp((cur - nc) / 1024 / T)) { if (!full) delta(M, true); cur = nc; g = ng; occ[r * C + c] = i; occ[or * C + oc] = j; }
      else { set(i, oc, or); if (j >= 0) set(j, c, r); }
    }
    if (cur < bestC) { bestC = cur; best = Array.from(col, (c, i) => [c, row[i]]); }
  }
  // compress empty rows/cols
  const cols = [...new Set(best.map((p) => p[0]))].sort((a, b) => a - b), rows = [...new Set(best.map((p) => p[1]))].sort((a, b) => a - b);
  return best.map(([c, r]) => [cols.indexOf(c), rows.indexOf(r)]);
}

// ---------- geometry helpers ----------
const inside = (nd, p, pad = 0) => {
  const rx = nd.w / 2 + pad, ry = nd.h / 2 + pad, dx = p.x - nd.cx, dy = p.y - nd.cy;
  return nd.ell ? (dx / rx) ** 2 + (dy / ry) ** 2 < 1 : Math.abs(dx) < rx && Math.abs(dy) < ry;
};
const boundary = (nd, a) => {
  const c = Math.cos(a), s = Math.sin(a), rx = nd.w / 2, ry = nd.h / 2;
  const k = nd.ell ? 1 / Math.hypot(c / rx, s / ry) : Math.min(rx / Math.abs(c || 1e-9), ry / Math.abs(s || 1e-9));
  return { x: nd.cx + c * k, y: nd.cy + s * k };
};
const bez = ([p0, p1, p2, p3], t) => {
  const u = 1 - t;
  return { x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x, y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y };
};
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const split = (P, t) => {   // de Casteljau -> [left, right]
  const a = lerp(P[0], P[1], t), b = lerp(P[1], P[2], t), c = lerp(P[2], P[3], t), d = lerp(a, b, t), e = lerp(b, c, t), m = lerp(d, e, t);
  return [[P[0], a, d, m], [m, e, c, P[3]]];
};
const sub = (P, t0, t1) => { const r = split(P, t0)[1]; return split(r, (t1 - t0) / (1 - t0))[0]; };
const samples = (P, k = 24) => Array.from({ length: k + 1 }, (_, i) => bez(P, i / k));
const boxHit = (b, p) => p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1;
const boxOv = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const grow = (b, d) => ({ x0: b.x0 - d, x1: b.x1 + d, y0: b.y0 - d, y1: b.y1 + d });
const box = (nd) => ({ x0: nd.cx - nd.w / 2, x1: nd.cx + nd.w / 2, y0: nd.cy - nd.h / 2, y1: nd.cy + nd.h / 2 });
const loopCurve = (nd, th, k) => {
  const d = 0.38, L = 42 + 16 * k, p0 = boundary(nd, th - d), p3 = boundary(nd, th + d), w = 0.55;
  return [p0, { x: p0.x + Math.cos(th - w) * L, y: p0.y + Math.sin(th - w) * L }, { x: p3.x + Math.cos(th + w) * L, y: p3.y + Math.sin(th + w) * L }, p3];
};
const loopLabel = (P, th, lw, lh) => {
  const apex = bez(P, 0.5), c = Math.cos(th), s = Math.sin(th), off = Math.abs(c) * lw / 2 + Math.abs(s) * lh / 2 + 3;
  const x = apex.x + c * off, y = apex.y + s * off;
  return { x0: x - lw / 2, x1: x + lw / 2, y0: y - lh / 2, y1: y + lh / 2 };
};
const SIDES = [[-Math.PI / 2, 0], [Math.PI / 2, 0.3], [0, 0.6], [Math.PI, 0.6]];   // loop side, preference cost (top first)
const ARROW = { RIGHT: Math.PI, DOWN: -Math.PI / 2, LEFT: 0, UP: Math.PI / 2 };   // side the initial arrow enters from

/** model: parsed fsm model; size(state) -> [w, h] px; f: font sizes; dir: ELK direction. Same graph shape as layoutDot. */
export function layoutGrid(model, size, f, dir, test = {}) {
  const names = Object.keys(model.states), n = names.length, idx = new Map(names.map((nm, i) => [nm, i]));
  const trs = model.transitions;
  const links = trs.filter((t) => t.from !== t.to).map((t) => [idx.get(t.from), idx.get(t.to)]);
  const lsize = (tr) => [measure(tr.label ?? '', f.bus) + 10, f.bus + extraH(tr.label, f.bus) + 6];
  const sizes = names.map((nm) => size(model.states[nm]));

  // groups: descendant states via model.parent (nested groups included); depth orders outer before inner
  const up = (m) => { const out = []; for (let p = model.parent?.[m]; p && out.length < 64; p = model.parent[p]) out.push(p); return out; };
  const groupList = Object.keys(model.groups ?? {}).map((g) => ({ g, depth: up(g).length, mem: names.flatMap((nm, i) => (up(nm).includes(g) ? [i] : [])) }))
    .filter((G) => G.mem.length);

  // ---------- 1. placement (canonical frame), then map cells to the drawing direction ----------
  const vert = dir === 'DOWN' || dir === 'UP', flip = dir === 'LEFT' || dir === 'UP';
  const lay = model.layout ?? {};
  const DENS = { compact: [64, 58], normal: [90, 80], wide: [124, 108] };
  const [dHG, dVG] = DENS[lay.density] ?? DENS.normal;
  const HG = lay.spacing != null ? Math.max(40, Math.round(lay.spacing * 1.5)) : dHG;
  const VG = lay.spacing != null ? Math.max(36, Math.round(lay.spacing * 1.35)) : dVG;   // minimum gaps between cells (room for labels / loops)
  const avg = (k) => sizes.reduce((s, z) => s + z[k], 0) / n, ratio = (avg(0) + HG) / (avg(1) + VG);
  const layer = names.map((nm) => stateLayer(model, model.states[nm]));
  const cells = place(n, links, names.findIndex((nm) => model.states[nm].initial), groupList.map((G) => G.mem), layer,
    vert ? { ux: 1, uy: ratio, vert } : { ux: ratio, uy: 1, vert }, test.fullCost);
  const warnings = [];
  for (let i = 0; i < n; i++) {
    if (typeof layer[i] !== 'number') continue;
    for (let j = 0; j < n; j++) {
      if (typeof layer[j] === 'number' && layer[i] < layer[j] && cells[i][0] >= cells[j][0]) {
        warnings.push({ code: 'layout-relaxed', severity: 'warning', message: `layer ${layer[j]} is not laid out after layer ${layer[i]} in grid layout`, path: 'layout', line: null, col: null });
        break;
      }
    }
    if (warnings.length) break;
  }
  const maxC = Math.max(...cells.map((p) => p[0]));
  const pos = cells.map(([c, r]) => { const fc = flip ? maxC - c : c; return vert ? [r, fc] : [fc, r]; });

  // ---------- 2. cell geometry: gaps sized to the labels that sit in them ----------
  const nC = Math.max(...pos.map((p) => p[0])) + 1, nR = Math.max(...pos.map((p) => p[1])) + 1;
  const colW = Array(nC).fill(0), rowH = Array(nR).fill(0);
  pos.forEach(([c, r], i) => { colW[c] = Math.max(colW[c], sizes[i][0]); rowH[r] = Math.max(rowH[r], sizes[i][1]); });
  const hg = Array(nC).fill(HG), vg = Array(nR).fill(VG);   // hg[c]: gap between column c and c + 1
  const need = (gaps, a, b, v) => {   // the gap(s) around a transition's midpoint must fit its label
    const lo = Math.min(a, b), hi = Math.max(a, b), m = (lo + hi) / 2;
    for (let g = lo; g < hi; g++) if (Math.abs(g + 0.5 - m) <= 0.5) gaps[g] = Math.max(gaps[g], v);
  };
  trs.forEach((tr) => {
    if (tr.from === tr.to || !tr.label) return;
    const [ca, ra] = pos[idx.get(tr.from)], [cb, rb] = pos[idx.get(tr.to)], [lw, lh] = lsize(tr);
    need(hg, ca, cb, lw + 24); need(vg, ra, rb, lh + 24);
  });
  let nodes;
  const geom = () => {
    const xs = [0], ys = [0];
    for (let c = 1; c < nC; c++) xs[c] = xs[c - 1] + colW[c - 1] + hg[c - 1];
    for (let r = 1; r < nR; r++) ys[r] = ys[r - 1] + rowH[r - 1] + vg[r - 1];
    nodes = names.map((nm, i) => {
      const [w, h] = sizes[i], [c, r] = pos[i], s = model.states[nm];
      return { name: nm, w, h, cx: xs[c] + colW[c] / 2, cy: ys[r] + rowH[r] / 2, ell: s.shape === 'ellipse' || s.shape === 'circle', s, c, r };
    });
  };
  geom();

  // ---------- 3. self-loops on the freest side, against straight centre-to-centre proxies ----------
  const sides = [];   // [transition index, state index, side angle, index on that state]
  {
    const straight = links.map(([a, b]) => { const A = nodes[a], B = nodes[b]; return { A, B, pts: samples([{ x: A.cx, y: A.cy }, { x: A.cx, y: A.cy }, { x: B.cx, y: B.cy }, { x: B.cx, y: B.cy }], 16) }; });
    const gcx = nodes.reduce((s, nd) => s + nd.cx, 0) / n, gcy = nodes.reduce((s, nd) => s + nd.cy, 0) / n;
    const count = new Map(), chosen = [];
    trs.forEach((tr, i) => {
      if (tr.from !== tr.to) return;
      const a = idx.get(tr.from), nd = nodes[a], k = count.get(a) ?? 0; count.set(a, k + 1);
      const dirs = straight.filter((e) => e.A === nd || e.B === nd).map((e) => { const o = e.A === nd ? e.B : e.A; return Math.atan2(o.cy - nd.cy, o.cx - nd.cx); });
      let best, bc = Infinity;
      for (const [th, pref] of SIDES) {
        let c = pref - 1.2 * Math.cos(th - Math.atan2(nd.cy - gcy, nd.cx - gcx)) * (Math.hypot(nd.cy - gcy, nd.cx - gcx) > 1);
        for (const d of dirs) c += Math.max(0, Math.cos(d - th)) ** 2 * 6;
        if (nd.s.initial && Math.cos(th - ARROW[dir]) > 0.9) c += 50;
        const P = loopCurve(nd, th, k), [lw, lh] = lsize(tr), lab = loopLabel(P, th, lw, lh), pts = samples(P, 12);
        for (const o of nodes) if (o !== nd) { for (const p of pts) if (inside(o, p, 8)) c += 10; if (boxOv(lab, box(o)) > 0) c += 10; }
        for (const R of straight) for (const p of [...R.pts, ...pts]) if (boxHit(grow(lab, 6), p)) c += 3;
        for (const R of straight) for (const p of pts) for (const q of R.pts) if (Math.hypot(p.x - q.x, p.y - q.y) < 10) c += 2;
        for (const L of chosen) if (L.a === a && L.th === th) c += 4;
        if (c < bc) { bc = c; best = th; }
      }
      chosen.push({ a, th: best }); sides.push([i, a, best, k]);
    });
  }
  // loops facing an inner gap widen it to fit loop + label, then geometry is rebuilt
  for (const [i, a, th, k] of sides) {
    const [lw, lh] = lsize(trs[i]), ext = 0.75 * (42 + 16 * k) + 15, { c, r } = nodes[a];
    if (th === 0 && c < nC - 1) hg[c] = Math.max(hg[c], ext + lw + 12);
    if (th === Math.PI && c > 0) hg[c - 1] = Math.max(hg[c - 1], ext + lw + 12);
    if (th > 1 && r < nR - 1) vg[r] = Math.max(vg[r], ext + lh + 12);
    if (th < -1 && r > 0) vg[r - 1] = Math.max(vg[r - 1], ext + lh + 12);
  }
  const padTop = (g) => Math.round(f.title + extraH(model.groups[g].label, f.title) + 18);
  for (const G of groupList) {   // group borders and titles sit in the gaps around the group: add their room on top
    const cs = G.mem.map((m) => pos[m][0]), rs = G.mem.map((m) => pos[m][1]), c0 = Math.min(...cs), c1 = Math.max(...cs), r0 = Math.min(...rs), r1 = Math.max(...rs);
    if (c0 > 0) hg[c0 - 1] += 18;
    if (c1 < nC - 1) hg[c1] += 18;
    if (r0 > 0) vg[r0 - 1] += padTop(G.g);
    if (r1 < nR - 1) vg[r1] += 18;
  }
  geom();
  const loops = sides.map(([i, a, th, k]) => {
    const nd = nodes[a], P = loopCurve(nd, th, k), [lw, lh] = lsize(trs[i]);
    return { P, th, nd, tr: trs[i], i, lab: loopLabel(P, th, lw, lh), pts: samples(P) };
  });

  // ---------- 4. routing: straight or symmetric arcs; bend chosen to avoid nodes, loops and parallel twins ----------
  const pairSet = new Set(links.map(([a, b]) => `${a}>${b}`));
  const routed = [];
  const curveFor = (A, B, k) => {
    const dx = B.cx - A.cx, dy = B.cy - A.cy, L = Math.hypot(dx, dy), nx = -dy / L, ny = dx / L;
    const M = { x: (A.cx + B.cx) / 2 + nx * k * L, y: (A.cy + B.cy) / 2 + ny * k * L };
    const full = [{ x: A.cx, y: A.cy }, lerp({ x: A.cx, y: A.cy }, M, 2 / 3), lerp({ x: B.cx, y: B.cy }, M, 2 / 3), { x: B.cx, y: B.cy }];
    let t0 = 0, t1 = 1;
    while (t0 < 0.5 && inside(A, bez(full, t0))) t0 += 0.005;
    while (t1 > 0.5 && inside(B, bez(full, t1))) t1 -= 0.005;
    return sub(full, t0, t1);
  };
  trs.forEach((tr, i) => {
    if (tr.from === tr.to) return;
    const a = idx.get(tr.from), b = idx.get(tr.to), A = nodes[a], B = nodes[b];
    const cands = pairSet.has(`${b}>${a}`) ? [0.12, 0.25, 0.4] : [0, 0.15, -0.15, 0.3, -0.3, 0.45, -0.45];   // paired: bend to own side -> lens
    let best, bc = Infinity;
    for (const k of cands) {
      const P = curveFor(A, B, k), pts = samples(P), mid = pts[12];
      let c = Math.abs(k) * 3;
      for (const nd of nodes) if (nd !== A && nd !== B) for (const p of pts) if (inside(nd, p, 10)) c += 20;
      for (const R of routed) {
        for (let s = 1; s < pts.length; s += 2) for (let q = 1; q < R.pts.length; q += 2) if (cross(pts[s - 1], pts[s], R.pts[q - 1], R.pts[q])) c += 2;
        if (((R.A === A && R.B === B) || (R.A === B && R.B === A)) && Math.hypot(R.pts[12].x - mid.x, R.pts[12].y - mid.y) < 12) c += 100;   // a parallel twin took this arc
      }
      for (const L of loops) { const gb = grow(L.lab, 4); for (const p of pts) if (boxHit(gb, p) || L.pts.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 8)) c += 6; }
      if (c < bc) { bc = c; best = { P, pts }; }
    }
    routed.push({ ...best, tr, i, A, B });
  });

  // ---------- 5. group boxes: descendants' states and loops, inner groups first so outer ones enclose them ----------
  const boxes = new Map();
  for (const G of [...groupList].sort((p, q) => q.depth - p.depth)) {
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    const add = (b) => { x0 = Math.min(x0, b.x0); x1 = Math.max(x1, b.x1); y0 = Math.min(y0, b.y0); y1 = Math.max(y1, b.y1); };
    for (const m of G.mem) add(box(nodes[m]));
    for (const l of loops) if (G.mem.includes(idx.get(l.nd.name))) { if (l.tr.label) add(l.lab); for (const p of l.pts) add({ x0: p.x, x1: p.x, y0: p.y, y1: p.y }); }
    for (const [h, b] of boxes) if (up(h).includes(G.g)) add({ x0: b.x, x1: b.x + b.width, y0: b.y, y1: b.y + b.height });
    const top = padTop(G.g);
    boxes.set(G.g, { id: G.g, x: x0 - 18, y: y0 - top, width: x1 - x0 + 36, height: y1 - y0 + 18 + top, group: model.groups[G.g] });
  }
  const groups = [...groupList].sort((p, q) => p.depth - q.depth).map((G) => boxes.get(G.g));

  // ---------- 6. labels: greedy candidate search along each curve ----------
  const placed = loops.filter((l) => l.tr.label).map((l) => l.lab), all = [...routed, ...loops], labOf = new Map();
  for (const e of routed) {
    if (!e.tr.label) continue;
    const [lw, lh] = lsize(e.tr);
    let best, bc = Infinity;
    for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74]) for (const side of [1, -1]) {
      const p = bez(e.P, t), q = bez(e.P, Math.min(1, t + 0.01)), L = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const nx = -(q.y - p.y) / L * side, ny = (q.x - p.x) / L * side, off = Math.abs(nx) * lw / 2 + Math.abs(ny) * lh / 2 + 2;
      const x = p.x + nx * off, y = p.y + ny * off, b = { x0: x - lw / 2, x1: x + lw / 2, y0: y - lh / 2, y1: y + lh / 2 };
      let c = Math.abs(t - 0.5) * 4 + (side === 1 ? 0 : 0.2);
      for (const nd of nodes) c += boxOv(b, box(nd)) * 0.5;
      for (const o of placed) c += boxOv(b, o) * 0.5;
      for (const o of all) for (const s of o.pts) if (boxHit(b, s)) c += o === e ? 2 : 3;
      for (const G of groups) {   // label straddling a group border
        const gx1 = G.x + G.width, gy1 = G.y + G.height, ox = b.x1 > G.x && b.x0 < gx1, oy = b.y1 > G.y && b.y0 < gy1;
        if ((ox && ((b.y0 < G.y && b.y1 > G.y) || (b.y0 < gy1 && b.y1 > gy1))) || (oy && ((b.x0 < G.x && b.x1 > G.x) || (b.x0 < gx1 && b.x1 > gx1)))) c += 3;
      }
      const gb = grow(b, 8);
      for (const o of all) if (o !== e && o.pts.some((s) => boxHit(gb, s))) c += 3;   // label nearer another edge than its own
      if (c < bc) { bc = c; best = b; }
    }
    placed.push(best); labOf.set(e, best);
  }

  const center = (b) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, width: 0, height: 0 });
  return {
    id: 'root', mode: 'fsm', engine: 'grid', warnings,
    children: nodes.map((nd) => ({ id: nd.name, x: nd.cx - nd.w / 2, y: nd.cy - nd.h / 2, width: nd.w, height: nd.h, state: nd.s })),
    groups,
    edges: [...routed.map((e) => ({ id: `t${e.i}`, transition: e.tr, curve: e.P, ...(labOf.get(e) && { labels: [center(labOf.get(e))] }) })),
      ...loops.map((l) => ({ id: `t${l.i}`, transition: l.tr, curve: l.P, ...(l.tr.label && { labels: [center(l.lab)] }) }))]
      .sort((p, q) => +p.id.slice(1) - +q.id.slice(1)),
    selfLoops: [],
  };
}
