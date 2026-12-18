// FSM layout with Graphviz (dot layered, circo/fdp circular, auto selection): curved transitions, native self-loops, clusters for groups.
import { Graphviz } from '@hpcc-js/wasm-graphviz';
import { measure, extraH } from './measure.mjs';
import { sampleCurve, edgeCrossings, labelCollisions, blockBoxes, overlap } from './metrics.mjs';

const RANKDIR = { RIGHT: 'LR', DOWN: 'TB', LEFT: 'RL', UP: 'BT' };
// layout.density -> [nodesep, ranksep] in inches; normal keeps dot's long-standing hwdiagram defaults
const SEP = { compact: [0.25, 0.4], normal: [0.4, 0.6], wide: [0.6, 0.9] };
// layout.density -> [mindist/K, sepPx, esepPx] for circular (circo/fdp) layout
const CIRC_SEP = { compact: [1.0, 12, 8], normal: [1.5, 18, 12], wide: [2.2, 26, 16] };
const FDP_SEP = { compact: [1.1, 14, 10], normal: [1.6, 20, 14], wide: [2.3, 28, 18] };
let gvP;
// a failed load is not cached: the next render retries
const load = () => (gvP ??= Graphviz.load().catch((e) => { gvP = undefined; throw e; }));
// dot rejects exponent notation (1e+21) and non-finite numbers
const dn = (v) => {
  if (!Number.isFinite(v) || Math.abs(v) >= 1e6) throw new Error(`hwdiagram layout: size ${v} is out of range for the dot engine`);
  return String(Math.round(v * 1000) / 1000);
};
// an empty HTML table of exactly w x h points: dot reserves the label box hwdiagram measured instead of measuring text in its own font.
// dot silently drops a table dimension above 65535
const box = (w, h) => {
  if (Math.max(Math.ceil(w), Math.ceil(h)) > 65535) throw new Error(`hwdiagram layout: a ${Math.ceil(w)} x ${Math.ceil(h)} pt label is larger than the dot engine supports (65535 pt); shorten it, lower theme.fontSize or use layout.engine: elk`);
  return `<<table border="0" cellborder="0" cellspacing="0" cellpadding="0" width="${dn(Math.ceil(w))}" height="${dn(Math.ceil(h))}"><tr><td></td></tr></table>>`;
};

/** layer of a block/state: its own, else the nearest group's; undefined = free */
export function layerOf(model, name, own) {
  if (own != null) return own;
  for (let p = model.parent?.[name]; p; p = model.parent?.[p]) if (model.groups?.[p]?.layer != null) return model.groups[p].layer;
}
/** a state's layer; the initial state defaults to first */
export const stateLayer = (model, s) => layerOf(model, s.name, s.layer) ?? (s.initial ? 'first' : undefined);

/** Tarjan SCC analysis over inter-state transitions: detects whether an FSM is predominantly cyclic. */
export function isCyclicFsm(model) {
  const names = Object.keys(model.states ?? {});
  const adj = new Map(names.map((n) => [n, new Set()]));
  for (const tr of model.transitions ?? []) if (tr.from !== tr.to && adj.has(tr.from) && adj.has(tr.to)) adj.get(tr.from).add(tr.to);
  let idx = 0, maxScc = 0, inCycle = 0;
  const index = new Map(), low = new Map(), onStack = new Set(), stack = [];
  const visit = (v) => {
    index.set(v, idx); low.set(v, idx); idx++;
    stack.push(v); onStack.add(v);
    for (const w of adj.get(v)) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      let sz = 0;
      for (;;) { const w = stack.pop(); onStack.delete(w); sz++; if (w === v) break; }
      if (sz > maxScc) maxScc = sz;
      if (sz >= 2) inCycle += sz;
    }
  };
  for (const n of names) if (!index.has(n)) visit(n);
  return { maxScc, inCycle, isCyclic: names.length >= 3 && (maxScc >= 3 || inCycle * 2 >= names.length) };
}

const hasLayeredIntent = (model) => model.layout?.direction != null
  || Object.values(model.states ?? {}).some((s) => s.layer != null)
  || Object.values(model.groups ?? {}).some((g) => g.layer != null);

