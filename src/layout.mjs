// Turn the model into an ELK graph, run the layered layout, re-attach model info by id.
import ELK from 'elkjs/lib/elk.bundled.js';
import { DEFAULT_THEME, measure, fonts, bands } from './measure.mjs';

const SIDE = { W: 'WEST', E: 'EAST', N: 'NORTH', S: 'SOUTH' };
const elk = new ELK();
const maxW = (list, sz) => Math.max(0, ...list.map((p) => measure(p, sz)));

function sizeOf(b, fs) {
  const f = fonts(fs), { W, E, N, S } = b.ports;
  switch (b.type) {
    case 'box': case 'reg': {
      const { top, bottom } = bands(b, fs);
      const lw = maxW(W, f.port) + maxW(E, f.port) + 28;
      const nsw = Math.max((N.length + 1) * Math.max(46, maxW(N, f.port) + 12), (S.length + 1) * Math.max(46, maxW(S, f.port) + 12));
      const w = Math.max(measure(b.label, f.title) * 1.1 + 24, lw, nsw, b.type === 'reg' ? 60 : 90);
      return [w, Math.max(Math.max(W.length, E.length) * 26 + top + bottom - 10, 64)];
    }
    case 'op': return [Math.max(measure(b.label, f.op) + 24, 56), Math.max(W.length, E.length) * 24 + 16];
    case 'mux': return [34, 28 * Math.max(W.length, 2) + 18];
    case 'and': case 'or': case 'xor': return [52, 22 * Math.max(W.length, 2) + 12];
    case 'not': return [40, 34];
    case 'const': return [Math.max(measure(b.label, f.op) + 10, 22), 18];
    default: { const d = Math.max(46, f.sym * 2.1); return [d, d]; }
  }
}

export async function layout(model) {
  const fs = Number({ ...DEFAULT_THEME, ...model.theme }.fontSize), f = fonts(fs);
  const children = [], info = new Map();   // port id -> { name, side }
  for (const [name, io] of Object.entries(model.ios)) {
    // label-sized box so wires route around the IO text
    children.push({
      id: name, width: measure(name, f.io) + 8, height: f.io + 6, io,
      ports: [{ id: name, width: 0, height: 0, layoutOptions: { 'elk.port.side': io.dir === 'in' ? 'EAST' : 'WEST' } }],
      layoutOptions: { 'elk.layered.layering.layerConstraint': io.dir === 'in' ? 'FIRST' : 'LAST', 'elk.portConstraints': 'FIXED_SIDE' },
    });
  }
  for (const b of Object.values(model.blocks)) {
    const [w, h] = sizeOf(b, fs);
    const ports = [];
    for (const [s, list] of Object.entries(b.ports)) {
      list.forEach((p, i) => {
        const id = `${b.name}.${p}`;
        info.set(id, { name: p, side: s });
        // ELK orders W/S ports counter-clockwise, so reverse them to keep spec order top->bottom / left->right
        ports.push({ id, width: 0, height: 0, layoutOptions: { 'elk.port.side': SIDE[s], 'elk.port.index': String(s === 'W' || s === 'S' ? list.length - 1 - i : i) } });
      });
    }
    const boxy = b.type === 'box' || b.type === 'reg', bd = boxy ? bands(b, fs) : null;
    children.push({
      id: b.name, width: w, height: h, block: b, ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_ORDER', 'elk.spacing.portsSurrounding': `[top=${boxy ? bd.top : 4},left=0,bottom=${boxy ? bd.bottom : 6},right=0]` },
    });
  }
  const nets = new Map(model.nets.map((n, i) => [`e${i}`, n]));
  const edges = [...nets].map(([id, n]) => ({ id, sources: [n.from], targets: [n.to] }));
  const graph = {
    id: 'root', children, edges,
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.spacing.nodeNodeBetweenLayers': '56', 'elk.spacing.nodeNode': '28', 'elk.spacing.edgeEdge': '12',
      'elk.spacing.edgeNode': '14', 'elk.layered.mergeEdges': 'true', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    },
  };
  const out = await elk.layout(graph);
  const byId = new Map(children.map((c) => [c.id, c]));
  for (const c of out.children) {
    const src = byId.get(c.id);
    Object.assign(c, { io: src.io, block: src.block });
    for (const p of c.ports ?? []) Object.assign(p, info.get(p.id));
  }
  for (const e of out.edges) e.net = nets.get(e.id);
  return out;
}
