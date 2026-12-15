// FSM layout with Graphviz dot (layout.engine: dot): curved transitions, native self-loops, clusters for groups.
import { Graphviz } from '@hpcc-js/wasm-graphviz';
import { measure, extraH } from './measure.mjs';

const RANKDIR = { RIGHT: 'LR', DOWN: 'TB', LEFT: 'RL', UP: 'BT' };
// layout.density -> [nodesep, ranksep] in inches; normal keeps dot's long-standing rtldraw defaults
const SEP = { compact: [0.25, 0.4], normal: [0.4, 0.6], wide: [0.6, 0.9] };
let gvP;
// a failed load is not cached: the next render retries
const load = () => (gvP ??= Graphviz.load().catch((e) => { gvP = undefined; throw e; }));
// dot rejects exponent notation (1e+21) and non-finite numbers
const dn = (v) => {
  if (!Number.isFinite(v) || Math.abs(v) >= 1e6) throw new Error(`rtldraw layout: size ${v} is out of range for the dot engine`);
  return String(Math.round(v * 1000) / 1000);
};
// an empty HTML table of exactly w x h points: dot reserves the label box rtldraw measured instead of measuring text in its own font.
// dot silently drops a table dimension above 65535
const box = (w, h) => {
  if (Math.max(Math.ceil(w), Math.ceil(h)) > 65535) throw new Error(`rtldraw layout: a ${Math.ceil(w)} x ${Math.ceil(h)} pt label is larger than the dot engine supports (65535 pt); shorten it, lower theme.fontSize or use layout.engine: elk`);
  return `<<table border="0" cellborder="0" cellspacing="0" cellpadding="0" width="${dn(Math.ceil(w))}" height="${dn(Math.ceil(h))}"><tr><td></td></tr></table>>`;
};

/** layer of a block/state: its own, else the nearest group's; undefined = free */
export function layerOf(model, name, own) {
  if (own != null) return own;
  for (let p = model.parent?.[name]; p; p = model.parent?.[p]) if (model.groups?.[p]?.layer != null) return model.groups[p].layer;
}
/** a state's layer; the initial state defaults to first */
export const stateLayer = (model, s) => layerOf(model, s.name, s.layer) ?? (s.initial ? 'first' : undefined);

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
  // layers. newrank (only when a grouped state has a layer: it reorders other diagrams) lets rank=same reach into clusters, but it ignores rank=min/max for clustered states (and a rank=same
  // tying them to an ungrouped one). So: ungrouped first/last states take rank=min/max, grouped ones are tied together
  // and placed before (after) every state they don't already reach along forward edges with invisible edges; stages
  // are tied by rank=same and chained by one invisible edge each. Real transitions running against the stages get
  // constraint=false so they can't push (or, in a cycle, flip) the ranks.
  // shortcut: reachability ignores which forward edge dot reverses to break a cycle without layers, so such a cycle can
  // still rank a state before a grouped first state; add the invisible edge for every state if that shows up
  const lay = model.layout ?? {}, ranks = [], byLayer = new Map(), layer = new Map(), grouped = (n) => model.parent?.[n] != null;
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
  const routed = (o) => model.transitions.every((_, i) => o.edges?.some((e) => e.id === `t${i}` && (e.pos ?? '').split(' ').filter((t) => /^-?[\d.]/.test(t)).length >= 4));
  let out = JSON.parse(gv.layout(src(true), 'json', 'dot'));
  const warnings = [];
  if (!routed(out) && ranks.length) {
    out = JSON.parse(gv.layout(src(false), 'json', 'dot'));
    warnings.push({ code: 'layout-relaxed', severity: 'warning', message: 'layer stages dropped: dot could not route every transition with them', path: 'layout', line: null, col: null });
  }
  if (!routed(out)) throw new Error('rtldraw layout: dot could not route every transition; use layout.engine: elk');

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
    const lp = e.lp && P(...e.lp.split(','));
    return {
      id: e.id, transition: model.transitions[+e.id.slice(1)], curve: pts, tip: end,
      ...(lp && { labels: [{ x: lp.x, y: lp.y, width: 0, height: 0 }] }),
    };
  });
  return { id: 'root', mode: 'fsm', children, groups, edges: edgesOut, selfLoops: [], warnings };
}