function parseGv(out, model, sid, gid, byId, engine, warnings = []) {
  const H = +out.bb.split(',')[3], P = (x, y) => ({ x: +x, y: H - +y });   // dot y points up
  const children = [], groups = [];
  for (const o of out.objects ?? []) {
    const name = byId.get(o.name);
    if (o.bb && gid.get(name) === o.name) {
      const [x0, y0, x1, y1] = o.bb.split(',').map(Number);
      groups.push({ id: name, x: x0, y: H - y1, width: x1 - x0, height: y1 - y0, group: model.groups[name] });
    } else if (sid.get(name) === o.name) {
      const c = P(...o.pos.split(',')), w = o.width * 72, h = o.height * 72;
      children.push({ id: name, x: c.x - w / 2, y: c.y - h / 2, width: w, height: h, state: model.states[name] });
    }
  }
  groups.sort((a, b) => b.width * b.height - a.width * a.height);   // outer clusters first so inner ones paint on top
  const edgesOut = (out.edges ?? []).filter((e) => e.id).map((e) => {
    // pos: "e,ex,ey x0,y0 x1,y1 ..." = arrow tip, then cubic B-spline control points (3n+1)
    let end = null;
    const pts = e.pos.split(' ').flatMap((tok) => {
      if (tok.startsWith('e,')) { end = P(...tok.slice(2).split(',')); return []; }
      return tok.startsWith('s,') ? [] : [P(...tok.split(','))];
    });
    const rawLp = e.xlp ?? e.lp;
    const lp = rawLp && P(...rawLp.split(','));
    return {
      id: e.id, transition: model.transitions[+e.id.slice(1)], curve: pts, tip: end,
      ...(lp && { labels: [{ x: lp.x, y: lp.y, width: 0, height: 0 }] }),
    };
  });
  return { id: 'root', mode: 'fsm', engine, children, groups, edges: edgesOut, selfLoops: [], warnings };
}

