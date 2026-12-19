// Layout quality metrics over routed polylines ({ group, points: [{x, y}] }) and boxes ({ x0, y0, x1, y1 }).
const EPS = 0.5;
const segs = (pl) => pl.points.slice(1).map((b, i) => [pl.points[i], b]);
const axis = (a, b) => Math.abs(a.y - b.y) < EPS || Math.abs(a.x - b.x) < EPS;
const orient = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);

/** cubic Bezier control points (3n+1, as dot emits them) sampled into a polyline, plus the arrow tip */
export function sampleCurve(cp, tip, steps = 8) {
  const out = [cp[0]];
  for (let i = 0; i + 3 < cp.length; i += 3) for (let k = 1; k <= steps; k++) {
    const t = k / steps, u = 1 - t, w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    out.push({ x: w.reduce((s, c, j) => s + c * cp[i + j].x, 0), y: w.reduce((s, c, j) => s + c * cp[i + j].y, 0) });
  }
  return tip ? [...out, tip] : out;
}

// 2D x-sweep with a static centered y-interval tree: visits every pair of overlapping bboxes without going quadratic on stacked labels/segments.
function sweep(items, visit) {
  const n = items.length;
  if (n <= 32) {
    items.sort((p, q) => p.x0 - q.x0);
    const active = [];
    for (const it of items) {
      let k = 0;
      for (const o of active) if (o.x1 >= it.x0) { active[k++] = o; if (o.y0 <= it.y1 && it.y0 <= o.y1) visit(o, it); }
      active.length = k;
      active.push(it);
    }
    return;
  }
  const valid = [];
  for (let i = 0; i < n; i++) {
    const it = items[i];
    if (Number.isFinite(it.x0) && Number.isFinite(it.x1) && Number.isFinite(it.y0) && Number.isFinite(it.y1)) valid.push(it);
  }
  const vn = valid.length;
  if (vn < 2) return;
  const ys = new Float64Array(vn * 2);
  for (let i = 0; i < vn; i++) {
    const it = valid[i];
    ys[i * 2] = it.y0 <= it.y1 ? it.y0 : it.y1;
    ys[i * 2 + 1] = it.y0 <= it.y1 ? it.y1 : it.y0;
  }
  ys.sort();
  let m = 0;
  for (let i = 0; i < ys.length; i++) if (i === 0 || ys[i] !== ys[i - 1]) ys[m++] = ys[i];
  const rank = (v) => {
    let lo = 0, hi = m - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ys[mid] < v) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  const makeNode = (lo, hi, parent) => ({ lo, hi, mid: (lo + hi) >> 1, parent, left: null, right: null, items: [], sub: 0 });
  const root = makeNode(0, m - 1, null);
  const yLo = new Int32Array(vn), yHi = new Int32Array(vn);
  const nodes = new Array(vn), slots = new Int32Array(vn);
  const ev = new Array(vn * 2);
  for (let i = 0; i < vn; i++) {
    const it = valid[i];
    const x0 = it.x0 <= it.x1 ? it.x0 : it.x1;
    const x1 = it.x0 <= it.x1 ? it.x1 : it.x0;
    yLo[i] = rank(it.y0 <= it.y1 ? it.y0 : it.y1);
    yHi[i] = rank(it.y0 <= it.y1 ? it.y1 : it.y0);
    ev[i * 2] = { x: x0, end: 0, i };
    ev[i * 2 + 1] = { x: x1, end: 1, i };
  }
  // Start events before End events at identical x so touching x1 === x0 overlaps.
  ev.sort((a, b) => (a.x - b.x) || (a.end - b.end));
  const stack = [];
  for (let e = 0; e < ev.length; e++) {
    const { end, i } = ev[e];
    if (end) {
      let u = nodes[i];
      const arr = u.items, pos = slots[i], last = arr.pop();
      if (pos < arr.length) { arr[pos] = last; slots[last] = pos; }
      while (u) { u.sub--; u = u.parent; }
    } else {
      const ql = yLo[i], qh = yHi[i], it = valid[i];
      if (root.sub > 0) {
        stack.length = 0;
        stack.push(root);
        while (stack.length) {
          const u = stack.pop();
          const arr = u.items;
          if (ql <= u.mid && u.mid <= qh) {
            for (let j = 0; j < arr.length; j++) visit(valid[arr[j]], it);
            if (u.left && u.left.sub) stack.push(u.left);
            if (u.right && u.right.sub) stack.push(u.right);
          } else if (qh < u.mid) {
            for (let j = 0; j < arr.length; j++) { const oi = arr[j]; if (yLo[oi] <= qh) visit(valid[oi], it); }
            if (u.left && u.left.sub) stack.push(u.left);
          } else {
            for (let j = 0; j < arr.length; j++) { const oi = arr[j]; if (yHi[oi] >= ql) visit(valid[oi], it); }
            if (u.right && u.right.sub) stack.push(u.right);
          }
        }
      }
      let u = root;
      for (;;) {
        u.sub++;
        if (qh < u.mid) u = u.left ?? (u.left = makeNode(u.lo, u.mid - 1, u));
        else if (ql > u.mid) u = u.right ?? (u.right = makeNode(u.mid + 1, u.hi, u));
        else { nodes[i] = u; slots[i] = u.items.length; u.items.push(i); break; }
      }
    }
  }
}

