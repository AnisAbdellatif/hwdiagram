// Model -> elkjs graph -> positioned graph. Ports keep their declared side and order.
import ELK from 'elkjs/lib/elk.bundled.js';

const SIDE = { W: 'WEST', E: 'EAST', N: 'NORTH', S: 'SOUTH' };
const CH = 6.4;                                              // rough text width per character (px) for sizing
const tw = (s, k = 1) => String(s).length * CH * k;

function sizeOf(b) {
  const nW = b.ports.W.length, nE = b.ports.E.length, nN = b.ports.N.length, nS = b.ports.S.length;
  switch (b.type) {
    case 'box': case 'reg': {
      const lw = Math.max(...b.ports.W.map((p) => tw(p)), 0) + Math.max(...b.ports.E.map((p) => tw(p)), 0) + 28;
      const w = Math.max(tw(b.label, 1.25) + 24, lw, (Math.max(nN, nS) + 1) * 46, b.type === 'reg' ? 60 : 90);
      return [w, Math.max(Math.max(nW, nE) * 26 + 42, 64)];
    }
    case 'op': return [Math.max(tw(b.label) + 24, 56), Math.max(nW, nE) * 24 + 16];
    case 'mux': return [34, 28 * Math.max(nW, 2) + 18];
    case 'and': case 'or': case 'xor': return [52, 22 * Math.max(nW, 2) + 12];
    case 'not': return [40, 34];
    case 'const': return [Math.max(tw(b.label) + 10, 22), 18];
    default: return [46, 46];                                  // add, sub, mul, cmp
  }
}

export async function layout(model) {
  const children = [];
  for (const [name, io] of Object.entries(model.ios)) {
    children.push({
      id: name, width: 6, height: 6, io,
      ports: [{ id: name, width: 0, height: 0, layoutOptions: { 'elk.port.side': io.dir === 'in' ? 'EAST' : 'WEST' } }],
      layoutOptions: { 'elk.layered.layering.layerConstraint': io.dir === 'in' ? 'FIRST' : 'LAST', 'elk.portConstraints': 'FIXED_SIDE' },
    });
  }
  for (const b of Object.values(model.blocks)) {
    const [w, h] = sizeOf(b);
    const ports = [];
    for (const [s, list] of Object.entries(b.ports)) {
      list.forEach((p, i) => ports.push({
        id: `${b.name}.${p}`, name: p, side: s, width: 0, height: 0,
        // ELK numbers ports clockwise: W and S run backwards, so reverse them to keep the declared order top->bottom / left->right
        layoutOptions: { 'elk.port.side': SIDE[s], 'elk.port.index': String(s === 'W' || s === 'S' ? list.length - 1 - i : i) },
      }));
    }
    const top = b.type === 'box' || b.type === 'reg' ? 26 : 4;
    children.push({
      id: b.name, width: w, height: h, block: b, ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_ORDER', 'elk.spacing.portsSurrounding': `[top=${top},left=0,bottom=${b.type === 'reg' ? 14 : 6},right=0]` },
    });
  }
  const edges = model.nets.map((n, i) => ({ id: `e${i}`, sources: [n.from], targets: [n.to] }));
  const graph = {
    id: 'root', children, edges,
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.spacing.nodeNodeBetweenLayers': '56', 'elk.spacing.nodeNode': '28', 'elk.spacing.edgeEdge': '12',
      'elk.spacing.edgeNode': '14', 'elk.layered.mergeEdges': 'true', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    },
  };
  const out = await new ELK().layout(graph);
  const byId = Object.fromEntries(children.map((c) => [c.id, c]));
  for (const c of out.children) {                              // re-attach our payload (names, sides, blocks) to the positioned nodes
    Object.assign(c, { io: byId[c.id].io, block: byId[c.id].block });
    c.ports?.forEach((p, i) => Object.assign(p, { name: byId[c.id].ports[i].name, side: byId[c.id].ports[i].side }));
  }
  out.edges.forEach((e, i) => { e.net = model.nets[i]; });
  return out;
}