/** true if line segment a->b intersects axis-aligned box {x0, y0, x1, y1} */
export function segHitsBox(a, b, b0) {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - b0.x0], [dx, b0.x1 - a.x], [-dy, a.y - b0.y0], [dy, b0.y1 - a.y]]) {
    if (Math.abs(p) < 1e-9) { if (q < 0) return false; }
    else {
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return t0 <= t1;
}

/** Nudge circular-layout edge labels that overlap an edge stroke, state box, or sibling label off the curve along its normal. */
function nudgeEdgeLabels(g, f) {
  const polys = g.edges.map((e) => sampleCurve(e.curve, e.tip));
  const nodes = blockBoxes(g);
  const gx = g.children.length ? g.children.reduce((a, c) => a + c.x + c.width / 2, 0) / g.children.length : 0;
  const gy = g.children.length ? g.children.reduce((a, c) => a + c.y + c.height / 2, 0) / g.children.length : 0;
  const lbox = (cx, cy, hw, hh, pad = 0) => ({ x0: cx - hw - pad, x1: cx + hw + pad, y0: cy - hh - pad, y1: cy + hh + pad });
  const placed = [];
  const penalty = (cx, cy, hw, hh) => {
    const eb = lbox(cx, cy, hw, hh, 3), nb = lbox(cx, cy, hw, hh, 1);
    let edges = 0, nHits = 0, lHits = 0;
    for (const pts of polys) {
      for (let k = 1; k < pts.length; k++) if (segHitsBox(pts[k - 1], pts[k], eb)) { edges++; break; }
    }
    for (const b of nodes) if (overlap(nb, b)) nHits++;
    for (const b of placed) if (overlap(nb, b)) lHits++;
    return edges * 10 + nHits * 10 + lHits * 5;
  };
  const closestOnPoly = (pts, x, y) => {
    let bestD = Infinity, px = pts[0].x, py = pts[0].y, tx = 1, ty = 0;
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      if (l2 < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
      const qx = a.x + t * dx, qy = a.y + t * dy, d = Math.hypot(x - qx, y - qy);
      if (d < bestD) { const len = Math.sqrt(l2); bestD = d; px = qx; py = qy; tx = dx / len; ty = dy / len; }
    }
    return { px, py, tx, ty };
  };

  for (let i = 0; i < g.edges.length; i++) {
    const e = g.edges[i], str = e.transition.label, lb = e.labels?.[0];
    if (!str || !lb || !Number.isFinite(lb.x) || !Number.isFinite(lb.y)) continue;
    const hw = measure(str, f.bus) / 2, hh = (extraH(str, f.bus) + 1.3 * f.bus) / 2;
    let bestX = lb.x, bestY = lb.y, bestP = penalty(lb.x, lb.y, hw, hh);
    if (bestP > 0 && polys[i].length >= 2) {
      const { px, py, tx, ty } = closestOnPoly(polys[i], lb.x, lb.y);
      const nx = -ty, ny = tx;
      const outSign = (px - gx) * nx + (py - gy) * ny >= 0 ? 1 : -1;
      const dMin = Math.abs(nx) * hw + Math.abs(ny) * hh + 5;
      const cands = [];
      for (const extra of [0, 6, 12]) {
        for (const s of [outSign, -outSign]) cands.push([px + s * nx * (dMin + extra), py + s * ny * (dMin + extra)]);
      }
      for (const shift of [12, -12]) {
        for (const s of [outSign, -outSign]) cands.push([px + tx * shift + s * nx * dMin, py + ty * shift + s * ny * dMin]);
      }
      for (const [cx, cy] of cands) {
        const p = penalty(cx, cy, hw, hh);
        if (p < bestP) { bestP = p; bestX = cx; bestY = cy; if (p === 0) break; }
      }
      lb.x = bestX; lb.y = bestY;
    }
    placed.push(lbox(bestX, bestY, hw, hh, 1));
  }
  return g;
}

function scoreGraph(g, f) {
  const polylines = g.edges.map((e) => ({
    group: e.transition.from, curved: true, loop: e.transition.from === e.transition.to, points: sampleCurve(e.curve, e.tip),
  }));
  const labels = [];
  for (const e of g.edges) {
    const str = e.transition.label, lb = e.labels?.[0];
    if (!str || !lb || !Number.isFinite(lb.x) || !Number.isFinite(lb.y)) continue;
    const lx = lb.x, ly = lb.y + f.bus * 0.35;
    const lw = measure(str, f.bus), lh = extraH(str, f.bus);
    labels.push({ x0: lx - lw / 2, x1: lx + lw / 2, y0: ly - lh / 2 - f.bus, y1: ly + lh / 2 + f.bus * 0.3 });
  }
  return { crossings: edgeCrossings(polylines), collisions: labelCollisions(labels, blockBoxes(g)) };
}

/** model: parsed fsm model; size(state) -> [w, h] px; f: font sizes; dir: ELK direction. Returns the ELK-shaped graph renderFsmSvg reads. */
export async function layoutDot(model, size, f, dir) {
  const gv = await load();
  const pt = (px) => dn(px / 72);   // dot sizes are inches
  // synthetic dot ids (n<i>, cluster_<i>) mapped back to names: user names never need dot escaping
  const states = Object.values(model.states), groupNames = Object.keys(model.groups ?? {});
  const sid = new Map(states.map((s, i) => [s.name, `n${i}`])), gid = new Map(groupNames.map((g, i) => [g, `cluster_${i}`]));
  const byId = new Map([...[...sid].map(([n, id]) => [id, n]), ...[...gid].map(([n, id]) => [id, n])]);
  const kids = new Map();       // group -> child names (states and groups)
  for (const [m, p] of Object.entries(model.parent ?? {})) (kids.get(p) ?? kids.set(p, []).get(p)).push(m);
  const node = (s) => {
    const [w, h] = size(s);
    const shape = s.shape === 'ellipse' || s.shape === 'circle' ? 'ellipse' : 'box';
    return `${sid.get(s.name)} [shape=${shape} fixedsize=true width=${pt(w)} height=${pt(h)} label=""];`;
  };
  const emit = (name) => {
    const g = model.groups?.[name];
    if (!g) return node(model.states[name]);
    const lw = measure(g.label, f.title) * 1.1 + 10, lh = f.title + extraH(g.label, f.title) + 6;
    return `subgraph ${gid.get(name)} { label=${box(lw, lh)} labeljust=l margin=16 ${(kids.get(name) ?? []).map(emit).join(' ')} }`;
  };
  const top = [...groupNames, ...Object.keys(model.states)].filter((n) => !model.parent?.[n]);
  const lay = model.layout ?? {};
  const routed = (o) => model.transitions.every((_, i) => o.edges?.some((e) => e.id === `t${i}` && (e.pos ?? '').split(' ').filter((t) => /^-?[\d.]/.test(t)).length >= 4));
  const hasLiveGroups = Object.keys(model.states).some((n) => model.parent?.[n] != null);

  const runCircular = () => {
    const gvEng = hasLiveGroups ? 'fdp' : 'circo';
    const [baseDist, baseSep, baseEsep] = (hasLiveGroups ? FDP_SEP : CIRC_SEP)[lay.density] ?? (hasLiveGroups ? FDP_SEP : CIRC_SEP).normal;
    const dist = lay.spacing != null ? dn(Math.max(0.4, lay.spacing / 40)) : baseDist;
    const sepPx = lay.spacing != null ? Math.max(8, Math.round(lay.spacing / 3)) : baseSep;
    const esepPx = lay.spacing != null ? Math.max(6, Math.round(lay.spacing / 5)) : baseEsep;
    const init = states.find((s) => s.initial);
    const engAttrs = hasLiveGroups
      ? `K=${dist}`
      : `mindist=${dist}${init ? ` root=${sid.get(init.name)}` : ''}`;
    const edges = model.transitions.map((tr, i) => {
      const lbl = tr.label ? ` xlabel=${box(measure(tr.label, f.bus) + 10, f.bus + extraH(tr.label, f.bus) + 6)}` : '';
      return `${sid.get(tr.from)} -> ${sid.get(tr.to)} [id="t${i}"${lbl}];`;
    });
    const src = `digraph { overlap=false splines=true forcelabels=true ${engAttrs} sep="+${sepPx}" esep="+${esepPx}" edge [arrowhead=none]
      ${top.map(emit).join('\n')}
      ${edges.join('\n')} }`;
    const out = JSON.parse(gv.layout(src, 'json', gvEng));
    if (!routed(out)) throw new Error('hwdiagram layout: circular could not route every transition; use layout.engine: dot or elk');
    return nudgeEdgeLabels(parseGv(out, model, sid, gid, byId, 'circular'), f);
  };

  const runDot = () => {
    // layers. newrank (only when a grouped state has a layer: it reorders other diagrams) lets rank=same reach into clusters, but it ignores rank=min/max for clustered states (and a rank=same
    // tying them to an ungrouped one). So: ungrouped first/last states take rank=min/max, grouped ones are tied together
    // and placed before (after) every state they don't already reach along forward edges with invisible edges; stages
    // are tied by rank=same and chained by one invisible edge each. Real transitions running against the stages get
    // constraint=false so they can't push (or, in a cycle, flip) the ranks.
    // shortcut: reachability ignores which forward edge dot reverses to break a cycle without layers, so such a cycle can
    // still rank a state before a grouped first state; add the invisible edge for every state if that shows up
    const ranks = [], byLayer = new Map(), layer = new Map(), grouped = (n) => model.parent?.[n] != null;
    for (const s of states) {
      const l = stateLayer(model, s);
      if (l == null) continue;
      layer.set(s.name, l);
      (byLayer.get(l) ?? byLayer.set(l, []).get(l)).push(s.name);
    }
    const ord = (l) => (l === 'first' ? -Infinity : l === 'last' ? Infinity : l);   // undefined -> NaN: never ordered
    // a free state fed by a later stage than it feeds (1 -> free -> 0) counts as the latest stage feeding it, so the
    // transition on to the earlier stage runs against the stages instead of flipping them
    const eff = new Map(layer), lo = new Map(), hi = new Map(), num = (n, m) => (typeof layer.get(n) === 'number' ? layer.get(n) : m.get(n));
    for (let more = true; more;) {
      more = false;
      for (const { from: u, to: v } of model.transitions) {
        const a = num(u, lo), b = num(v, hi);
        if (!layer.has(v) && a > (lo.get(v) ?? -Infinity)) { lo.set(v, a); more = true; }
        if (!layer.has(u) && b < (hi.get(u) ?? Infinity)) { hi.set(u, b); more = true; }
      }
    }
    for (const [n, l] of lo) if (l > hi.get(n)) eff.set(n, l);
    const against = (tr) => {
      const u = eff.get(tr.from), v = eff.get(tr.to);
      if (v === 'first' && u !== 'first') return grouped(tr.to);   // rank=min already holds an ungrouped first state
      if (u === 'last' && v !== 'last') return grouped(tr.from);
      return ord(u) > ord(v);
    };
    const ids = (ns) => ns.map((n) => sid.get(n)).join(' ');
    const invis = (a, b) => ranks.push(`${sid.get(a)} -> ${sid.get(b)} [style=invis weight=0];`);
    const fwd = new Map(), back = new Map(), link = (a, b) => {
      (fwd.get(a) ?? fwd.set(a, []).get(a)).push(b);
      (back.get(b) ?? back.set(b, []).get(b)).push(a);
    };
    for (const tr of model.transitions) if (!against(tr)) link(tr.from, tr.to);
    const stages = [...byLayer.keys()].sort((a, b) => ord(a) - ord(b));
    for (let i = 1; i < stages.length; i++) { const a = byLayer.get(stages[i - 1])[0], b = byLayer.get(stages[i])[0]; invis(a, b); link(a, b); }
    const reach = (from, adj) => {
      const seen = new Set(from), todo = [...from];
      while (todo.length) for (const m of adj.get(todo.pop()) ?? []) if (!seen.has(m)) { seen.add(m); todo.push(m); }
      return seen;
    };
    for (const l of stages) {
      const ns = byLayer.get(l), first = l === 'first';
      if (!first && l !== 'last') { if (ns.length > 1) ranks.push(`{rank=same; ${ids(ns)}}`); continue; }
      const free = ns.filter((n) => !grouped(n)), held = ns.filter(grouped);
      if (free.length) ranks.push(`{rank=${first ? 'min' : 'max'}; ${ids(free)}}`);
      if (!held.length) continue;
      if (held.length > 1) ranks.push(`{rank=same; ${ids(held)}}`);
      const seen = reach(held, first ? fwd : back);
      for (const s of states) if (!seen.has(s.name) && layer.get(s.name) !== l) first ? invis(held[0], s.name) : invis(s.name, held[0]);
    }
    const edges = (staged) => model.transitions.map((tr, i) => {
      const lbl = tr.label ? ` label=${box(measure(tr.label, f.bus) + 10, f.bus + extraH(tr.label, f.bus) + 6)}` : '';
      return `${sid.get(tr.from)} -> ${sid.get(tr.to)} [id="t${i}"${lbl}${staged && against(tr) ? ' constraint=false' : ''}];`;
    });
    const [nodesep, ranksep] = SEP[lay.density] ?? SEP.normal;
    const src = (staged) => `digraph { ${staged && [...layer.keys()].some(grouped) ? 'newrank=true ' : ''}rankdir=${RANKDIR[dir]} nodesep=${nodesep} ranksep=${lay.spacing != null ? pt(lay.spacing) : ranksep} edge [arrowhead=none]
      ${top.map(emit).join('\n')}
      ${staged ? ranks.join(' ') : ''}
      ${edges(staged).join('\n')} }`;
    // dot can silently drop a transition's route under the stage constraints (a labelled parallel edge between clusters):
    // check every transition came back routed, else lay out again without the stages and say so
    let out = JSON.parse(gv.layout(src(true), 'json', 'dot'));
    const warnings = [];
    if (!routed(out) && ranks.length) {
      out = JSON.parse(gv.layout(src(false), 'json', 'dot'));
      warnings.push({ code: 'layout-relaxed', severity: 'warning', message: 'layer stages dropped: dot could not route every transition with them', path: 'layout', line: null, col: null });
    }
    if (!routed(out)) throw new Error('hwdiagram layout: dot could not route every transition; use layout.engine: elk');
    return parseGv(out, model, sid, gid, byId, 'dot', warnings);
  };

  const req = lay.engine ?? 'auto';
  if (req === 'circular') return runCircular();
  if (req === 'dot' || hasLayeredIntent(model) || !isCyclicFsm(model).isCyclic) return runDot();
  const dotG = runDot();
  let circG;
  try { circG = runCircular(); } catch { return dotG; }
  const sDot = scoreGraph(dotG, f), sCirc = scoreGraph(circG, f);
  return sCirc.crossings <= sDot.crossings && sCirc.collisions <= sDot.collisions ? circG : dotG;
}