/** crossings between segments of different groups (orthogonal pairs, or proper intersections of sampled curves); fan-out of one source never counts */
export function edgeCrossings(polylines) {
  const items = polylines.flatMap((pl) => segs(pl).map(([a, b]) => ({ a, b, g: pl.group, x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) })));
  let n = 0;
  sweep(items, (s, t) => {
    if (s.g === t.g) return;
    const { a, b } = s, { a: c, b: d } = t;
    // shortcut: a crossing exactly at a curve sample point is missed; sample finer if counts look low
    if (!axis(a, b) || !axis(c, d)) { if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) n++; return; }
    const ah = Math.abs(a.y - b.y) < EPS, ch = Math.abs(c.y - d.y) < EPS;
    if (ah === ch) return;   // parallel (or collinear overlap): not a crossing
    const [h0, h1, v0, v1] = ah ? [a, b, c, d] : [c, d, a, b];
    const inside = (v, lo, hi) => v > Math.min(lo, hi) + EPS && v < Math.max(lo, hi) - EPS;
    if (inside(v0.x, h0.x, h1.x) && inside(h0.y, v0.y, v1.y)) n++;
  });
  return n;
}

/** direction changes at interior points; a curve counts one bend per 90 degrees of total turning; self-loops don't count */
export function bendCount(polylines) {
  let n = 0;
  for (const { points: p, curved } of polylines.filter((pl) => !pl.loop)) if (curved) {
    let turn = 0, prev = null;
    for (const [a, b] of segs({ points: p })) {
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
      const h = Math.atan2(b.y - a.y, b.x - a.x);
      if (prev != null) turn += Math.abs(Math.atan2(Math.sin(h - prev), Math.cos(h - prev)));
      prev = h;
    }
    n += Math.round(turn / (Math.PI / 2));
  } else for (let i = 1; i + 1 < p.length; i++) {
    const h1 = Math.abs(p[i].y - p[i - 1].y) < EPS, h2 = Math.abs(p[i + 1].y - p[i].y) < EPS;
    if (h1 !== h2) n++;
  }
  return n;
}

/** edges whose end lies behind their start (against the flow direction) */
export const backwardEdges = (polylines, direction = 'right') => polylines.filter(({ points: p, loop }) => {
  if (loop || p.length <= 1) return false;
  const a = p[0], b = p.at(-1);
  return direction === 'left' ? b.x - a.x > EPS : direction === 'down' ? a.y - b.y > EPS : direction === 'up' ? b.y - a.y > EPS : a.x - b.x > EPS;
}).length;

/** strict bbox overlap (touching within EPS is not an overlap); shared with the debug overlay */
export const overlap = (a, b) => a.x0 < b.x1 - EPS && b.x0 < a.x1 - EPS && a.y0 < b.y1 - EPS && b.y0 < a.y1 - EPS;
/** boxes of drawn nodes (I/O text boxes excluded) */
export const blockBoxes = (g) => (g.children ?? []).filter((c) => !c.io).map((c) => ({ x0: c.x, y0: c.y, x1: c.x + c.width, y1: c.y + c.height }));
/** label/label and label/block bbox overlaps */
export function labelCollisions(labels, boxes) {
  let n = 0;
  sweep([...labels.map((b) => ({ ...b, l: true })), ...boxes.map((b) => ({ ...b, l: false }))], (p, q) => { if ((p.l || q.l) && overlap(p, q)) n++; });
  return n;
}

/** FSM: label/label and label/state overlaps from the rotation-aware per-label report (a label pair counts once) */
const fsmLabelCollisions = (rep) => rep.reduce((n, r) => n + r.overlaps.filter((o) => o.startsWith('state ')).length
  + r.overlaps.filter((o) => o.startsWith('label of ')).length / 2, 0);

/** metrics of a laid-out ELK graph `g`; `info` is what renderSvg filled in */
export function computeMetrics(g, info, direction = 'right') {
  const group = (e) => e.net?.from ?? e.transition?.from ?? e.id;
  const polylines = (g.edges ?? []).flatMap((e) => e.curve
    ? [{ group: group(e), curved: true, loop: e.transition.from === e.transition.to, points: sampleCurve(e.curve, e.tip) }]
    : (e.sections ?? []).map((s) => ({ group: group(e), points: [s.startPoint, ...(s.bendPoints ?? []), s.endPoint] })));
  const nodes = g.children.map((c) => ({ id: c.id, x: c.x, y: c.y, width: c.width, height: c.height }));
  return {
    canvas: info.canvas, nodes,
    edgeCrossings: edgeCrossings(polylines), bendCount: bendCount(polylines),
    labelCollisions: info.transitionLabels ? fsmLabelCollisions(info.transitionLabels) : labelCollisions(info.labels, blockBoxes(g)), droppedLabels: info.dropped, backwardEdges: backwardEdges(polylines, direction),
    ...(info.transitionLabels && { transitionLabels: info.transitionLabels }),
  };
}
