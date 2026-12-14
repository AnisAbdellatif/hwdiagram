// Layout quality metrics over routed polylines ({ group, points: [{x, y}] }) and boxes ({ x0, y0, x1, y1 }).
const EPS = 0.5;
const segs = (pl) => pl.points.slice(1).map((b, i) => [pl.points[i], b]);

/** crossings between orthogonal segments of different groups (fan-out of one source shares trunks and never counts) */
export function edgeCrossings(polylines) {
  let n = 0;
  for (let i = 0; i < polylines.length; i++) for (let j = i + 1; j < polylines.length; j++) {
    if (polylines[i].group === polylines[j].group) continue;
    for (const [a, b] of segs(polylines[i])) for (const [c, d] of segs(polylines[j])) {
      const ah = Math.abs(a.y - b.y) < EPS, ch = Math.abs(c.y - d.y) < EPS;
      if (ah === ch) continue;   // parallel (or collinear overlap): not a crossing
      const [h0, h1, v0, v1] = ah ? [a, b, c, d] : [c, d, a, b];
      const inside = (v, lo, hi) => v > Math.min(lo, hi) + EPS && v < Math.max(lo, hi) - EPS;
      if (inside(v0.x, h0.x, h1.x) && inside(h0.y, v0.y, v1.y)) n++;
    }
  }
  return n;
}

/** direction changes at interior points */
export function bendCount(polylines) {
  let n = 0;
  for (const { points: p } of polylines) for (let i = 1; i + 1 < p.length; i++) {
    const h1 = Math.abs(p[i].y - p[i - 1].y) < EPS, h2 = Math.abs(p[i + 1].y - p[i].y) < EPS;
    if (h1 !== h2) n++;
  }
  return n;
}

/** edges whose end lies behind their start (against the flow direction) */
export const backwardEdges = (polylines, direction = 'right') => polylines.filter(({ points: p }) => {
  if (p.length <= 1) return false;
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
  const polylines = (g.edges ?? []).flatMap((e) => (e.sections ?? []).map((s) => ({
    group: e.net?.from ?? e.transition?.from ?? e.id, points: [s.startPoint, ...(s.bendPoints ?? []), s.endPoint],
  })));
  const nodes = g.children.map((c) => ({ id: c.id, x: c.x, y: c.y, width: c.width, height: c.height }));
  const boxes = g.children.filter((c) => !c.io).map((c) => ({ x0: c.x, y0: c.y, x1: c.x + c.width, y1: c.y + c.height }));
  return {
    canvas: info.canvas, nodes,
    edgeCrossings: edgeCrossings(polylines), bendCount: bendCount(polylines),
    labelCollisions: labelCollisions(info.labels, boxes), droppedLabels: info.dropped, backwardEdges: backwardEdges(polylines, direction),
  };
}
