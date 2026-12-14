// Turn the model into an ELK graph, run the layered layout, re-attach model info by id.
import ELK from 'elkjs/lib/elk.bundled.js';
import { DEFAULT_THEME, measure, fonts, extraH } from './measure.mjs';
import { REGISTRY } from './registry.mjs';

const SIDE = { W: 'WEST', E: 'EAST', N: 'NORTH', S: 'SOUTH' };
const DIR = { right: 'RIGHT', down: 'DOWN', left: 'LEFT', up: 'UP' };
const IO_SIDE = { RIGHT: ['EAST', 'WEST'], LEFT: ['WEST', 'EAST'], DOWN: ['SOUTH', 'NORTH'], UP: ['NORTH', 'SOUTH'] };
const DENSITY = {
  compact: { between: 36, node: 18, ee: 8, en: 10 },
  normal: { between: 56, node: 28, ee: 12, en: 14 },
  wide: { between: 84, node: 42, ee: 16, en: 20 },
};
const elk = new ELK();

export async function layout(model) {
  const fs = Number({ ...DEFAULT_THEME, ...model.theme }.fontSize), f = fonts(fs);
  const lay = model.layout ?? {}, dir = DIR[lay.direction] ?? 'RIGHT', [inSide, outSide] = IO_SIDE[dir];
  const sp = DENSITY[lay.density] ?? DENSITY.normal;
  const spacingOpts = {
    'elk.layered.spacing.nodeNodeBetweenLayers': String(lay.spacing ?? sp.between),
    'elk.spacing.nodeNode': String(sp.node), 'elk.spacing.edgeEdge': String(sp.ee), 'elk.spacing.edgeNode': String(sp.en),
  };

  const gdefs = model.groups ?? {}, hasGroups = Object.keys(gdefs).length > 0, parent = model.parent ?? {};
  const rootChildren = [], byId = new Map(), groupNodes = new Map(), info = new Map();   // port id -> { name, side }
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
      ...spacingOpts, 'elk.layered.mergeEdges': 'true', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      ...(hasGroups && { 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' }),
      ...lay.elk,
    },
  };
  const out = await elk.layout(graph);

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
        Object.assign(c, { x: ax, y: ay, io: src.io, block: src.block });
        for (const p of c.ports ?? []) Object.assign(p, info.get(p.id));
        flatChildren.push(c);
      }
    }
  };
  walk(out, 0, 0);

  const shift = (p, o) => ({ x: p.x + o.x, y: p.y + o.y });
  const flatEdges = rawEdges.map(([e, owner]) => {
    const o = offsets.get(e.container) ?? offsets.get(owner) ?? { x: 0, y: 0 };
    e.net = nets.get(e.id);
    if (o.x || o.y) {
      for (const s of e.sections ?? []) {
        s.startPoint = shift(s.startPoint, o);
        s.endPoint = shift(s.endPoint, o);
        if (s.bendPoints) s.bendPoints = s.bendPoints.map((p) => shift(p, o));
      }
      if (e.junctionPoints) e.junctionPoints = e.junctionPoints.map((p) => shift(p, o));
    }
    return e;
  });

  out.groups = flatGroups;
  out.children = flatChildren;
  out.edges = flatEdges;
  return out;
}
