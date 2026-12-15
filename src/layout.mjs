// Turn the model into an ELK graph, run the layered layout, re-attach model info by id.
import ELK from 'elkjs/lib/elk.bundled.js';
import { DEFAULT_THEME, measure, fonts, extraH } from './measure.mjs';
import { REGISTRY } from './registry.mjs';
import { layoutDot, layerOf, stateLayer } from './dot.mjs';

const SIDE = { W: 'WEST', E: 'EAST', N: 'NORTH', S: 'SOUTH' };
const DIR = { right: 'RIGHT', down: 'DOWN', left: 'LEFT', up: 'UP' };
// the diagram side that inputs flow in from (outputs leave on the opposite one), per ELK direction
const IN_SIDE = { RIGHT: 'W', LEFT: 'E', DOWN: 'N', UP: 'S' }, OPP = { W: 'E', E: 'W', N: 'S', S: 'N' };
const LC = { first: 'FIRST', last: 'LAST' };
// first/last -> ELK layer constraint, integer stage -> ELK partition
const layerOpts = (l) => (typeof l === 'number' ? { 'elk.partitioning.partition': String(l) } : { 'elk.layered.layering.layerConstraint': LC[l] });
const DENSITY = {
  compact: { between: 36, node: 18, ee: 8, en: 10 },
  normal: { between: 56, node: 28, ee: 12, en: 14 },
  wide: { between: 84, node: 42, ee: 16, en: 20 },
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
  const fs = Number({ ...DEFAULT_THEME, ...model.theme }.fontSize), f = fonts(fs);
  const lay = model.layout ?? {}, dir = DIR[lay.direction] ?? 'RIGHT', inSide = IN_SIDE[dir];
  if (model.mode === 'fsm' && (lay.engine ?? 'dot') === 'dot') return layoutDot(model, (s) => stateSize(s, f), f, dir);   // no ELK options needed
  const sp = DENSITY[lay.density] ?? DENSITY.normal;
  const placementOpts = PLACEMENT[lay.placement] ?? PLACEMENT.straight;
  const spacingOpts = {
    'elk.layered.spacing.nodeNodeBetweenLayers': String(lay.spacing ?? sp.between),
    'elk.spacing.nodeNode': String(sp.node), 'elk.spacing.edgeEdge': String(sp.ee), 'elk.spacing.edgeNode': String(sp.en),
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
  // explicit layers (own or a group's). ELK scopes layer constraints and partitions to the enclosing graph, so a layer is
  // also lifted onto every group around the node when it is the only layer among that group's members
  const lifted = new Map();
  let partitioned = false;
  const constrain = (node, l) => {
    if (l == null) return;
    node.layoutOptions = { ...node.layoutOptions, ...layerOpts(l) };
    partitioned ||= typeof l === 'number';
    for (let p = parent[node.id]; p; p = parent[p]) (lifted.get(p) ?? lifted.set(p, new Set()).get(p)).add(l);
  };
  const graphOpts = () => {
    for (const [gn, ls] of lifted) if (ls.size === 1) Object.assign(groupNodes.get(gn).layoutOptions, layerOpts([...ls][0]));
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
    const graph = {
      id: 'root', children: rootChildren, edges,
      layoutOptions: {
        'elk.algorithm': 'layered', 'elk.direction': dir, 'elk.edgeRouting': 'ORTHOGONAL',
        ...spacingOpts, 'elk.layered.mergeEdges': 'false', 'elk.spacing.edgeEdge': '18',
        'elk.edgeLabels.placement': 'CENTER', ...placementOpts,
        'elk.layered.considerModelOrder.strategy': nodeCount <= MODEL_ORDER_MAX_NODES ? 'NODES_AND_EDGES' : 'NONE',
        ...(hasGroups && { 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' }),
        ...graphOpts(), ...lay.elk,
      },
    };
    const out = flatten(await elk.layout(graph), byId, trMap, 'transition');
    const byState = new Map(out.children.map((c) => [c.id, c]));
    const loopCount = new Map();
    out.mode = 'fsm';
    out.selfLoops = rawLoops.map((tr) => {
      const idx = loopCount.get(tr.from) ?? 0;
      loopCount.set(tr.from, idx + 1);
      const sn = byState.get(tr.from);
      return { stateId: tr.from, transition: tr, indexOnState: idx, x: sn.x, y: sn.y, width: sn.width, height: sn.height, state: sn.state };
    });
    return out;
  }

  const info = new Map();   // port id -> { name, side }
  const flipped = new Set(), pinned = Object.values(model.blocks).some((b) => LC[layerOf(model, b.name, b.layer)]);
  for (const [name, io] of Object.entries(model.ios)) {
    // the requested diagram side: the inflow side is the first layer, the opposite one the last; the port faces inwards.
    // shortcut: a side across the flow (N/S when flowing right) only turns the port, ELK layered can't pin a node to it
    // An I/O on the side against its flow (an input on the outflow side) has its wires reversed for ELK, which rejects
    // edges out of LAST / into FIRST nodes; with blocks pinned first/last the I/Os take a *_SEPARATE layer of their own,
    // since ELK also rejects a LAST block driving a LAST output.
    const side = io.side ?? (io.dir === 'in' ? inSide : OPP[inSide]), label = io.label ?? name;
    const lc = side === inSide ? 'FIRST' : side === OPP[inSide] ? 'LAST' : null;
    if (lc && (lc === 'FIRST') !== (io.dir === 'in')) flipped.add(name);
    // label-sized box so wires route around the IO text
    const node = {
      id: name, width: measure(label, f.io) + 8, height: f.io + 6 + extraH(label, f.io), io: { ...io, side },
      ports: [{ id: name, width: 0, height: 0, layoutOptions: { 'elk.port.side': SIDE[OPP[side]] } }],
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
  const rev = new Set([...nets].filter(([, n]) => flipped.has(n.from) || flipped.has(n.to)).map(([id]) => id));
  const edges = [...nets].map(([id, n]) => (rev.has(id) ? { id, sources: [n.to], targets: [n.from] } : { id, sources: [n.from], targets: [n.to] }));
  const graph = {
    id: 'root', children: rootChildren, edges,
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': dir, 'elk.edgeRouting': 'ORTHOGONAL',
      ...spacingOpts, 'elk.layered.mergeEdges': 'true', ...placementOpts,
      'elk.layered.considerModelOrder.strategy': nodeCount <= MODEL_ORDER_MAX_NODES ? 'NODES_AND_EDGES' : 'NONE',
      ...(hasGroups && { 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' }),
      ...graphOpts(), ...lay.elk,
    },
  };
  const out = flatten(await elk.layout(graph), byId, nets, 'net', info);
  for (const e of out.edges) {
    if (!rev.has(e.id)) continue;
    e.sections = (e.sections ?? []).reverse().map((sc) => ({ ...sc, startPoint: sc.endPoint, endPoint: sc.startPoint, bendPoints: sc.bendPoints && [...sc.bendPoints].reverse() }));
  }
  return out;
}
