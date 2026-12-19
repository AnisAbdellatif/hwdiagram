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

const r1 = (v) => Math.round(v * 10) / 10;
const boxOf = (a, b, pad = 0) => ({ x0: Math.min(a.x, b.x) - pad, y0: Math.min(a.y, b.y) - pad, x1: Math.max(a.x, b.x) + pad, y1: Math.max(a.y, b.y) + pad });
const segHitsBox = (a, b, box, pad = EPS) => {
  const x0 = box.x0 + pad, x1 = box.x1 - pad, y0 = box.y0 + pad, y1 = box.y1 - pad;
  if (x0 >= x1 || y0 >= y1) return null;
  if (Math.abs(a.y - b.y) < EPS) {
    if (a.y > y0 && a.y < y1 && Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1) {
      return { x: r1((Math.max(Math.min(a.x, b.x), x0) + Math.min(Math.max(a.x, b.x), x1)) / 2), y: r1(a.y) };
    }
    return null;
  }
  if (Math.abs(a.x - b.x) < EPS) {
    if (a.x > x0 && a.x < x1 && Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1) {
      return { x: r1(a.x), y: r1((Math.max(Math.min(a.y, b.y), y0) + Math.min(Math.max(a.y, b.y), y1)) / 2) };
    }
    return null;
  }
  // Liang-Barsky clip for diagonal segments
  const dx = b.x - a.x, dy = b.y - a.y;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (Math.abs(p) < 1e-9) { if (q <= 0) return null; }
    else {
      const r = q / p;
      if (p < 0) { if (r >= t1) return null; if (r > t0) t0 = r; }
      else { if (r <= t0) return null; if (r < t1) t1 = r; }
    }
  }
  const tm = (t0 + t1) / 2;
  return { x: r1(a.x + dx * tm), y: r1(a.y + dy * tm) };
};

// In unit-circle coordinates the closest point on the segment is inside iff it crosses the ellipse.
function segHitsEllipse(a, b, cx, cy, rx, ry) {
  const x = (a.x - cx) / rx, y = (a.y - cy) / ry;
  const dx = (b.x - a.x) / rx, dy = (b.y - a.y) / ry;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(x * dx + y * dy) / len2)) : 0;
  if ((x + t * dx) ** 2 + (y + t * dy) ** 2 >= 1) return null;
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

function pathHitsState(pts, n) {
  // Keep the 2px clearance at state outlines. Check every segment, including straight two-point paths.
  const x0 = n.x + 2, y0 = n.y + 2, x1 = n.x + n.width - 2, y1 = n.y + n.height - 2;
  if (x1 <= x0 || y1 <= y0) return null;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (Math.max(a.x, b.x) <= x0 || Math.min(a.x, b.x) >= x1 ||
        Math.max(a.y, b.y) <= y0 || Math.min(a.y, b.y) >= y1) continue;
    let hit;
    if (n.shape === 'rect') hit = segHitsBox(a, b, { x0, y0, x1, y1 }, 0);
    else if (n.shape === 'rounded') {
      // The SVG uses a 10px corner radius. The inset leaves 8px arcs.
      const r = Math.min(8, rx, ry);
      hit = segHitsBox(a, b, { x0: x0 + r, y0, x1: x1 - r, y1 }, 0)
        ?? segHitsBox(a, b, { x0, y0: y0 + r, x1, y1: y1 - r }, 0);
      for (const x of [x0 + r, x1 - r]) for (const y of [y0 + r, y1 - r]) hit ??= segHitsEllipse(a, b, x, y, r, r);
    } else if (n.shape === 'circle') {
      const r = Math.min(rx, ry);
      hit = segHitsEllipse(a, b, cx, cy, r, r);
    } else hit = segHitsEllipse(a, b, cx, cy, rx, ry);
    if (hit) return hit;
  }
  return null;
}

// Collapse consecutive collinear same-direction segments so bend checks measure full straight runs.
const mergeRuns = (segs) => {
  const runs = [];
  for (const [a, b] of segs) {
    const prev = runs.at(-1);
    if (prev && Math.hypot(a.x - prev[1].x, a.y - prev[1].y) < EPS) {
      const dx1 = prev[1].x - prev[0].x, dy1 = prev[1].y - prev[0].y;
      const dx2 = b.x - a.x, dy2 = b.y - a.y;
      const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
      if (l1 > 0 && l2 > 0 && Math.abs(dx1 * dy2 - dy1 * dx2) <= EPS * Math.max(l1, l2) && dx1 * dx2 + dy1 * dy2 >= 0) {
        prev[1] = b;
        continue;
      }
    }
    runs.push([a, b]);
  }
  return runs;
};

