// Turn the model into an ELK graph, run the layered layout, re-attach model info by id.
import ELK from 'elkjs/lib/elk.bundled.js';
import { DEFAULT_THEME, measure, fonts, extraH } from './measure.mjs';
import { REGISTRY } from './registry.mjs';
import { layoutDot, layerOf, stateLayer } from './dot.mjs';
import { layoutTiming } from './timing.mjs';
import { layoutBitfield } from './bitfield.mjs';
import { layoutGrid } from './grid.mjs';

const SIDE = { W: 'WEST', E: 'EAST', N: 'NORTH', S: 'SOUTH' };
const DIR = { right: 'RIGHT', down: 'DOWN', left: 'LEFT', up: 'UP' };
// the diagram side that inputs flow in from (outputs leave on the opposite one), per ELK direction
const IN_SIDE = { RIGHT: 'W', LEFT: 'E', DOWN: 'N', UP: 'S' }, OPP = { W: 'E', E: 'W', N: 'S', S: 'N' };
const LC = { first: 'FIRST', last: 'LAST' };
// first/last -> ELK layer constraint, integer stage -> ELK partition
const layerOpts = (l) => (typeof l === 'number' ? { 'elk.partitioning.partition': String(l) } : { 'elk.layered.layering.layerConstraint': LC[l] });
const DENSITY = {
  compact: { between: 36, node: 18, ee: 10, en: 16, sl: 20 },
  normal: { between: 56, node: 28, ee: 12, en: 22, sl: 24 },
  wide: { between: 84, node: 42, ee: 16, en: 28, sl: 30 },
};
// Measured: model order costs ~2x layout time at 200 nodes and ~4x at 400, so keep it for small graphs only.
export const MODEL_ORDER_MAX_NODES = 100;
const PLACEMENT = {
  straight: {
    'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
    'elk.layered.nodePlacement.bk.edgeStraightening': 'IMPROVE_STRAIGHTNESS',
    'elk.layered.nodePlacement.favorStraightEdges': 'true',
  },
  compact: { 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX' },
};
const elk = new ELK();

function flatten(out, byId, edgeMap, edgeField, portInfo) {
  const offsets = new Map([['root', { x: 0, y: 0 }]]);
  const flatChildren = [], flatGroups = [], rawEdges = [];
  const walk = (node, ox, oy) => {
    for (const e of node.edges ?? []) rawEdges.push([e, node.id]);
    for (const c of node.children ?? []) {
      const ax = ox + (c.x ?? 0), ay = oy + (c.y ?? 0);
      offsets.set(c.id, { x: ax, y: ay });
      const src = byId.get(c.id);
      if (src?.group) {
        flatGroups.push({ ...c, x: ax, y: ay, group: src.group });
        walk(c, ax, ay);
      } else {
        Object.assign(c, { x: ax, y: ay, ...(src.io && { io: src.io }), ...(src.block && { block: src.block }), ...(src.state && { state: src.state }) });
        if (portInfo) for (const p of c.ports ?? []) Object.assign(p, portInfo.get(p.id));
        flatChildren.push(c);
      }
    }
  };
  walk(out, 0, 0);

  const shift = (p, o) => ({ x: p.x + o.x, y: p.y + o.y });
  const flatEdges = rawEdges.map(([e, owner]) => {
    const o = offsets.get(e.container) ?? offsets.get(owner) ?? { x: 0, y: 0 };
    e[edgeField] = edgeMap.get(e.id);
    if (o.x || o.y) {
      for (const s of e.sections ?? []) {
        s.startPoint = shift(s.startPoint, o);
        s.endPoint = shift(s.endPoint, o);
        if (s.bendPoints) s.bendPoints = s.bendPoints.map((p) => shift(p, o));
      }
      if (e.junctionPoints) e.junctionPoints = e.junctionPoints.map((p) => shift(p, o));
      for (const l of e.labels ?? []) { l.x += o.x; l.y += o.y; }
    }
    return e;
  });
  out.groups = flatGroups;
  out.children = flatChildren;
  out.edges = flatEdges;
  return out;
}

function stateSize(s, f) {
  const tw = Math.max(measure(s.label, f.title) * 1.1, s.outputs ? measure(s.outputs, f.port) : 0);
  const th = f.title + extraH(s.label, f.title) + (s.outputs ? f.port + extraH(s.outputs, f.port) + 14 : 0);
  if (s.shape === 'circle') { const d = Math.max(tw + 34, th + 34, 62); return [d, d]; }
  if (s.shape === 'rounded' || s.shape === 'rect') return [Math.max(tw + 28, 72), Math.max(th + 22, 44)];
  return [Math.max(tw + 38, 74), Math.max(th + 28, 48)];
}

export async function layout(model) {
  if (model.mode === 'timing') return layoutTiming(model);
  if (model.mode === 'bitfield') return layoutBitfield(model);
  const fs = Number({ ...DEFAULT_THEME, ...model.theme }.fontSize), f = fonts(fs);
  const lay = model.layout ?? {}, dir = DIR[lay.direction] ?? 'RIGHT', inSide = IN_SIDE[dir];
  if (model.mode === 'fsm' && lay.engine === 'grid') return layoutGrid(model, (s) => stateSize(s, f), f, dir);
  if (model.mode === 'fsm' && (lay.engine ?? 'auto') !== 'elk') return layoutDot(model, (s) => stateSize(s, f), f, dir);   // no ELK options needed
  const sp = DENSITY[lay.density] ?? DENSITY.normal;
  const placementOpts = PLACEMENT[lay.placement] ?? PLACEMENT.straight;
  const spacingOpts = {
    'elk.layered.spacing.nodeNodeBetweenLayers': String(lay.spacing ?? sp.between),
    'elk.spacing.nodeNode': String(sp.node), 'elk.spacing.edgeEdge': String(sp.ee), 'elk.spacing.edgeNode': String(sp.en),
    'elk.layered.spacing.edgeEdgeBetweenLayers': String(sp.ee), 'elk.layered.spacing.edgeNodeBetweenLayers': String(sp.en),
    'elk.spacing.nodeSelfLoop': String(sp.sl),
  };

  const nodeCount = Object.keys(model.states ?? {}).length + Object.keys(model.ios ?? {}).length + Object.keys(model.blocks ?? {}).length;
  const gdefs = model.groups ?? {}, parent = model.parent ?? {};
  // groups with no block, I/O or state anywhere inside are not drawn: they would float as a bare label
  const live = new Set();
  for (const n of [...Object.keys(model.states ?? {}), ...Object.keys(model.ios ?? {}), ...Object.keys(model.blocks ?? {})]) {
    for (let p = parent[n]; p && !live.has(p); p = parent[p]) live.add(p);
  }
  const hasGroups = live.size > 0;
  const rootChildren = [], byId = new Map(), groupNodes = new Map();
  for (const g of Object.values(gdefs)) {
    if (!live.has(g.name)) continue;
    const padTop = Math.round(f.title + extraH(g.label, f.title) + 18);
    const node = {
      id: g.name, children: [], group: g,
      layoutOptions: {
        'elk.algorithm': 'layered', 'elk.direction': dir, ...spacingOpts,
        'elk.padding': `[top=${padTop},left=18,bottom=18,right=18]`,
      },
    };
    groupNodes.set(g.name, node); byId.set(g.name, node);
  }
  const place = (node) => (groupNodes.get(parent[node.id])?.children ?? rootChildren).push(node);
  const want = new Map();   // node id -> explicit layer (own or a group's), settled against the edges by graphOpts
  const warnings = [], warn = (message) => warnings.push(relaxed(message));
  // stages ELK didn't keep in order (middle stages inside a group, see graphOpts) are reported, not silently lost
  const checkStages = (out) => {
    const at = (n) => ({ RIGHT: 1, DOWN: 1, LEFT: -1, UP: -1 })[dir] * (dir === 'RIGHT' || dir === 'LEFT' ? n.x + n.width / 2 : n.y + n.height / 2);
    const by = new Map();
    for (const n of out.children) { const l = want.get(n.id); if (typeof l === 'number') (by.get(l) ?? by.set(l, []).get(l)).push(at(n)); }
    let before = -Infinity;
    for (const l of [...by.keys()].sort((a, b) => a - b)) {
      if (Math.min(...by.get(l)) <= before + 0.5) return warn(`layer ${l} is not laid out after the earlier stages: ELK could not keep them all in order here`);
      before = Math.max(before, ...by.get(l));
    }
  };
  const constrain = (node, l) => { if (l != null) want.set(node.id, l); };
  // ELK scopes layer constraints to the enclosing graph: each node and group is constrained among its siblings
  const graphOpts = (edges, nodeOf) => {
    const cons = new Map(want);
    // a group sits among its peers by its members' layers: first beats last beats the earliest stage.
    // shortcut: a group holding first and last members is pinned first (its last members are last only inside it) and a
    // group spanning several stages sits at its earliest (both give layout warnings); exact global ranks need ranking
    // leaves before boxing groups
    const lifts = new Map();
    for (const [id, l] of want) for (let p = parent[id]; p; p = parent[p]) (lifts.get(p) ?? lifts.set(p, []).get(p)).push(l);
    for (const [g, ls] of lifts) {
      if (!groupNodes.has(g)) continue;
      cons.set(g, ls.includes('first') ? 'first' : ls.includes('last') ? 'last' : ls.reduce((a, b) => Math.min(a, b)));
      if (ls.includes('first') && ls.includes('last')) warn(`group '${g}' holds first and last members: it is pinned first, its last members are last only inside it`);
    }
    // under INCLUDE_CHILDREN ELK ignores partitions inside groups: there the earliest stage is pinned first, the latest last.
    // shortcut: stages in between are ordered only by reversing edges, which blocks undo (port sides fix wire direction),
    // so a long stage chain inside a group can fold back (checkStages warns); needs ranking leaves before boxing groups
    const ints = new Map([...cons].filter(([, l]) => typeof l === 'number')), span = new Map();
    for (const [id, l] of ints) {
      const s = parent[id] && (span.get(parent[id]) ?? span.set(parent[id], [l, l]).get(parent[id]));
      if (s) { s[0] = Math.min(s[0], l); s[1] = Math.max(s[1], l); }
    }
    for (const [id, l] of ints) {
      const s = span.get(parent[id]);
      if (s && s[0] < s[1] && (l === s[0] || l === s[1])) cons.set(id, l === s[0] ? 'first' : 'last');
    }
    const chain = (id) => { const c = [id]; for (let p = parent[id]; p; p = parent[p]) c.push(p); return c; };
    const pairs = []; // the two nodes (or groups around them) that are siblings in the graph holding each edge
    for (const e of edges) {
      const cu = chain(nodeOf(e.sources[0])), cv = chain(nodeOf(e.targets[0]));
      if (cu[0] === cv[0]) continue;
      const iu = cu.findIndex((x) => cv.includes(x)), iv = iu < 0 ? cv.length : cv.indexOf(cu[iu]);
      pairs.push({ e, ru: cu[(iu < 0 ? cu.length : iu) - 1], rv: cv[iv - 1] });
    }
    // real edges outvote stages: point them up the stages
    const up = (p) => { if (ints.get(p.ru) > ints.get(p.rv)) [p.e.sources, p.e.targets, p.ru, p.rv] = [p.e.targets, p.e.sources, p.rv, p.ru]; };
    pairs.forEach(up);
    // a free node fed by a later stage than it feeds (1 -> free -> 0) would leave ELK's partitions unsolvable (it crashes):
    // it joins the latest stage feeding it, so its edge on to the earlier stage is turned round like any other
    const lo = new Map(), hi = new Map(); // free node -> latest stage reaching it / earliest stage it reaches (via free nodes)
    for (let more = true; more;) {
      more = false;
      for (const { ru, rv } of pairs) {
        const a = ints.get(ru) ?? lo.get(ru), b = ints.get(rv) ?? hi.get(rv);
        if (!cons.has(rv) && a > (lo.get(rv) ?? -Infinity)) { lo.set(rv, a); more = true; }
        if (!cons.has(ru) && b < (hi.get(ru) ?? Infinity)) { hi.set(ru, b); more = true; }
      }
    }
    for (const [x, l] of lo) if (l > hi.get(x)) { ints.set(x, l); cons.set(x, l); }
    pairs.forEach(up);
    for (const { ru, rv } of pairs) {
      const lu = cons.get(ru), lv = cons.get(rv);
      // ELK rejects an edge between two FIRST (or two LAST) nodes: unpin its inner end
      if (lu === lv && LC[lu]) cons.delete(lu === 'first' ? rv : ru);
    }
  let partitioned = false;
    for (const [id, l] of cons) {
      const node = byId.get(id);
      node.layoutOptions = { ...node.layoutOptions, ...layerOpts(l) };
      partitioned ||= typeof l === 'number';
    }
    const parts = { 'elk.partitioning.activate': 'true' };
    if (partitioned) for (const gnode of groupNodes.values()) Object.assign(gnode.layoutOptions, parts);
    // partitions only order nodes of one connected component
    return partitioned ? { ...parts, 'elk.separateConnectedComponents': 'false' } : {};
  };

  if (model.mode === 'fsm') {
    const loopStates = new Set(model.transitions.filter((tr) => tr.from === tr.to).map((tr) => tr.from));
    for (const [gn, gnode] of groupNodes) {
      if (gnode.group.members.some((m) => loopStates.has(m))) {
        const padTop = Math.round(f.title + extraH(gnode.group.label, f.title) + 46);
        gnode.layoutOptions['elk.padding'] = `[top=${padTop},left=18,bottom=18,right=18]`;
      }
    }
    for (const s of Object.values(model.states)) {
      const [w, h] = stateSize(s, f);
      const node = { id: s.name, width: w, height: h, state: s };
      constrain(node, stateLayer(model, s));
      byId.set(s.name, node); place(node);
    }
    for (const gnode of groupNodes.values()) place(gnode);

    const trMap = new Map(), edges = [], rawLoops = [];
    model.transitions.forEach((tr, i) => {
      if (tr.from === tr.to) { rawLoops.push(tr); return; }
      const id = `t${i}`;
      trMap.set(id, tr);
      edges.push({
        id, sources: [tr.from], targets: [tr.to],
        ...(tr.label && { labels: [{ text: tr.label, width: measure(tr.label, f.bus) + 10, height: f.bus + extraH(tr.label, f.bus) + 6 }] }),
      });
    });
    const src = new Map(edges.map((e) => [e.id, e.sources[0]])), partOpts = graphOpts(edges, (id) => id);
    const graph = {
      id: 'root', children: rootChildren, edges,
      layoutOptions: {
        'elk.algorithm': 'layered', 'elk.direction': dir, 'elk.edgeRouting': 'ORTHOGONAL',
        ...spacingOpts, 'elk.layered.mergeEdges': 'false', 'elk.spacing.edgeEdge': '18',
        'elk.edgeLabels.placement': 'CENTER', ...placementOpts,
        'elk.layered.considerModelOrder.strategy': nodeCount <= MODEL_ORDER_MAX_NODES ? 'NODES_AND_EDGES' : 'NONE',
        ...(hasGroups && { 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' }),
        ...partOpts, ...lay.elk,
      },
    };
    const out = flatten(await elkLayout(graph, byId, warnings), byId, trMap, 'transition');
    unreverse(out.edges, src);
    checkStages(out);
    out.warnings = warnings;
    const byState = new Map(out.children.map((c) => [c.id, c]));
    const loopCount = new Map();
    out.mode = 'fsm';
    out.engine = 'elk';
    out.selfLoops = rawLoops.map((tr) => {
      const idx = loopCount.get(tr.from) ?? 0;
      loopCount.set(tr.from, idx + 1);
      const sn = byState.get(tr.from);
      return { stateId: tr.from, transition: tr, indexOnState: idx, x: sn.x, y: sn.y, width: sn.width, height: sn.height, state: sn.state };
    });
    return out;
  }

  const info = new Map();   // port id -> { name, side }
  const flipped = new Set(), ioLc = new Map(), pinned = Object.values(model.blocks).some((b) => LC[layerOf(model, b.name, b.layer)]);
  for (const [name, io] of Object.entries(model.ios)) {
    // the requested diagram side: the inflow side is the first layer, the opposite one the last; the port faces inwards.
    // shortcut: a side across the flow (N/S when flowing right) only turns the port, ELK layered can't pin a node to it
    // An I/O on the side against its flow (an input on the outflow side) has its wires reversed for ELK, which rejects
    // edges out of LAST / into FIRST nodes; with blocks pinned first/last the I/Os take a *_SEPARATE layer of their own,
    // since ELK also rejects a LAST block driving a LAST output.
    const side = io.side ?? (io.dir === 'in' ? inSide : OPP[inSide]), label = io.label ?? name;
    const lc = side === inSide ? 'FIRST' : side === OPP[inSide] ? 'LAST' : null;
    if (lc && (lc === 'FIRST') !== (io.dir === 'in')) flipped.add(name);
    ioLc.set(name, lc);
    // label-sized box so wires route around the IO text; the port needs an id of its own or ELK ignores its side
    const node = {
      id: name, width: measure(label, f.io) + 8, height: f.io + 6 + extraH(label, f.io), io: { ...io, side },
      ports: [{ id: `${name}:io`, width: 0, height: 0, layoutOptions: { 'elk.port.side': SIDE[OPP[side]] } }],
      layoutOptions: { ...(lc && { 'elk.layered.layering.layerConstraint': pinned ? `${lc}_SEPARATE` : lc }), 'elk.portConstraints': 'FIXED_SIDE' },
    };
    byId.set(name, node); place(node);
  }
  for (const b of Object.values(model.blocks)) {
    const reg = REGISTRY[b.type], [w, h] = b.size ?? reg.size(b, { fs, f });
    const ports = [];
    for (const [s, list] of Object.entries(b.ports)) {
      list.forEach((p, i) => {
        const id = `${b.name}.${p}`;
        info.set(id, { name: p, side: s });
        // ELK orders W/S ports counter-clockwise, so reverse them to keep spec order top->bottom / left->right
        ports.push({ id, width: 0, height: 0, layoutOptions: { 'elk.port.side': SIDE[s], 'elk.port.index': String(s === 'W' || s === 'S' ? list.length - 1 - i : i) } });
      });
    }
    const bd = reg.margins?.(b, fs) ?? { top: 4, bottom: 6 };
    const node = {
      id: b.name, width: w, height: h, block: b, ports,
      layoutOptions: {
        'elk.portConstraints': 'FIXED_ORDER', 'elk.spacing.portsSurrounding': `[top=${bd.top},left=0,bottom=${bd.bottom},right=0]`,
      },
    };
    constrain(node, layerOf(model, b.name, b.layer));
    byId.set(b.name, node); place(node);
  }
  for (const gnode of groupNodes.values()) place(gnode);

  const nets = new Map(model.nets.map((n, i) => [`e${i}`, n]));
  const end = (p) => (ioLc.has(p) ? `${p}:io` : p);
  const edges = [], halves = new Map();   // net id -> id of its second half
  for (const [id, n] of nets) {
    // two I/Os pinned to the same side can't be wired directly (ELK rejects edges between two FIRST or two LAST nodes),
    // so the net turns at an interior point and is joined up again after layout
    if (ioLc.get(n.from) && ioLc.get(n.from) === ioLc.get(n.to)) {
      // (two ports, or ELK merges both halves into one hyperedge with a junction at the turn)
      const mid = `,${id}`;
      byId.set(mid, { id: mid, width: 0, height: 0, ports: [{ id: `${mid}.a` }, { id: `${mid}.b` }] }); rootChildren.push(byId.get(mid));
      halves.set(id, `${id}:2`);
      edges.push({ id, sources: [end(n.from)], targets: [`${mid}.a`] }, { id: `${id}:2`, sources: [`${mid}.b`], targets: [end(n.to)] });
    } else edges.push({ id, sources: [end(n.from)], targets: [end(n.to)] });
  }
  // a wire to an I/O on the side against its flow runs backwards for ELK, which rejects edges out of LAST / into FIRST nodes
  const nodeOf = (p) => p.split(/[.:]/)[0];
  const src = new Map(edges.map((e) => [e.id, e.sources[0]]));
  for (const e of edges) {
    if (flipped.has(nodeOf(e.sources[0])) || flipped.has(nodeOf(e.targets[0]))) [e.sources, e.targets] = [e.targets, e.sources];
  }
  const partOpts = graphOpts(edges, nodeOf);
  const graph = {
    id: 'root', children: rootChildren, edges,
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': dir, 'elk.edgeRouting': 'ORTHOGONAL',
      ...spacingOpts, 'elk.layered.mergeEdges': 'true', ...placementOpts,
      'elk.layered.considerModelOrder.strategy': nodeCount <= MODEL_ORDER_MAX_NODES ? 'NODES_AND_EDGES' : 'NONE',
      ...(hasGroups && { 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' }),
      ...partOpts, ...lay.elk,
    },
  };
  const out = flatten(await elkLayout(graph, byId, warnings), byId, nets, 'net', info);
  unreverse(out.edges, src);
  checkStages(out);
  out.warnings = warnings;
  if (halves.size) {
    const byEdge = new Map(out.edges.map((e) => [e.id, e]));
    for (const [id, id2] of halves) {
      const a = byEdge.get(id), b = byEdge.get(id2), [sa] = a.sections, [sb] = b.sections;
      const pts = straighten([sa.startPoint, ...(sa.bendPoints ?? []), sa.endPoint, sb.startPoint, ...(sb.bendPoints ?? []), sb.endPoint]);
      Object.assign(sa, { startPoint: pts[0], bendPoints: pts.slice(1, -1), endPoint: pts.at(-1), outgoingShape: sb.outgoingShape });
      a.targets = b.targets;
      if (b.junctionPoints) a.junctionPoints = [...(a.junctionPoints ?? []), ...b.junctionPoints];
    }
    const gone = new Set(halves.values());
    out.edges = out.edges.filter((e) => !gone.has(e.id));
    out.children = out.children.filter((c) => !c.id.startsWith(','));
  }
  if (lay.placement !== 'compact') alignIO(out, parent, f, Math.max(7, Number(model.theme?.bus ?? DEFAULT_THEME.bus) + 4));
  return out;
}

// ELK separates I/O labels like full blocks. Where port pitch is tighter,
// slide a lone label along its side to remove a two-bend dogleg. Never move
// a shared terminal or reroute around an obstacle by crossing it instead.
function alignIO(g, parent, f, clearance) {
  const nodes = new Map(g.children.map(n => [n.id, n]));
  const degree = new Map();
  const box = n => ({ x: n.x, y: n.y, width: n.width, height: n.height });
  const span = (a, b) => ({
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
  });
  const near = (a, b, d) => a.x < b.x + b.width + d && b.x < a.x + a.width + d
    && a.y < b.y + b.height + d && b.y < a.y + a.height + d;
  const wires = new Map();
  for (const e of g.edges) {
    for (const id of [e.net.from, e.net.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
    const segments = [];
    for (const s of e.sections ?? []) {
      const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      for (let i = 1; i < pts.length; i++) segments.push(span(pts[i - 1], pts[i]));
    }
    wires.set(e, segments);
  }
  for (const e of g.edges) {
    const { from, to } = e.net;
    if (degree.get(from) !== 1 || degree.get(to) !== 1 || e.junctionPoints?.length || e.sections?.length !== 1) continue;
    const s = e.sections[0];
    if (s.bendPoints?.length !== 2) continue;
    const input = nodes.get(from)?.io;
    const io = nodes.get(input ? from : to), block = nodes.get((input ? to : from).split('.')[0]);
    if (!io?.io || !block?.block || parent[io.id]) continue;
    const [a, b, c, d] = [s.startPoint, ...s.bendPoints, s.endPoint];
    const axis = 'WE'.includes(io.io.side) ? 'x' : 'y', cross = axis === 'x' ? 'y' : 'x';
    if (Math.abs(a[cross] - b[cross]) > 0.01 || Math.abs(c[cross] - d[cross]) > 0.01 || Math.abs(b[axis] - c[axis]) > 0.01
      || (b[axis] - a[axis]) * (d[axis] - c[axis]) <= 0) continue;
    const end = input ? a : d, fixed = input ? d : a;
    const delta = fixed[cross] - end[cross];
    const route = span(fixed, { ...end, [cross]: fixed[cross] });
    // Check the entire label movement to preserve I/O order, plus the new
    // wire. Group borders can be crossed, but keep clear of their headings.
    const sweep = box(io);
    sweep[cross] += Math.min(0, delta);
    sweep[cross === 'x' ? 'width' : 'height'] += Math.abs(delta);
    const blocked = b => near(sweep, b, clearance) || near(route, b, clearance);
    if (g.children.some(n => n !== io && n !== block && blocked(n))) continue;
    if (g.groups.some(n => near(sweep, n, clearance) || near(route,
      { ...box(n), height: f.title + extraH(n.group.label, f.title) + 10 }, clearance))) continue;
    // A perpendicular through-wire may already cross the moving run. Keep
    // that crossing only when both positions clear its ends and our turns.
    const run = input ? span(a, b) : span(c, d);
    const along = axis === 'x' ? 'width' : 'height', across = axis === 'x' ? 'height' : 'width';
    const wireBlocks = seg => {
      if (near(sweep, seg, clearance)) return true;
      if (!near(route, seg, clearance)) return false;
      return !(seg[along] === 0 && seg[axis] > run[axis] + clearance
        && seg[axis] < run[axis] + run[along] - clearance
        && seg[cross] < Math.min(end[cross], fixed[cross]) - clearance
        && seg[cross] + seg[across] > Math.max(end[cross], fixed[cross]) + clearance);
    };
    let hit = false;
    for (const [other, segments] of wires) {
      if (other !== e && segments.some(wireBlocks)) { hit = true; break; }
    }
    if (hit) continue;
    io[cross] += delta;
    end[cross] = fixed[cross];
    delete s.bendPoints;
    wires.set(e, [route]);
  }
}

// Drop repeated points and points inside a straight run, including the out-and-back spike a turn point can leave.
function straighten(pts) {
  const out = [];
  for (const q of pts) {
    while (out.length >= 2) {
      const [a, b] = out.slice(-2);
      if ((a.x === b.x && b.x === q.x) || (a.y === b.y && b.y === q.y)) out.pop(); else break;
    }
    const l = out.at(-1);
    if (!l || l.x !== q.x || l.y !== q.y) out.push(q);
  }
  return out;
}

// Undo the edge reversals made for ELK (an edge is reversed when it no longer starts at its original source):
// endpoints, section order and the section's shape/section references.
function unreverse(edges, src) {
  const flip = (sc) => ({
    ...sc, startPoint: sc.endPoint, endPoint: sc.startPoint, bendPoints: sc.bendPoints && [...sc.bendPoints].reverse(),
    incomingShape: sc.outgoingShape, outgoingShape: sc.incomingShape, incomingSections: sc.outgoingSections, outgoingSections: sc.incomingSections,
  });
  for (const e of edges) {
    if (e.sources[0] === src.get(e.id)) continue;
    e.sections = (e.sections ?? []).reverse().map(flip);
    [e.sources, e.targets] = [e.targets, e.sources];
  }
}

// ELK rejects some constraint mixes the pre-pass doesn't foresee (an edge between two FIRST nodes, a pinned node in a
// partitioned graph...). Relax one thing per retry, most specific first, and say what was dropped: a valid spec always
// lays out, in at most 5 ELK calls.
const PIN = 'elk.layered.layering.layerConstraint', PART = 'elk.partitioning.partition', ORDER = 'elk.layered.considerModelOrder.strategy';
const relaxed = (message) => ({ code: 'layout-relaxed', severity: 'warning', message, path: 'layout', line: null, col: null });
export async function elkLayout(graph, byId, warnings = []) {
  const nodes = () => [...byId.values(), graph];
  const warn = (message) => warnings.push(relaxed(message));
  for (let named = true; ;) {
    try { return await elk.layout(graph); } catch (err) {
      const msg = String(err?.message ?? err);
      // the node path joins ids with '.', and ids may hold quotes: match the full tail, longest id first
      const hit = named && /has its layer constraint/.test(msg) &&
        [...byId.keys()].sort((a, b) => b.length - a.length).find((id) => byId.get(id).layoutOptions?.[PIN] && msg.includes(`.${id}' has its layer constraint`));
      const pinned = nodes().filter((n) => n.layoutOptions?.[PIN]), parted = nodes().filter((n) => n.layoutOptions?.[PART]);
      if (/hierarchical ports/.test(msg) && graph.layoutOptions[ORDER] !== 'NONE') graph.layoutOptions[ORDER] = 'NONE'; // ELK bug, no visible loss
      else if (hit) { delete byId.get(hit).layoutOptions[PIN]; named = false; warn(`layer pin of '${hit}' dropped: ELK can't honour it with these wires`); }
      else if (parted.length) {
        for (const n of nodes()) { delete n.layoutOptions?.[PART]; delete n.layoutOptions?.['elk.partitioning.activate']; }
        warn('layer stages dropped: ELK can\'t order these wires by them');
      } else if (pinned.length) {
        for (const n of pinned) delete n.layoutOptions[PIN];
        warn('first/last layer pins and I/O sides dropped: ELK can\'t honour them with these wires');
      } else throw err;
    }
  }
}
