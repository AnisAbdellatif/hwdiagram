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
// an empty HTML table of exactly w x h points: dot reserves the label box rtldraw measured instead of measuring text in its own font
const box = (w, h) => `<<table border="0" cellborder="0" cellspacing="0" cellpadding="0" width="${dn(Math.ceil(w))}" height="${dn(Math.ceil(h))}"><tr><td></td></tr></table>>`;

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
  // layers: rank sets hold only ungrouped states (dot ranks clusters separately), so grouped states are placed with
  // invisible edges: a grouped first/last state against every other state, integer stages pairwise between neighbours.
  // weight=1: dot drops weight-0 edges that cross a cluster boundary
  const lay = model.layout ?? {}, ranks = [], byLayer = new Map(), grouped = (n) => model.parent?.[n] != null;
  for (const s of states) { const l = stateLayer(model, s); if (l != null) (byLayer.get(l) ?? byLayer.set(l, []).get(l)).push(s.name); }
  const invis = (a, b) => ranks.push(`${sid.get(a)} -> ${sid.get(b)} [style=invis];`);
  for (const [l, ns] of byLayer) {
    const free = ns.filter((n) => !grouped(n)).map((n) => sid.get(n));
    if (free.length) ranks.push(`{rank=${l === 'first' ? 'min' : l === 'last' ? 'max' : 'same'}; ${free.join(' ')}}`);
    if (l === 'first' || l === 'last') {
      for (const n of ns.filter(grouped)) for (const o of states) if (stateLayer(model, o) !== l) l === 'first' ? invis(n, o.name) : invis(o.name, n);
    }
  }
  const ints = [...byLayer.keys()].filter((k) => typeof k === 'number').sort((a, b) => a - b);
  for (let i = 1; i < ints.length; i++) for (const a of byLayer.get(ints[i - 1])) for (const b of byLayer.get(ints[i])) invis(a, b);
  const edges = model.transitions.map((tr, i) => {
    const lbl = tr.label ? ` label=${box(measure(tr.label, f.bus) + 10, f.bus + extraH(tr.label, f.bus) + 6)}` : '';
    return `${sid.get(tr.from)} -> ${sid.get(tr.to)} [id="t${i}"${lbl}];`;
  });
  const [nodesep, ranksep] = SEP[lay.density] ?? SEP.normal;
  const src = `digraph { rankdir=${RANKDIR[dir]} nodesep=${nodesep} ranksep=${lay.spacing != null ? pt(lay.spacing) : ranksep} edge [arrowhead=none]
    ${top.map(emit).join('\n')}
    ${ranks.join(' ')}
    ${edges.join('\n')} }`;
  const out = JSON.parse(gv.layout(src, 'json', 'dot'));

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
  return { id: 'root', mode: 'fsm', children, groups, edges: edgesOut, selfLoops: [] };
}
