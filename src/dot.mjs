// FSM layout with Graphviz dot (layout.engine: dot): curved transitions, native self-loops, clusters for groups.
import { Graphviz } from '@hpcc-js/wasm-graphviz';

const RANKDIR = { RIGHT: 'LR', DOWN: 'TB', LEFT: 'RL', UP: 'BT' };
const q = JSON.stringify;   // dot accepts JSON-style quoted strings, incl. \n line breaks
let gvP;

/** model: parsed fsm model; size(state) -> [w, h] px; f: font sizes; dir: ELK direction. Returns the ELK-shaped graph renderFsmSvg reads. */
export async function layoutDot(model, size, f, dir) {
  const gv = await (gvP ??= Graphviz.load());
  const pt = (px) => px / 72;   // dot sizes are inches
  const kids = new Map();       // group -> child names (states and groups)
  for (const [m, p] of Object.entries(model.parent ?? {})) (kids.get(p) ?? kids.set(p, []).get(p)).push(m);
  const node = (s) => {
    const [w, h] = size(s);
    const shape = s.shape === 'ellipse' || s.shape === 'circle' ? 'ellipse' : 'box';
    return `${q(s.name)} [shape=${shape} fixedsize=true width=${pt(w)} height=${pt(h)} label=""];`;
  };
  const emit = (name) => model.groups[name]
    ? `subgraph ${q(`cluster_${name}`)} { label=${q(model.groups[name].label)} labeljust=l fontsize=${f.title} margin=16 ${(kids.get(name) ?? []).map(emit).join(' ')} }`
    : node(model.states[name]);
  const top = [...Object.keys(model.groups ?? {}), ...Object.keys(model.states)].filter((n) => !model.parent?.[n]);
  const rank = (r, pick) => { const ns = Object.values(model.states).filter((s) => !model.parent?.[s.name] && pick(s)).map((s) => q(s.name)); return ns.length ? `{rank=${r}; ${ns.join(' ')}}` : ''; };
  // rank=min is silently ignored once clusters exist, so lead with the initial state another way:
  // DFS from it and let back edges (and edges into it) not constrain ranking.
  const back = new Set(), seen = new Set(), on = new Set(), adj = new Map();
  model.transitions.forEach((tr, i) => (adj.get(tr.from) ?? adj.set(tr.from, []).get(tr.from)).push([tr.to, i]));
  const dfs = (n) => { seen.add(n); on.add(n); for (const [m, i] of adj.get(n) ?? []) { if (on.has(m)) back.add(i); else if (!seen.has(m)) dfs(m); } on.delete(n); };
  const states = Object.values(model.states);
  for (const s of [...states.filter((s) => s.initial), ...states]) if (!seen.has(s.name)) dfs(s.name);
  const rev = (i) => back.has(i) || model.states[model.transitions[i].to].initial;
  const edges = model.transitions.map((tr, i) => (rev(i) && tr.from !== tr.to
    ? `${q(tr.to)} -> ${q(tr.from)} [dir=back` : `${q(tr.from)} -> ${q(tr.to)} [`) + ` id=${q(`t${i}`)}${tr.label ? ` label=${q(tr.label)}` : ''}];`);
  const src = `digraph { rankdir=${RANKDIR[dir]} newrank=true remincross=true ordering=out nodesep=0.5 ranksep=0.6 fontname="Helvetica" node [fontname="Helvetica"] edge [fontname="Helvetica" fontsize=${f.bus} arrowhead=none arrowtail=none]
    ${top.map(emit).join('\n')}
    ${rank('min', (s) => s.layer === 'first')} ${rank('max', (s) => s.layer === 'last')}
    ${edges.join('\n')} }`;
  const out = JSON.parse(gv.layout(src, 'json', 'dot'));

  const H = +out.bb.split(',')[3], P = (x, y) => ({ x: +x, y: H - +y });   // dot y points up
  const children = [], groups = [];
  for (const o of out.objects ?? []) {
    if (o.bb) {
      const [x0, y0, x1, y1] = o.bb.split(',').map(Number);
      groups.push({ id: o.name.slice(8), x: x0, y: H - y1, width: x1 - x0, height: y1 - y0, group: model.groups[o.name.slice(8)] });
    } else if (model.states[o.name]) {
      const c = P(...o.pos.split(',')), w = o.width * 72, h = o.height * 72;
      children.push({ id: o.name, x: c.x - w / 2, y: c.y - h / 2, width: w, height: h, state: model.states[o.name] });
    }
  }
  groups.sort((a, b) => b.width * b.height - a.width * a.height);   // outer clusters first so inner ones paint on top
  const edgesOut = (out.edges ?? []).map((e) => {
    // pos: "e,ex,ey x0,y0 x1,y1 ..." = arrow tip, then cubic B-spline control points (3n+1)
    let end = null;
    const pts = e.pos.split(' ').flatMap((tok) => {
      if (tok.startsWith('e,')) { end = P(...tok.slice(2).split(',')); return []; }
      return tok.startsWith('s,') ? [] : [P(...tok.split(','))];
    });
    const t = model.transitions[+e.id.slice(1)];
    if (rev(+e.id.slice(1)) && t.from !== t.to) pts.reverse();   // laid out tail-to-head; draw head-to-tail
    const lp = e.lp && P(...e.lp.split(','));
    return {
      id: e.id, transition: model.transitions[+e.id.slice(1)], curve: pts, tip: end,
      ...(lp && { labels: [{ x: lp.x, y: lp.y, width: 0, height: 0 }] }),
    };
  });
  return { id: 'root', mode: 'fsm', children, groups, edges: edgesOut, selfLoops: [] };
}
