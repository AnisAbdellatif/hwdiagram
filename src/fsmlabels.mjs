// Transition geometry shared by the circular and grid FSM engines: arcs between states, self-loops, and label
// placement that accounts for the label's rotation. Also applies the per-transition overrides
// ({pos, side, rotate, dx, dy, bend, loop}) and builds the label overlap report returned in the metrics.
import { measure, extraH } from './measure.mjs';
import { LOOP_SIDES } from './grammar.mjs';

const RAD = Math.PI / 180;

// ---------- curves ----------
export const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const bez = ([p0, p1, p2, p3], t) => {
  const u = 1 - t;
  return { x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x, y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y };
};
export const split = (P, t) => {   // de Casteljau -> [left, right]
  const a = lerp(P[0], P[1], t), b = lerp(P[1], P[2], t), c = lerp(P[2], P[3], t), d = lerp(a, b, t), e = lerp(b, c, t), m = lerp(d, e, t);
  return [[P[0], a, d, m], [m, e, c, P[3]]];
};
export const sub = (P, t0, t1) => { const r = split(P, t0)[1]; return split(r, (t1 - t0) / (1 - t0))[0]; };
export const samples = (P, k = 24) => Array.from({ length: k + 1 }, (_, i) => bez(P, i / k));

/** Normalize a tangent to a readable text angle in [-90, 90) degrees (never upside-down; vertical reads bottom-to-top). */
export const readableAngle = (dx, dy) => {
  if (Math.hypot(dx, dy) < 1e-6) return 0;
  let deg = Math.atan2(dy, dx) / RAD;
  if (deg > 90) deg -= 180;
  else if (deg <= -90) deg += 180;
  if (Math.abs(deg - 90) < 0.5) deg = -90;
  return Math.abs(deg) < 0.5 ? 0 : deg;
};

// ---------- states ----------
/** a laid-out state as { name, cx, cy, w, h, ell, s } */
export const nodeOf = (c) => ({
  name: c.id, cx: c.x + c.width / 2, cy: c.y + c.height / 2, w: c.width, h: c.height,
  ell: c.state?.shape === 'ellipse' || c.state?.shape === 'circle', s: c.state,
});
export const inside = (nd, p, pad = 0) => {
  const rx = nd.w / 2 + pad, ry = nd.h / 2 + pad, dx = p.x - nd.cx, dy = p.y - nd.cy;
  return nd.ell ? (dx / rx) ** 2 + (dy / ry) ** 2 < 1 : Math.abs(dx) < rx && Math.abs(dy) < ry;
};
/** point on the state outline in direction a (radians, screen coordinates) */
export const boundary = (nd, a) => {
  const c = Math.cos(a), s = Math.sin(a), rx = nd.w / 2, ry = nd.h / 2;
  const k = nd.ell ? 1 / Math.hypot(c / rx, s / ry) : Math.min(rx / Math.abs(c || 1e-9), ry / Math.abs(s || 1e-9));
  return { x: nd.cx + c * k, y: nd.cy + s * k };
};

/** the circular engine's initial-state arrow as [start, end]: it points at the state from outside the ring (away from gx, gy) */
export function initialArrow(nd, gx, gy) {
  const dx = nd.cx - gx, dy = nd.cy - gy, dist = Math.hypot(dx, dy);
  const ux = dist > 1e-3 ? dx / dist : -1, uy = dist > 1e-3 ? dy / dist : 0;
  const shape = nd.s?.shape;
  let t;
  if (shape === 'circle') t = Math.min(nd.w, nd.h) / 2;
  else if (shape === 'rounded' || shape === 'rect') t = Math.min(ux ? (nd.w / 2) / Math.abs(ux) : Infinity, uy ? (nd.h / 2) / Math.abs(uy) : Infinity);
  else t = 1 / Math.hypot(ux / (nd.w / 2), uy / (nd.h / 2));
  const end = { x: nd.cx + ux * t, y: nd.cy + uy * t };
  return [{ x: end.x + ux * 24, y: end.y + uy * 24 }, end];
}

