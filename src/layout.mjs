// Turn the model into an ELK graph, run the layered layout, re-attach model info by id.
import ELK from 'elkjs/lib/elk.bundled.js';
import { DEFAULT_THEME, measure, fonts, extraH } from './measure.mjs';
import { REGISTRY } from './registry.mjs';
import { layoutDot } from './dot.mjs';
import { layoutGrid } from './grid.mjs';

// engine: auto picks the grid engine up to this many states, Graphviz dot above
const GRID_MAX_STATES = 20;

const SIDE = { W: 'WEST', E: 'EAST', N: 'NORTH', S: 'SOUTH' };
const DIR = { right: 'RIGHT', down: 'DOWN', left: 'LEFT', up: 'UP' };
const IO_SIDE = { RIGHT: ['EAST', 'WEST'], LEFT: ['WEST', 'EAST'], DOWN: ['SOUTH', 'NORTH'], UP: ['NORTH', 'SOUTH'] };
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
  const lay = model.layout ?? {}, dir = DIR[lay.direction] ?? 'RIGHT', [inSide, outSide] = IO_SIDE[dir];
  const sp = DENSITY[lay.density] ?? DENSITY.normal;
  const placementOpts = PLACEMENT[lay.placement] ?? PLACEMENT.straight;
  const spacingOpts = {
    'elk.layered.spacing.nodeNodeBetweenLayers': String(lay.spacing ?? sp.between),
    'elk.spacing.nodeNode': String(sp.node), 'elk.spacing.edgeEdge': String(sp.ee), 'elk.spacing.edgeNode': String(sp.en),
  };

  const nodeCount = Object.keys(model.states ?? {}).length + Object.keys(model.ios).length + Object.keys(model.blocks).length;
  const gdefs = model.groups ?? {}, hasGroups = Object.keys(gdefs).length > 0, parent = model.parent ?? {};
  const rootChildren = [], byId = new Map(), groupNodes = new Map();
  for (const g of Object.values(gdefs)) {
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

  if (model.mode === 'fsm') {
    const engine = (lay.engine ?? 'auto') === 'auto' ? (Object.keys(model.states).length <= GRID_MAX_STATES ? 'grid' : 'dot') : lay.engine;
    if (engine === 'grid') return layoutGrid(model, (s) => stateSize(s, f), f, dir);
    if (engine === 'dot') return layoutDot(model, (s) => stateSize(s, f), f, dir);
    const loopStates = new Set(model.transitions.filter((tr) => tr.from === tr.to).map((tr) => tr.from));
    for (const [gn, gnode] of groupNodes) {
      if (gnode.group.members.some((m) => loopStates.has(m))) {
        const padTop = Math.round(f.title + extraH(gnode.group.label, f.title) + 46);
        gnode.layoutOptions['elk.padding'] = `[top=${padTop},left=18,bottom=18,right=18]`;
      }
    }
    for (const s of Object.values(model.states)) {
      const [w, h] = stateSize(s, f);
      const lc = s.layer ? (s.layer === 'first' ? 'FIRST' : 'LAST') : s.initial ? 'FIRST' : null;
      const node = {
        id: s.name, width: w, height: h, state: s,
        ...(lc && { layoutOptions: { 'elk.layered.layering.layerConstraint': lc } }),
      };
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
        ...lay.elk,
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
  for (const [name, io] of Object.entries(model.ios)) {
    // label-sized box so wires route around the IO text
    const node = {
      id: name, width: measure(name, f.io) + 8, height: f.io + 6, io,
      ports: [{ id: name, width: 0, height: 0, layoutOptions: { 'elk.port.side': io.dir === 'in' ? inSide : outSide } }],
      layoutOptions: { 'elk.layered.layering.layerConstraint': io.dir === 'in' ? 'FIRST' : 'LAST', 'elk.portConstraints': 'FIXED_SIDE' },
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
        ...(b.layer && { 'elk.layered.layering.layerConstraint': b.layer === 'first' ? 'FIRST' : 'LAST' }),
      },
    };
    byId.set(b.name, node); place(node);
  }
  for (const gnode of groupNodes.values()) place(gnode);

  const nets = new Map(model.nets.map((n, i) => [`e${i}`, n]));
  const edges = [...nets].map(([id, n]) => ({ id, sources: [n.from], targets: [n.to] }));
  const graph = {
    id: 'root', children: rootChildren, edges,
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': dir, 'elk.edgeRouting': 'ORTHOGONAL',
      ...spacingOpts, 'elk.layered.mergeEdges': 'true', ...placementOpts,
      'elk.layered.considerModelOrder.strategy': nodeCount <= MODEL_ORDER_MAX_NODES ? 'NODES_AND_EDGES' : 'NONE',
      ...(hasGroups && { 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' }),
      ...lay.elk,
    },
  };
  return flatten(await elk.layout(graph), byId, nets, 'net', info);
}
