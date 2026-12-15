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

/** crossings between segments of different groups (orthogonal pairs, or proper intersections of sampled curves); fan-out of one source never counts */
export function edgeCrossings(polylines) {
  let n = 0;
  for (let i = 0; i < polylines.length; i++) for (let j = i + 1; j < polylines.length; j++) {
    if (polylines[i].group === polylines[j].group) continue;
    for (const [a, b] of segs(polylines[i])) for (const [c, d] of segs(polylines[j])) {
      // shortcut: a crossing exactly at a curve sample point is missed; sample finer if counts look low
      if (!axis(a, b) || !axis(c, d)) { if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) n++; continue; }
      const ah = Math.abs(a.y - b.y) < EPS, ch = Math.abs(c.y - d.y) < EPS;
      if (ah === ch) continue;   // parallel (or collinear overlap): not a crossing
      const [h0, h1, v0, v1] = ah ? [a, b, c, d] : [c, d, a, b];
      const inside = (v, lo, hi) => v > Math.min(lo, hi) + EPS && v < Math.max(lo, hi) - EPS;
      if (inside(v0.x, h0.x, h1.x) && inside(h0.y, v0.y, v1.y)) n++;
    }
  }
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

const overlap = (a, b) => a.x0 < b.x1 - EPS && b.x0 < a.x1 - EPS && a.y0 < b.y1 - EPS && b.y0 < a.y1 - EPS;
/** label/label and label/block bbox overlaps */
export function labelCollisions(labels, boxes) {
  let n = 0;
  labels.forEach((l, i) => {
    for (let j = i + 1; j < labels.length; j++) if (overlap(l, labels[j])) n++;
    for (const b of boxes) if (overlap(l, b)) n++;
  });
  return n;
}

/** metrics of a laid-out ELK graph `g`; `info` is what renderSvg filled in */
export function computeMetrics(g, info, direction = 'right') {
  const group = (e) => e.net?.from ?? e.transition?.from ?? e.id;
  const polylines = (g.edges ?? []).flatMap((e) => e.curve
    ? [{ group: group(e), curved: true, loop: e.transition.from === e.transition.to, points: sampleCurve(e.curve, e.tip) }]
    : (e.sections ?? []).map((s) => ({ group: group(e), points: [s.startPoint, ...(s.bendPoints ?? []), s.endPoint] })));
  const nodes = g.children.map((c) => ({ id: c.id, x: c.x, y: c.y, width: c.width, height: c.height }));
  const boxes = g.children.filter((c) => !c.io).map((c) => ({ x0: c.x, y0: c.y, x1: c.x + c.width, y1: c.y + c.height }));
  return {
    canvas: info.canvas, nodes,
    edgeCrossings: edgeCrossings(polylines), bendCount: bendCount(polylines),
    labelCollisions: labelCollisions(info.labels, boxes), droppedLabels: info.dropped, backwardEdges: backwardEdges(polylines, direction),
  };
}