/** k for a TikZ-style bend: the arc leaves at `deg` degrees from the straight line */
export const bendK = (deg) => Math.tan(Math.max(-80, Math.min(80, deg)) * RAD) / 2;
/** arc from state A to state B, bulging k * |AB| / 2 to the left of the travel direction, trimmed to both outlines */
export function arc(A, B, k) {
  const a = { x: A.cx, y: A.cy }, b = { x: B.cx, y: B.cy };
  const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, nx = dy / L, ny = -dx / L;
  const M = { x: (a.x + b.x) / 2 + nx * k * L, y: (a.y + b.y) / 2 + ny * k * L };
  const full = [a, lerp(a, M, 2 / 3), lerp(b, M, 2 / 3), b];
  let t0 = 0, t1 = 1;
  while (t0 < 0.5 && inside(A, bez(full, t0))) t0 += 0.005;
  while (t1 > 0.5 && inside(B, bez(full, t1))) t1 -= 0.005;
  return sub(full, t0, t1);
}
/** self-loop on state nd pointing in direction th (radians); k: index of the loop on that side (outer loops grow) */
export const loopCurve = (nd, th, k) => {
  const d = 0.38, L = 42 + 16 * k, p0 = boundary(nd, th - d), p3 = boundary(nd, th + d), w = 0.55;
  return [p0, { x: p0.x + Math.cos(th - w) * L, y: p0.y + Math.sin(th - w) * L }, { x: p3.x + Math.cos(th + w) * L, y: p3.y + Math.sin(th + w) * L }, p3];
};
/** loop sides (loop=...) as screen angles in radians */
export const LOOP_ANGLE = Object.fromEntries(LOOP_SIDES.map((s) => [s, {
  right: 0, 'bottom-right': 45, bottom: 90, 'bottom-left': 135, left: 180, 'top-left': -135, top: -90, 'top-right': -45,
}[s] * RAD]));

// ---------- polylines ----------
/** point and unit tangent at arc-length fraction s (0..1) of a polyline */
export function polyAt(pts, s) {
  const L = [0];
  for (let k = 1; k < pts.length; k++) L.push(L[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y));
  const total = L.at(-1), target = Math.max(0, Math.min(1, s)) * total;
  if (!(total > 1e-9)) return { x: pts[0].x, y: pts[0].y, tx: 1, ty: 0 };
  let k = 1;
  while (k < pts.length - 1 && (L[k] < target || L[k] - L[k - 1] < 1e-9)) k++;
  const a = pts[k - 1], b = pts[k], seg = L[k] - L[k - 1] || 1, u = Math.max(0, Math.min(1, (target - L[k - 1]) / seg));
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, tx: (b.x - a.x) / seg, ty: (b.y - a.y) / seg };
}
const cross = (a, b, c, d) => {   // proper segment intersection
  const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
};
export const crossings = (P, Q) => {
  let n = 0;
  for (let i = 1; i < P.length; i++) for (let j = 1; j < Q.length; j++) if (cross(P[i - 1], P[i], Q[j - 1], Q[j])) n++;
  return n;
};

// ---------- oriented label boxes ----------
/** label box size [w, h] as fsm.mjs draws it (bus font, multi-line aware) */
export const labelSize = (str, f) => [measure(str, f.bus), extraH(str, f.bus) + 1.3 * f.bus];
/** oriented box: centre, half sizes, rotation in degrees */
export const obb = (cx, cy, w, h, deg = 0) => ({ cx, cy, hw: w / 2, hh: h / 2, c: Math.cos(deg * RAD), s: Math.sin(deg * RAD) });
const local = (b, p) => { const dx = p.x - b.cx, dy = p.y - b.cy; return { u: dx * b.c + dy * b.s, v: -dx * b.s + dy * b.c }; };
export const inObb = (b, p, pad = 0) => { const { u, v } = local(b, p); return Math.abs(u) < b.hw + pad && Math.abs(v) < b.hh + pad; };
const rim = (b, pad = 0) => [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [0, 0]]
  .map(([i, j]) => ({ x: b.cx + i * (b.hw + pad) * b.c - j * (b.hh + pad) * b.s, y: b.cy + i * (b.hw + pad) * b.s + j * (b.hh + pad) * b.c }));