/** structured layout/geometry issues from post-anchor rendered geometry (cached on info.issues) */
export function auditGeometry(g, info = {}) {
  if (info.issues) return info.issues;
  const issues = [];
  const audit = info.audit;
  if (audit) {
    const pk = audit.pk ?? ((p) => `${r1(p.x)},${r1(p.y)}`);
    const seenHit = new Set(), seenNode = new Set(), seenStem = new Set(), seenStub = new Set(), seenCol = new Set(), seenLbl = new Set();
    const edgeSegs = [];
    const segItems = [];
    const edgeByKey = new Map();
    for (const e of audit.edges ?? []) {
      const nn = `${e.net.from}${e.net.fromSlice ?? ''} -> ${e.net.to}${e.net.toSlice ?? ''}`;
      const srcId = e.net.from.split('.')[0], dstId = e.net.to.split('.')[0];
      const all = [];
      for (const s of e.sections ?? []) {
        const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i], b = pts[i + 1];
          if (Math.hypot(b.x - a.x, b.y - a.y) >= 0.5) all.push([a, b]);
        }
      }
      const runs = mergeRuns(all);
      const rec = { e, nn, srcId, dstId, segs: all, runs, endKey: runs.length ? pk(runs.at(-1)[1]) : '' };
      edgeSegs.push(rec);
      edgeByKey.set(nn, rec);
      for (const [a, b] of runs) segItems.push({ kind: 'seg', rec, a, b, ...boxOf(a, b, 0.5) });
    }
    const bubbles = new Set((audit.anchors ?? []).filter((a) => a.bubble).map((a) => pk(a)));
    for (const { nn, runs } of edgeSegs) {
      if (runs.length <= 1) continue;
      for (const [end, run, pt] of [['from', runs[0], runs[0][0]], ['to', runs.at(-1), runs.at(-1)[1]]]) {
        if (!bubbles.has(pk(pt))) continue;
        const [a, b] = run, L = Math.hypot(b.x - a.x, b.y - a.y), k = `${nn}|${end}`;
        if (L < 4 && !seenStub.has(k)) {
          seenStub.add(k);
          const bend = end === 'from' ? b : a;
          issues.push({
            code: 'short-bubble-stub', severity: 'warning',
            message: `${nn} (${end}) bends ${r1(L)}px ${end === 'from' ? 'after' : 'before'} inversion bubble (min 4px)`,
            at: { x: r1(bend.x), y: r1(bend.y) }, items: [nn], box: boxOf(a, b, 2),
          });
        }
      }
    }
    // short-arrow-stem: measure the full collinear run entering the arrowhead (handles split straight runs)
    const arrowItems = [];
    for (const ar of audit.arrows ?? []) {
      const rec = (ar.edgeIdx != null ? edgeSegs[ar.edgeIdx] : null) ?? edgeByKey.get(ar.net);
      const run = rec?.runs.length ? (ar.end === 'from' ? rec.runs[0] : rec.runs.at(-1)) : null;
      const fromPt = run ? (ar.end === 'from' ? run[1] : run[0]) : ar.from;
      const stemLen = run ? Math.hypot(run[1].x - run[0].x, run[1].y - run[0].y) : Math.hypot(ar.tip.x - ar.from.x, ar.tip.y - ar.from.y);
      const hasBend = rec ? rec.runs.length > 1 : false;
      const minStem = ar.arrowLen + 4;
      if (hasBend && stemLen < minStem) {
        const k = `${ar.net}|${ar.end}`;
        if (!seenStem.has(k)) {
          seenStem.add(k);
          issues.push({
            code: 'short-arrow-stem', severity: 'warning',
            message: `${ar.net} (${ar.end}) bends ${r1(stemLen)}px before arrowhead (min ${r1(minStem)}px)`,
            at: { x: r1(fromPt.x), y: r1(fromPt.y) }, items: [ar.net], box: boxOf(fromPt, ar.tip, 2),
          });
        }
      }
      arrowItems.push({ kind: 'arrow', ar, tipKey: pk(ar.tip), x0: ar.x0, y0: ar.y0, x1: ar.x1, y1: ar.y1 });
    }
    const blockItems = (g.children ?? []).filter((c) => !c.io).map((n) => ({ kind: 'node', n, x0: n.x, y0: n.y, x1: n.x + n.width, y1: n.y + n.height }));
    const labelItems = (info.labels ?? []).map((lb, li) => ({ kind: 'label', lb, li, x0: lb.x0, y0: lb.y0, x1: lb.x1, y1: lb.y1 }));
    // Single swept pass for wire-hits-arrow, wire-hits-node, wire-hits-label, and collinear-overlap
    sweep([...segItems, ...arrowItems, ...blockItems, ...labelItems], (p, q) => {
      if (p.kind === 'seg' && q.kind === 'seg') {
        const A = p.rec, B = q.rec;
        if (A.e.net.from === B.e.net.from) return;
        const sharedTo = A.e.net.to === B.e.net.to && (pk(p.a) === A.endKey || pk(p.b) === A.endKey) && (pk(q.a) === B.endKey || pk(q.b) === B.endKey);
        if (sharedTo) return;
        const ck = A.nn < B.nn ? `${A.nn}|${B.nn}` : `${B.nn}|${A.nn}`;
        if (seenCol.has(ck)) return;
        for (const [ax, cross] of [['y', 'x'], ['x', 'y']]) {
          if (Math.abs(p.a[ax] - p.b[ax]) < EPS && Math.abs(q.a[ax] - q.b[ax]) < EPS && Math.abs(p.a[ax] - q.a[ax]) < EPS) {
            const lo = Math.max(Math.min(p.a[cross], p.b[cross]), Math.min(q.a[cross], q.b[cross]));
            const hi = Math.min(Math.max(p.a[cross], p.b[cross]), Math.max(q.a[cross], q.b[cross]));
            if (hi - lo > 2) {
              seenCol.add(ck);
              const cVal = p.a[ax], mid = (lo + hi) / 2;
              issues.push({
                code: 'collinear-overlap', severity: 'warning',
                message: `${A.nn} and ${B.nn} overlap collinearly for ${r1(hi - lo)}px at ${ax}=${r1(cVal)}`,
                at: ax === 'y' ? { x: r1(mid), y: r1(cVal) } : { x: r1(cVal), y: r1(mid) },
                items: [A.nn, B.nn],
                box: ax === 'y' ? { x0: lo, y0: cVal - 2, x1: hi, y1: cVal + 2 } : { x0: cVal - 2, y0: lo, x1: cVal + 2, y1: hi },
              });
            }
            break;
          }
        }
        return;
      }
      const seg = p.kind === 'seg' ? p : q.kind === 'seg' ? q : null;
      const other = seg === p ? q : p;
      if (!seg) return;
      if (other.kind === 'arrow') {
        const ar = other.ar, k = `${seg.rec.nn}|${ar.net}|${ar.end}`;
        if (seenHit.has(k) || pk(seg.a) === other.tipKey || pk(seg.b) === other.tipKey) return;
        const hit = segHitsBox(seg.a, seg.b, ar);
        if (hit) {
          seenHit.add(k);
          issues.push({
            code: 'wire-hits-arrow', severity: 'warning',
            message: `${seg.rec.nn} crosses arrowhead of ${ar.net} (${ar.end}) at (${hit.x}, ${hit.y})`,
            at: hit, items: [seg.rec.nn, ar.net], box: { x0: ar.x0, y0: ar.y0, x1: ar.x1, y1: ar.y1 },
          });
        }
      } else if (other.kind === 'node') {
        const n = other.n, k = `${seg.rec.nn}|${n.id}`;
        if (n.id === seg.rec.srcId || n.id === seg.rec.dstId || seenNode.has(k)) return;
        const hit = segHitsBox(seg.a, seg.b, other, 1);
        if (hit) {
          seenNode.add(k);
          issues.push({
            code: 'wire-hits-node', severity: 'warning',
            message: `${seg.rec.nn} passes through block '${n.id}' at (${hit.x}, ${hit.y})`,
            at: hit, items: [seg.rec.nn, n.id], box: { x0: other.x0, y0: other.y0, x1: other.x1, y1: other.y1 },
          });
        }
      } else if (other.kind === 'label') {
        const k = `${seg.rec.nn}|${other.li}`;
        if (seenLbl.has(k)) return;
        const hit = segHitsBox(seg.a, seg.b, other.lb, 1);
        if (hit) {
          seenLbl.add(k);
          issues.push({
            code: 'wire-hits-label', severity: 'warning',
            message: `${seg.rec.nn} crosses label box at (${hit.x}, ${hit.y})`,
            at: hit, items: [seg.rec.nn], box: other.lb,
          });
        }
      }
    });
  }
  // FSM: transition segments entering a non-incident state shape
  if (info.auditFsm) {
    const { paths, nodes } = info.auditFsm;
    for (const pl of paths) {
      if (!pl.tr) continue;
      const nm = `${pl.tr.from} -> ${pl.tr.to}`;
      for (const n of nodes) {
        if (n.id === pl.tr.from || n.id === pl.tr.to) continue;
        const hit = pathHitsState(pl.pts, n);
        if (hit) {
          issues.push({
            code: 'edge-hits-state', severity: 'warning',
            message: `${nm} passes through state '${n.id}' at (${r1(hit.x)}, ${r1(hit.y)})`,
            at: { x: r1(hit.x), y: r1(hit.y) }, items: [nm, n.id],
            box: { x0: n.x, y0: n.y, x1: n.x + n.width, y1: n.y + n.height },
          });
        }
      }
    }
  }
  for (const { signal, label, box } of info.droppedBusLabels ?? []) {
    issues.push({
      code: 'dropped-label', severity: 'warning',
      message: `bus label '${label}' on signal '${signal}' does not fit. Increase time.width, shorten the label or narrow the time window.`,
      at: { x: r1((box.x0 + box.x1) / 2), y: r1((box.y0 + box.y1) / 2) }, items: [signal, label], box,
    });
  }
  // text clipping against enclosing cell/block bounds or viewBox
  for (const ck of info.clipChecks ?? []) {
    const { box, bounds, name } = ck;
    if (box.x0 < bounds.x0 - 0.5 || box.x1 > bounds.x1 + 0.5 || box.y0 < bounds.y0 - 0.5 || box.y1 > bounds.y1 + 0.5) {
      issues.push({
        code: 'text-clip', severity: 'warning',
        message: `text '${name}' overflows its container bounds`,
        at: { x: r1((box.x0 + box.x1) / 2), y: r1((box.y0 + box.y1) / 2) }, items: [name], box,
      });
    }
  }
  if (info.viewBox) {
    const vb = info.viewBox;
    for (const lb of info.labels ?? []) {
      if (lb.x0 < vb.x0 - 0.5 || lb.x1 > vb.x1 + 0.5 || lb.y0 < vb.y0 - 0.5 || lb.y1 > vb.y1 + 0.5) {
        issues.push({
          code: 'text-clip', severity: 'warning',
          message: `label extends outside viewBox at (${r1((lb.x0 + lb.x1) / 2)}, ${r1((lb.y0 + lb.y1) / 2)})`,
          at: { x: r1((lb.x0 + lb.x1) / 2), y: r1((lb.y0 + lb.y1) / 2) }, items: [], box: lb,
        });
      }
    }
  }
  if (info.transitionLabels) {
    for (const r of info.transitionLabels) {
      for (const o of r.overlaps) {
        // labelReport lists both directions. Emit the pair only on the lower transition index.
        const pair = /^label of transition #(\d+)$/.exec(o);
        if (pair ? r.transition >= Number(pair[1]) : !o.startsWith('state ')) continue;
        issues.push({
          code: 'label-collision', severity: 'warning',
          message: `label '${r.label}' on transition #${r.transition} (${r.edge}) overlaps ${o}`,
          at: { x: r1(r.x), y: r1(r.y) }, items: [r.edge, o],
        });
      }
    }
  } else {
    const inter = (a, b) => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
    sweep([...(info.labels ?? []).map((b) => ({ ...b, l: true })), ...blockBoxes(g).map((b) => ({ ...b, l: false }))], (p, q) => {
      if (!(p.l || q.l) || !overlap(p, q)) return;
      const bx = inter(p, q), at = { x: r1((bx.x0 + bx.x1) / 2), y: r1((bx.y0 + bx.y1) / 2) };
      issues.push({
        code: 'label-collision', severity: 'warning',
        message: p.l && q.l ? `labels overlap at (${at.x}, ${at.y})` : `label overlaps block at (${at.x}, ${at.y})`,
        at, items: [], box: bx,
      });
    });
  }
  info.issues = issues;
  return issues;
}

/** metrics of a laid-out ELK graph `g`; `info` is what renderSvg filled in */
export function computeMetrics(g, info, direction = 'right') {
  const group = (e) => e.net?.from ?? e.transition?.from ?? e.id;
  const polylines = (g.edges ?? []).flatMap((e) => e.curve
    ? [{ group: group(e), curved: true, loop: e.transition.from === e.transition.to, points: sampleCurve(e.curve, e.tip) }]
    : (e.sections ?? []).map((s) => ({ group: group(e), points: [s.startPoint, ...(s.bendPoints ?? []), s.endPoint] })));
  const nodes = g.children.map((c) => ({ id: c.id, x: c.x, y: c.y, width: c.width, height: c.height }));
  const issues = auditGeometry(g, info);
  return {
    canvas: info.canvas, nodes,
    edgeCrossings: edgeCrossings(polylines), bendCount: bendCount(polylines),
    labelCollisions: info.transitionLabels ? fsmLabelCollisions(info.transitionLabels) : labelCollisions(info.labels, blockBoxes(g)), droppedLabels: info.dropped, backwardEdges: backwardEdges(polylines, direction),
    issues,
    ...(info.transitionLabels && { transitionLabels: info.transitionLabels }),
  };
}
