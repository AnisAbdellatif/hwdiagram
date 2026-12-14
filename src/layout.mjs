// Turn the model into an ELK graph, run the layered layout, re-attach model info by id.
import ELK from 'elkjs/lib/elk.bundled.js';
import { DEFAULT_THEME, measure, fonts } from './measure.mjs';
import { REGISTRY } from './registry.mjs';

const SIDE = { W: 'WEST', E: 'EAST', N: 'NORTH', S: 'SOUTH' };
const elk = new ELK();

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
    children.push({
      id: b.name, width: w, height: h, block: b, ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_ORDER', 'elk.spacing.portsSurrounding': `[top=${bd.top},left=0,bottom=${bd.bottom},right=0]` },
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