/** separating-axis test; pad grows box a */
export function obbOverlap(a, b, pad = 0) {
  for (const o of [a, b]) for (const [ax, ay] of [[o.c, o.s], [-o.s, o.c]]) {
    const ra = (a.hw + pad) * Math.abs(ax * a.c + ay * a.s) + (a.hh + pad) * Math.abs(-ax * a.s + ay * a.c);
    const rb = b.hw * Math.abs(ax * b.c + ay * b.s) + b.hh * Math.abs(-ax * b.s + ay * b.c);
    if (Math.abs((b.cx - a.cx) * ax + (b.cy - a.cy) * ay) >= ra + rb) return false;
  }
  return true;
}
/** true if segment p-q passes through box b (grown by pad) */
export function segHitsObb(b, p, q, pad = 0) {
  const A = local(b, p), B = local(b, q), du = B.u - A.u, dv = B.v - A.v, W = b.hw + pad, H = b.hh + pad;
  let t0 = 0, t1 = 1;
  for (const [pp, qq] of [[-du, A.u + W], [du, W - A.u], [-dv, A.v + H], [dv, H - A.v]]) {
    if (Math.abs(pp) < 1e-12) { if (qq < 0) return false; }
    else {
      const r = qq / pp;
      if (pp < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return t0 <= t1;
}
export const polyHitsObb = (b, pts, pad = 0) => pts.some((p, k) => k > 0 && segHitsObb(b, pts[k - 1], p, pad));
export function obbHitsNode(b, nd, pad = 0) {
  if (rim(b, pad).some((p) => inside(nd, p))) return true;
  for (let k = 0; k < 24; k++) if (inObb(b, boundary(nd, (k * Math.PI) / 12), pad)) return true;
  return false;
}
/** axis-aligned bounds of an oriented box */
export const obbBounds = (b) => {
  const ex = Math.abs(b.hw * b.c) + Math.abs(b.hh * b.s), ey = Math.abs(b.hw * b.s) + Math.abs(b.hh * b.c);
  return { x0: b.cx - ex, x1: b.cx + ex, y0: b.cy - ey, y1: b.cy + ey };
};

/** a group's drawn outline (closed polyline, as svg.mjs draws it) and its title box */
export function groupOutline(gn, f) {
  const shape = gn.group?.shape ?? 'rect', label = gn.group?.label ?? '';
  const cx = gn.x + gn.width / 2, cy = gn.y + gn.height / 2;
  const tw = measure(label, f.title) * 1.1, th = extraH(label, f.title) + 1.3 * f.title;
  if (shape === 'circle' || shape === 'ellipse') {
    const rx = shape === 'circle' ? Math.hypot(gn.width, gn.height) / 2 + 6 : gn.width / Math.SQRT2;
    const ry = shape === 'circle' ? rx : gn.height / Math.SQRT2;
    const pts = Array.from({ length: 49 }, (_, i) => ({ x: cx + rx * Math.cos((i * Math.PI) / 24), y: cy + ry * Math.sin((i * Math.PI) / 24) }));
    const ly = cy - ry + f.title + 10 + extraH(label, f.title) / 2;
    return { name: gn.id, pts, title: label ? obb(cx, ly - 0.35 * f.title, tw, th) : null };
  }
  const x1 = gn.x + gn.width, y1 = gn.y + gn.height;
  const pts = [{ x: gn.x, y: gn.y }, { x: x1, y: gn.y }, { x: x1, y: y1 }, { x: gn.x, y: y1 }, { x: gn.x, y: gn.y }];
  const ly = gn.y + f.title + 5 + extraH(label, f.title) / 2;
  return { name: gn.id, pts, title: label ? obb(gn.x + 10 + tw / 2, ly - 0.35 * f.title, tw, th) : null };
}

// ---------- label placement ----------
const T_CANDS = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82];
export const hasLabelOverride = (st) => st != null && (st.pos != null || st.side != null || st.rotate != null || st.dx != null || st.dy != null);
/** text angle for a label at tangent (tx, ty): rotate=auto|<deg> wins over layout.alignLabels */
export const labelAngle = (st, align, tx, ty) => (st?.rotate === 'auto' || (st?.rotate == null && align) ? readableAngle(tx, ty) : typeof st?.rotate === 'number' ? st.rotate : 0);

/**
 * Best spot for one label along polyline pts (drawn in the travel direction). size: [w, h]; st: the transition's style
 * (pos, side, rotate, dx, dy pin the search); align: layout.alignLabels; away: point the label prefers to face away
 * from; cost(box) scores a candidate box (lower is better). Returns { x, y, angle, box } with (x, y) the label centre.
 */
export function placeLabel(pts, [w, h], st = {}, align = false, away = null, cost = () => 0, ts = T_CANDS) {
  st ??= {};
  const tList = st.pos != null ? [st.pos] : ts;
  const sides = st.side === 'left' ? [1] : st.side === 'right' ? [-1] : st.side === 'on' ? [0] : [1, -1];
  const dx = st.dx ?? 0, dy = st.dy ?? 0;
  const search = (useAlign) => {
    let best = null;
    for (const t of tList) {
      const p = polyAt(pts, t), angle = labelAngle(st, useAlign, p.tx, p.ty), c = Math.cos(angle * RAD), s = Math.sin(angle * RAD);
      for (const side of sides) {
        const nx = p.ty * side, ny = -p.tx * side;   // side 1 = left of the travel direction on screen
        const ext = Math.abs(nx * c + ny * s) * w / 2 + Math.abs(-nx * s + ny * c) * h / 2;
        const facing = away && side && (p.x - away.x) * nx + (p.y - away.y) * ny < 0 ? 0.6 : 0;
        for (const gap of side ? [3, 9, 16, 26, 36] : [0]) {
          const x = p.x + nx * (ext + gap) + dx, y = p.y + ny * (ext + gap) + dy, box = obb(x, y, w, h, angle);
          const score = cost(box) + (st.pos != null ? 0 : Math.abs(t - 0.5) * 3) + facing + gap * 0.04;
          if (!best || score < best.score - 1e-9) best = { x, y, angle, box, score };
        }
      }
    }
    return best;
  };
  let best = search(align);
  // If every arrow-aligned spot collides with a state and rotation wasn't pinned, fall back to horizontal.
  if (align && st.rotate == null && best && best.score >= 50) {
    const horiz = search(false);
    if (horiz && horiz.score + 5 < best.score) best = horiz;
  }
  return best;
}

/** cost of a label box against states, placed labels, transition strokes (own one included), group borders and titles */
export const labelCost = ({ nodes, polys, placed, outlines, own }) => (b) => {
  let c = 0;
  for (const nd of nodes) if (obbHitsNode(b, nd, 2)) c += 50;
  for (const o of placed) if (o && obbOverlap(b, o, 2)) c += 40;
  polys.forEach((pts, i) => {
    if (polyHitsObb(b, pts, 1.5)) c += 14;
    else if (i !== own && polyHitsObb(b, pts, 9)) c += 2.5;   // nearer another arrow than its own reads ambiguous
  });
  for (const g of outlines) {
    if (polyHitsObb(b, g.pts, 1)) c += 8;
    if (g.title && obbOverlap(b, g.title, 2)) c += 40;
  }
  return c;
};

/**
 * Circular engine: keep Graphviz's state positions, then draw every transition as an arc (antiparallel pairs bend
 * apart, others bend only to clear states and crossings), turn self-loops away from the ring and their neighbours,
 * and place labels with the shared rotation-aware search. g: parseGv output; returns g with new edges.
 */
export function routeCircular(g, model, f) {
  const nodes = g.children.map(nodeOf), byName = new Map(nodes.map((nd) => [nd.name, nd]));
  const trs = model.transitions, align = !!model.layout?.alignLabels;
  const gx = nodes.reduce((a, nd) => a + nd.cx, 0) / (nodes.length || 1), gy = nodes.reduce((a, nd) => a + nd.cy, 0) / (nodes.length || 1);
  const initials = nodes.length > 1 ? nodes.filter((nd) => nd.s?.initial).map((nd) => ({ nd, pts: initialArrow(nd, gx, gy) })) : [];
  const key = (a, b) => `${a}\u0000${b}`, pairs = new Set(trs.filter((t) => t.from !== t.to).map((t) => key(t.from, t.to)));

  // 1. arcs: two greedy passes, the second re-routes each arc against all the others
  const routes = new Map();
  for (let pass = 0; pass < 2; pass++) trs.forEach((tr, i) => {
    if (tr.from === tr.to) return;
    const A = byName.get(tr.from), B = byName.get(tr.to);
    const cands = tr.style?.bend != null ? [tr.style.bend] : pairs.has(key(tr.to, tr.from)) ? [16, 28, 40] : [0, 12, -12, 24, -24, 36, -36, 48, -48];
    let best, bc = Infinity;
    for (const deg of cands) {
      const P = arc(A, B, bendK(deg)), pts = samples(P), mid = pts[12];
      let c = Math.abs(deg) * 0.03;
      for (const nd of nodes) if (nd !== A && nd !== B) for (const p of pts) if (inside(nd, p, 10)) c += 20;
      for (const [j, R] of routes) {
        if (j === i) continue;
        c += 2 * crossings(pts, R.pts);
        if (((R.A === A && R.B === B) || (R.A === B && R.B === A)) && Math.hypot(R.pts[12].x - mid.x, R.pts[12].y - mid.y) < 12) c += 100;   // a twin took this arc
      }
      for (const I of initials) c += 2 * crossings(pts, I.pts);
      if (c < bc) { bc = c; best = { P, pts, A, B, deg }; }
    }
    routes.set(i, best);
  });

  // 2. self-loops: point away from the ring centre, clear of the state's arcs, the initial arrow and other states
  const loops = new Map(), onState = new Map();
  trs.forEach((tr, i) => {
    if (tr.from !== tr.to) return;
    const nd = byName.get(tr.from), k = onState.get(nd) ?? 0;
    onState.set(nd, k + 1);
    const out = Math.atan2(nd.cy - gy, nd.cx - gx), central = Math.hypot(nd.cy - gy, nd.cx - gx) < 1;
    const ends = [...routes.values()].flatMap((R) => (R.A === nd ? [R.P[0]] : R.B === nd ? [R.P[3]] : [])).map((p) => Math.atan2(p.y - nd.cy, p.x - nd.cx));
    const init = initials.find((I) => I.nd === nd);
    const ths = tr.style?.loop != null ? [LOOP_ANGLE[tr.style.loop]] : Object.values(LOOP_ANGLE);
    let best, bc = Infinity;
    for (const th of ths) {
      let c = central ? (Math.sin(th) < -0.5 ? 0 : 0.3) : -1.5 * Math.cos(th - out);
      for (const d of ends) c += 6 * Math.max(0, Math.cos(d - th)) ** 2;
      if (init && Math.cos(th - Math.atan2(init.pts[0].y - nd.cy, init.pts[0].x - nd.cx)) > 0.6) c += 50;
      const P = loopCurve(nd, th, k), pts = samples(P, 16);
      for (const o of nodes) if (o !== nd) for (const p of pts) if (inside(o, p, 8)) c += 10;
      for (const R of routes.values()) c += 3 * crossings(pts, R.pts);
      for (const L of loops.values()) c += 3 * crossings(pts, L.pts) + (L.nd === nd && L.th === th ? 4 : 0);
      if (c < bc) { bc = c; best = { P, pts: samples(P), nd, th }; }
    }
    loops.set(i, best);
  });

  // 3. labels: loops first (fewest good spots), two passes
  const items = [...[...loops].map(([i, L]) => ({ i, pts: L.pts, away: { x: L.nd.cx, y: L.nd.cy }, ts: [0.5, 0.38, 0.62] })),
    ...[...routes].map(([i, R]) => ({ i, pts: R.pts, away: Math.abs(R.deg) > 1 ? lerp(R.P[0], R.P[3], 0.5) : { x: gx, y: gy } }))];
  const polys = [...items.map((it) => it.pts), ...initials.map((I) => I.pts)];
  const outlines = (g.groups ?? []).map((gn) => groupOutline(gn, f));
  const placed = items.map(() => null), labs = new Map();
  for (let pass = 0; pass < 2; pass++) items.forEach((it, j) => {
    const tr = trs[it.i];
    if (!tr.label) return;
    placed[j] = null;
    const r = placeLabel(it.pts, labelSize(tr.label, f), tr.style, align, it.away, labelCost({ nodes, polys, placed, outlines, own: j }), it.ts);
    placed[j] = r.box; labs.set(it.i, r);
  });

  g.edges = trs.map((tr, i) => {
    const P = (routes.get(i) ?? loops.get(i)).P, lab = labs.get(i);
    return { id: `t${i}`, transition: tr, curve: P, tip: null, ...(lab && { labels: [{ x: lab.x, y: lab.y, width: 0, height: 0, angle: lab.angle }] }) };
  });
  g.selfLoops = [];
  return g;
}

/** per-label overlap report for the metrics: what each drawn transition label touches */
export function labelReport(recs, paths, nodes, outlines) {
  return recs.map((r, j) => {
    const overlaps = [];
    for (const nd of nodes) if (obbHitsNode(r.box, nd)) overlaps.push(`state ${nd.name}`);
    recs.forEach((o, k) => { if (k !== j && obbOverlap(r.box, o.box)) overlaps.push(`label of transition #${o.tr.index}`); });
    for (const p of paths) {
      if (p.tr === r.tr && r.tr.style?.side === 'on') continue;
      if (polyHitsObb(r.box, p.pts)) overlaps.push(p.tr === r.tr ? 'own arrow' : p.tr ? `arrow of transition #${p.tr.index}` : `initial arrow of ${p.state}`);
    }
    for (const g of outlines) {
      if (polyHitsObb(r.box, g.pts)) overlaps.push(`group ${g.name} border`);
      if (g.title && obbOverlap(r.box, g.title)) overlaps.push(`group ${g.name} title`);
    }
    const rd = (v) => Math.round(v * 10) / 10;
    return { transition: r.tr.index, edge: `${r.tr.from} -> ${r.tr.to}`, label: r.tr.label, x: rd(r.box.cx), y: rd(r.box.cy), angle: rd(r.angle), overlaps };
  });
}
