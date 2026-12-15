// Single source of truth for block types: options, default ports + directions, size, drawing, docs.
// widths(b): fixed port widths; widthGroups(b): lists of ports that share one width (used by width inference).
// draw(c, n, b): c = render context { S, sw, paint, text, line, t, f, fs }, n = { x, y, w, h, ports[{side,name,px,py}] }.
import { measure, bands, extraH } from './measure.mjs';

import { CLOCKED, isObj, okWidth } from './grammar.mjs';

// Invalid options can still reach registry callbacks while collecting parse diagnostics.
const idx = (p, k, fallback = 2) => Array.from({ length: Number.isInteger(k) && k >= 1 && k <= 16 ? k : fallback }, (_, i) => `${p}${i}`);
const maxW = (list, sz) => Math.max(0, ...list.map((p) => measure(p, sz)));
// dirs(ports) -> { port: 'in'|'out' } for default ports, or null (unknown): E is output, the rest inputs
const sideDirs = (ports) => Object.fromEntries(Object.entries(ports).flatMap(([s, l]) => l.map((p) => [p, s === 'E' ? 'out' : 'in'])));

/** generic outlines for box-derived types; edge(n, horizontal, u) = boundary distance from centre as a fraction of the half-extent at offset u (0..1) */
export const SHAPES = {
  rect: { draw: (c, { x, y, w, h }, p) => c.S`<rect x="${x}" y="${y}" width="${w}" height="${h}" ${p}/>` },
  rounded: { draw: (c, { x, y, w, h }, p) => c.S`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ${p}/>` },
  ellipse: {
    grow: [1.3, 1.25], center: true, edge: (n, hz, u) => Math.sqrt(Math.max(0, 1 - u * u)),
    draw: (c, { x, y, w, h }, p) => c.S`<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" ${p}/>`,
  },
  diamond: {
    grow: [1.6, 1.5], center: true, edge: (n, hz, u) => Math.max(0, 1 - u),
    draw: (c, { x, y, w, h }, p) => c.S`<path d="M${x + w / 2} ${y} L${x + w} ${y + h / 2} L${x + w / 2} ${y + h} L${x} ${y + h / 2} Z" ${p}/>`,
  },
  hexagon: {
    grow: [1.2, 1], center: true, edge: ({ w, h }, hz, u) => (hz ? 1 - (Math.min(h / 2, w / 4) * u) / (w / 2) : 1),
    draw: (c, { x, y, w, h }, p) => {
      const k = Math.min(h / 2, w / 4);
      return c.S`<path d="M${x + k} ${y} H${x + w - k} L${x + w} ${y + h / 2} L${x + w - k} ${y + h} H${x + k} L${x} ${y + h / 2} Z" ${p}/>`;
    },
  },
  cylinder: {   // pad: title offset below the top cap (r = 10)
    pad: 16, edge: ({ h }, hz, u) => (hz ? 1 : (h / 2 - 10 + 10 * Math.sqrt(Math.max(0, 1 - u * u))) / (h / 2)),
    draw: (c, { x, y, w, h }, p, b) => c.S`<path d="M${x} ${y + 10} A${w / 2} 10 0 0 1 ${x + w} ${y + 10} V${y + h - 10} A${w / 2} 10 0 0 1 ${x} ${y + h - 10} Z" ${p}/>`
      + c.S`<path d="M${x} ${y + 10} A${w / 2} 10 0 0 0 ${x + w} ${y + 10}" fill="none" ${c.sw(1.6, b)}/>`,
  },
};

const OP_BOX = new Set(['adder', 'decoder']);

function boxSize(b, { fs, f }) {
  const { W, E, N, S } = b.ports, { top, bottom } = bands(b, fs);
  const lw = maxW(W, f.port) + maxW(E, f.port) + 28;
  const narrow = b.type === 'reg' || b.type === 'dff';
  const gap = narrow ? 30 : 46;
  const nsw = Math.max((N.length + 1) * Math.max(gap, maxW(N, f.port) + 12), (S.length + 1) * Math.max(gap, maxW(S, f.port) + 12));
  const w = Math.max(measure(b.label, f.title) * 1.1 + 24, lw, nsw, narrow ? 60 : 90);
  const h = Math.max(Math.max(W.length, E.length) * 26 + top + bottom - 10, 64);
  const sh = SHAPES[b.shape];
  // ELK spreads fixed-size ports evenly over the height, so a header pad must be added once per port gap
  return sh?.grow ? [w * sh.grow[0], h * sh.grow[1]] : [w, h + (sh?.pad ?? 0) * (Math.max(W.length, E.length, 1) + 1)];
}

function boxDraw(c, n, b) {
  const { x, y, w, h } = n, { S, text, line, fs, f } = c, bd = bands(b, fs);
  const sh = SHAPES[b.shape] ?? SHAPES.rounded, mx = x + w / 2, my = y + h / 2;
  const clocked = CLOCKED.has(b.type), fill = clocked ? c.t.reg : OP_BOX.has(b.type) ? c.t.op : c.t.box;
  let s = sh.draw(c, n, c.paint(b, fill), b);
  s += text(mx, sh.center ? my + f.title * 0.35 : y + bd.titleY + (sh.pad ?? 0), b.label, { bold: true, sz: f.title });
  const clk = clocked && n.ports.find((p) => p.side === 'S' && p.name === 'clk');
  if (clocked && b.init != null) s += text(mx, y + bd.titleY + bd.hL / 2 + f.mux + 3, `init ${b.init}`, { sz: f.mux });
  // clock triangle: on the clk port, else bottom centre, or bottom-left when S ports would land on it
  const cx = clk ? clk.px : b.ports.S.length ? x + 14 : x + w / 2;
  if (clocked) s += S`<path d="M${cx - 7} ${y + h} L${cx} ${y + h - 9} L${cx + 7} ${y + h}" fill="none" ${c.sw(1.2)}/>`;
  for (const p of n.ports) {
    if (p === clk) continue;   // the triangle is its label
    let { px, py } = p;
    if (sh.edge) {   // non-rectangular outline: stub from the bounding-box port to the outline, label at the outline
      const hz = p.side === 'W' || p.side === 'E', sg = p.side === 'W' || p.side === 'N' ? -1 : 1;
      const k = sh.edge(n, hz, Math.min(1, hz ? Math.abs(py - my) / (h / 2) : Math.abs(px - mx) / (w / 2)));
      const [qx, qy] = hz ? [mx + (sg * k * w) / 2, py] : [px, my + (sg * k * h) / 2];
      s += line(px, py, qx, qy);
      [px, py] = [qx, qy];
    }
    const qnBubble = b.type === 'dff' && p.side === 'E' && p.name === 'qn';
    if (qnBubble) s += S`<circle cx="${px}" cy="${py}" r="3.2" fill="${c.t.bubble}" ${c.sw(1.3)}/>`;
    if (p.side === 'W') s += text(px + 5, py + fs * 0.35, p.name, { a: 'start' });
    else if (p.side === 'E') s += text(px - (qnBubble ? 8 : 5), py + fs * 0.35, p.name, { a: 'end' });
    else if (p.side === 'S') s += text(px, py - 6, p.name);
    else s += text(px, py + fs + 3, p.name);
  }
  return s;
}

function circleDraw(c, { x, y, w, h, ports }, b) {
  const { S, text, line, f } = c, cx = x + w / 2, cy = y + h / 2, r = w / 2, off = (d) => Math.sqrt(Math.max(0, r * r - d * d));
  let s = S`<circle cx="${cx}" cy="${cy}" r="${r}" ${c.paint(b, c.t.op)}/>`;
  s += text(cx, cy + f.sym * 0.32, b.label, { sz: f.sym });
  for (const p of ports) {
    if (p.side === 'W') s += line(p.px, p.py, cx - off(p.py - cy), p.py);
    else if (p.side === 'E') s += line(p.px, p.py, cx + off(p.py - cy), p.py);
    else if (p.side === 'N') s += line(p.px, p.py, p.px, cy - off(p.px - cx));
    else s += line(p.px, p.py, p.px, cy + off(p.px - cx));
  }
  return s;
}
const circleOp = (sym, what) => ({
  options: {}, ports: () => ({ W: ['a', 'b'], E: ['y'] }), dirs: sideDirs, label: () => sym,
  size: (b, { f }) => { const d = Math.max(46, f.sym * 2.1); return [d, d]; }, draw: circleDraw,
  example: `blocks: {u: {type: ${what}}}`, doc: `circled '${sym}' operator, inputs a, b -> output y`,
});

function andDraw(c, { x, y, w, h }, b) {
  const inv = b.type === 'nand', bw = inv ? w - 7 : w;
  const r = Math.min(h / 2, bw * 0.55), bx = x + bw - r;   // quarter arcs + straight right edge keep tall gates inside the box
  let s = c.S`<path d="M${x} ${y} H${bx} A${r} ${r} 0 0 1 ${x + bw} ${y + r} V${y + h - r} A${r} ${r} 0 0 1 ${bx} ${y + h} H${x} Z" ${c.paint(b, c.t.gate)}/>`;
  if (inv) s += c.S`<circle cx="${x + w - 4}" cy="${y + h / 2}" r="3.5" fill="${c.t.bubble}" ${c.sw(1.4)}/>`;
  return s;
}

function orDraw(c, { x, y, w, h, ports }, b) {
  const { S, line } = c, xorg = b.type === 'xor' || b.type === 'xnor', inv = b.type === 'nor' || b.type === 'xnor';
  const bw = inv ? w - 7 : w, gx = xorg ? x + 6 : x, gw = bw - (gx - x);
  let s = S`<path d="M${gx} ${y} Q${gx + gw * 0.62} ${y} ${x + bw} ${y + h / 2} Q${gx + gw * 0.62} ${y + h} ${gx} ${y + h} Q${gx + gw * 0.22} ${y + h / 2} ${gx} ${y} Z" ${c.paint(b, c.t.gate)}/>`;
  if (xorg) s += S`<path d="M${x} ${y} Q${x + gw * 0.22} ${y + h / 2} ${x} ${y + h}" fill="none" ${c.sw(1.4)}/>`;
  if (inv) s += S`<circle cx="${x + w - 4}" cy="${y + h / 2}" r="3.5" fill="${c.t.bubble}" ${c.sw(1.4)}/>`;
  for (const p of ports) if (p.side === 'W') {
    const u = (y + h - p.py) / h;   // back curve is a quadratic with linear y, so solve x directly
    s += line(p.px, p.py, gx + 2 * u * (1 - u) * gw * 0.22, p.py);
  }
  return s;
}
const nGate = (draw, what) => ({
  options: { n: 'int' }, ports: (b) => ({ W: idx('in', b.n), E: ['y'] }), dirs: sideDirs,
  widthGroups: (b) => [[...idx('in', b.n), 'y']],
  size: (b) => [52, 22 * Math.max(b.ports.W.length, 2) + 12], draw,
  example: `blocks: {g: {type: ${what}, n: 3}}`, doc: `${what.toUpperCase()} gate, inputs in0..in{n-1} (n default 2) -> output y`,
});

const boxMargins = (b, fs) => bands(b, fs);

// split/concat: parts [8, 8] (names p0, p1) or {hi: 8, lo: 8}; first part = most significant bits
function partList({ parts }, p) {
  const list = Array.isArray(parts) ? parts.map((w, i) => [`${p}${i}`, w]) : isObj(parts) ? Object.entries(parts) : [];
  return list.length && list.length <= 64 && list.every(([, w]) => okWidth(w)) ? list : [[`${p}0`, 1], [`${p}1`, 1]];
}
const partRanges = (b, p) => {
  let hi = partList(b, p).reduce((a, [, w]) => a + w, 0);
  return Object.fromEntries(partList(b, p).map(([n, w]) => { const r = w > 1 ? `[${hi - 1}:${hi - w}]` : `[${hi - 1}]`; hi -= w; return [n, r]; }));
};
const sumParts = (b, p) => partList(b, p).reduce((a, [, w]) => a + w, 0);
// thin bar; the parts side carries bit-range labels above short stubs, so the node bbox holds the labels
const bar = (many, one, pfx, bus) => ({
  options: { parts: 'parts' }, label: () => '',
  ports: (b) => ({ [many]: partList(b, pfx).map(([n]) => n), [many === 'E' ? 'W' : 'E']: [bus] }), dirs: sideDirs,
  widths: (b) => ({ ...Object.fromEntries(partList(b, pfx)), [bus]: sumParts(b, pfx) }),
  size: (b, { f }) => [Math.max(...Object.values(partRanges(b, pfx)).map((r) => measure(r, f.mux))) + 22, 22 * Math.max(partList(b, pfx).length, 2) + 8],
  draw(c, { x, y, w, h, ports }, b) {
    const { S, text, line, f } = c, bx = many === 'E' ? x + 6 : x + w - 12, rg = partRanges(b, pfx);
    const wd = { ...Object.fromEntries(partList(b, pfx)), [bus]: sumParts(b, pfx) };
    let s = S`<rect x="${bx}" y="${y}" width="6" height="${h}" ${c.paint(b, c.t.stroke, 1)}/>`;
    for (const p of ports) {
      const e = p.side === 'E' ? bx + 6 : bx;
      s += line(p.px, p.py, e, p.py, wd[p.name] > 1 ? c.t.bus : c.t.wire);
      if (p.side === many) s += text(many === 'E' ? bx + 9 : x + 2, p.py - 4, rg[p.name], { a: 'start', sz: f.mux });
    }
    return s;
  },
  example: `blocks: {s: {type: ${one}, parts: [8, 8]}}`,
  doc: one === 'split'
    ? 'bus splitter: a (width = sum of parts) -> one E output per part (o0.. or the parts names), MSB part first; parts: [8, 8] or {hi: 8, lo: 8}'
    : 'bus concatenation: one W input per part (in0.. or the parts names), MSB part first -> y (width = sum of parts)',
});

export const REGISTRY = {
  box: {
    options: { shape: 'shape' }, ports: () => ({}), dirs: () => null, label: (name) => name,
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {f: {type: box, label: FIFO, shape: cylinder, ports: {W: [din], E: [dout]}}}',
    doc: `generic labelled block with user ports (ports: {W,E,N,S: [names]}); shape: ${Object.keys(SHAPES).join('|')} (default rounded)`,
  },
  reg: {
    options: { en: 'bool', clk: 'clock', rst: 'reset', init: 'value' },
    ports: (b) => ({ W: ['d', ...(b.en ? ['en'] : [])], E: ['q'], S: [...(b.clk ? ['clk'] : []), ...(b.rst ? ['rst'] : [])] }), dirs: sideDirs,
    widths: () => ({ en: 1, clk: 1, rst: 1 }), widthGroups: () => [['d', 'q']],
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {r: {type: reg, label: count, en: true, rst: async, init: 0}}',
    doc: 'clocked register: d (+ en when en: true) -> q, clock triangle; clk: true adds S port clk (clk: name wires it from that input); rst: true|async|sync adds S port rst; init: value is shown',
  },
  mux: {
    options: { n: 'int', labels: 'list' }, ports: (b) => ({ W: idx('in', b.n), S: ['sel'], E: ['y'] }), dirs: sideDirs,
    widthGroups: (b) => [[...idx('in', b.n), 'y']],
    size: (b) => [34, 28 * Math.max(b.ports.W.length, 2) + 18],
    draw(c, { x, y, w, h, ports }, b) {
      const { S, text, line, f } = c, k = Math.min(14, h * 0.18), slope = (px) => k * (px - x) / w;
      let s = S`<path d="M${x} ${y} L${x + w} ${y + k} L${x + w} ${y + h - k} L${x} ${y + h} Z" ${c.paint(b, c.t.op)}/>`;
      ports.filter((p) => p.side === 'W').forEach((p, i) => { s += text(x + 8, p.py + 3, b.labels?.[i] ?? i, { sz: f.mux }); });
      for (const p of ports) {
        if (p.side === 'S') s += line(p.px, p.py, p.px, y + h - slope(p.px));
        if (p.side === 'N') s += line(p.px, p.py, p.px, y + slope(p.px));
      }
      return s;
    },
    example: 'blocks: {m: {type: mux, n: 4, labels: [a, b, c, d]}}', doc: 'multiplexer trapezoid: in0..in{n-1} + sel -> y; labels names the inputs',
  },
  op: {
    options: { binary: 'bool' }, ports: (b) => ({ W: ['a', ...(b.binary ? ['b'] : [])], E: ['y'] }), dirs: sideDirs,
    widthGroups: () => [['a', 'b', 'y']],
    size: (b, { f }) => [Math.max(measure(b.label, f.op) + 24, 56), Math.max(b.ports.W.length, b.ports.E.length) * 24 + 16 + extraH(b.label, f.op)],
    draw: (c, { x, y, w, h }, b) => c.S`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ${c.paint(b, c.t.op)}/>`
      + c.text(x + w / 2, y + h / 2 + c.f.op * 0.35, b.label, { sz: c.f.op }),
    example: 'blocks: {s: {type: op, label: ">> 6"}}', doc: 'rounded operator box with a text label: a (+ b when binary: true) -> y',
  },
  const: {
    options: {}, ports: () => ({ E: ['y'] }), dirs: sideDirs, label: () => '0',
    size: (b, { f }) => [Math.max(measure(b.label, f.op) + 10, 22), 18 + extraH(b.label, f.op)],
    draw: (c, { x, y, w, h }, b) => c.text(x + w / 2, y + h / 2 + c.f.op * 0.35, b.label ?? '0', { sz: c.f.op }),
    example: 'blocks: {k: {type: const, label: "0"}}', doc: 'constant value text (label, default 0) -> y',
  },
  add: circleOp('+', 'add'),
  sub: circleOp('−', 'sub'),
  mul: circleOp('×', 'mul'),
  cmp: { ...circleOp('=', 'cmp'), widths: () => ({ y: 1 }), widthGroups: () => [['a', 'b']] },
  and: nGate(andDraw, 'and'),
  or: nGate(orDraw, 'or'),
  xor: nGate(orDraw, 'xor'),
  nand: nGate(andDraw, 'nand'),
  nor: nGate(orDraw, 'nor'),
  xnor: nGate(orDraw, 'xnor'),
  not: {
    options: {}, ports: () => ({ W: ['a'], E: ['y'] }), dirs: sideDirs, widthGroups: () => [['a', 'y']],
    size: () => [40, 34],
    draw: (c, { x, y, w, h }, b) => c.S`<path d="M${x} ${y} L${x + w - 7} ${y + h / 2} L${x} ${y + h} Z" ${c.paint(b, c.t.gate)}/><circle cx="${x + w - 4}" cy="${y + h / 2}" r="3.5" fill="${c.t.bubble}" ${c.sw(1.4)}/>`,
    example: 'blocks: {i: {type: not}}', doc: 'inverter: a -> y',
  },
  buf: {
    options: { en: 'bool' }, ports: (b) => ({ W: ['a'], E: ['y'], S: b.en ? ['en'] : [] }), dirs: sideDirs,
    widths: () => ({ en: 1 }), widthGroups: () => [['a', 'y']], size: () => [40, 34],
    draw(c, { x, y, w, h, ports }, b) {
      let s = c.S`<path d="M${x} ${y} L${x + w} ${y + h / 2} L${x} ${y + h} Z" ${c.paint(b, c.t.gate)}/>`;
      for (const p of ports) {
        if (p.side === 'S') s += c.line(p.px, p.py, p.px, y + h - (h / 2) * ((p.px - x) / w));
        if (p.side === 'N') s += c.line(p.px, p.py, p.px, y + (h / 2) * ((p.px - x) / w));
      }
      return s;
    },
    example: 'blocks: {b: {type: buf, en: true}}', doc: 'buffer / tri-state (en: true adds S en): a -> y',
  },
  demux: {
    options: { n: 'int', labels: 'list' }, ports: (b) => ({ W: ['a'], S: ['sel'], E: idx('y', b.n) }), dirs: sideDirs,
    widthGroups: (b) => [['a', ...idx('y', b.n)]],
    size: (b) => [34, 28 * Math.max(b.ports.E.length, 2) + 18],
    draw(c, { x, y, w, h, ports }, b) {
      const { S, text, line, f } = c, k = Math.min(14, h * 0.18), slope = (px) => k * (x + w - px) / w;
      let s = S`<path d="M${x} ${y + k} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h - k} Z" ${c.paint(b, c.t.op)}/>`;
      ports.filter((p) => p.side === 'E').forEach((p, i) => { s += text(x + w - 8, p.py + 3, b.labels?.[i] ?? i, { sz: f.mux }); });
      for (const p of ports) {
        if (p.side === 'S') s += line(p.px, p.py, p.px, y + h - slope(p.px));
        if (p.side === 'N') s += line(p.px, p.py, p.px, y + slope(p.px));
      }
      return s;
    },
    example: 'blocks: {d: {type: demux, n: 4}}', doc: 'demux trapezoid: a + sel -> y0..y{n-1}; labels names outputs',
  },
  alu: {
    options: { flags: 'bool' }, ports: (b) => ({ W: ['a', 'b'], S: ['op'], E: ['y', ...(b.flags ? ['flags'] : [])] }), dirs: sideDirs,
    widthGroups: () => [['a', 'b', 'y']], label: () => 'ALU',
    size: (b) => [64, Math.max(84, Math.max(b.ports.W.length, b.ports.E.length) * 30 + 24)],
    draw(c, { x, y, w, h, ports }, b) {
      const { S, text, line, f } = c, k = Math.min(18, h * 0.22), my = y + h / 2, nw = Math.min(14, w * 0.22), nh = Math.min(12, h * 0.14);
      const slope = (px) => k * (px - x) / w;
      let s = S`<path d="M${x} ${y} L${x + w} ${y + k} L${x + w} ${y + h - k} L${x} ${y + h} L${x} ${my + nh} L${x + nw} ${my} L${x} ${my - nh} Z" ${c.paint(b, c.t.op)}/>`;
      s += text(x + w * 0.56, my + f.title * 0.35, b.label, { bold: true, sz: f.title });
      for (const p of ports) {
        if (p.side === 'W' && Math.abs(p.py - my) < nh) s += line(p.px, p.py, x + nw * (1 - Math.abs(p.py - my) / nh), p.py);
        if (p.side === 'S') s += line(p.px, p.py, p.px, y + h - slope(p.px));
        if (p.side === 'N') s += line(p.px, p.py, p.px, y + slope(p.px));
      }
      return s;
    },
    example: 'blocks: {u: {type: alu, flags: true}}', doc: 'V-notched ALU: a, b + op -> y (+ flags)',
  },
  adder: {
    options: { cin: 'bool', cout: 'bool' },
    ports: (b) => ({ W: ['a', 'b', ...(b.cin !== false ? ['cin'] : [])], E: ['sum', ...(b.cout !== false ? ['cout'] : [])] }), dirs: sideDirs,
    widths: () => ({ cin: 1, cout: 1 }), widthGroups: () => [['a', 'b', 'sum']], label: (name) => name,
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {fa: {type: adder}}', doc: 'adder: a, b (+ cin) -> sum (+ cout)',
  },
  decoder: {
    options: { n: 'int', en: 'bool' },
    ports: (b) => ({ W: ['a', ...(b.en ? ['en'] : [])], E: idx('y', b.n, 4) }), dirs: sideDirs,
    widths: (b) => ({ en: 1, ...Object.fromEntries(idx('y', b.n, 4).map((p) => [p, 1])) }), label: (name) => name,
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {dec: {type: decoder, n: 4, en: true}}', doc: 'decoder: a (+ en) -> 1-bit y0..y{n-1} (n default 4)',
  },
  dff: {
    options: { en: 'bool', clk: 'clock', rst: 'reset', set: 'bool', qn: 'bool', init: 'value' },
    ports: (b) => ({ W: ['d', ...(b.en ? ['en'] : [])], E: ['q', ...(b.qn ? ['qn'] : [])], S: [...(b.clk ? ['clk'] : []), ...(b.rst ? ['rst'] : []), ...(b.set ? ['set'] : [])] }), dirs: sideDirs,
    widths: () => ({ en: 1, clk: 1, rst: 1, set: 1 }), widthGroups: () => [['d', 'q', 'qn']], label: (name) => name,
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {ff: {type: dff, qn: true, rst: async}}', doc: 'D flip-flop: d (+ en) -> q (+ qn bubble); S clk/rst/set, init',
  },
  counter: {
    options: { en: 'bool', load: 'bool', dir: 'bool', ovf: 'bool', clk: 'clock', rst: 'reset', init: 'value' },
    ports: (b) => ({ W: [...(b.en ? ['en'] : []), ...(b.load ? ['load', 'd'] : []), ...(b.dir ? ['up'] : [])], E: ['q', ...(b.ovf ? ['ovf'] : [])], S: [...(b.clk ? ['clk'] : []), ...(b.rst ? ['rst'] : [])] }), dirs: sideDirs,
    widths: () => ({ en: 1, load: 1, up: 1, ovf: 1, clk: 1, rst: 1 }), widthGroups: () => [['d', 'q']], label: (name) => name,
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {cnt: {type: counter, en: true, ovf: true, init: 0}}', doc: 'counter: optional en/load+d/up -> q (+ ovf); S clk/rst, init',
  },
  ram: {
    options: { clk: 'clock' }, ports: (b) => ({ W: ['addr', 'din', 'we'], E: ['dout'], S: b.clk ? ['clk'] : [] }), dirs: sideDirs,
    widths: () => ({ we: 1, clk: 1 }), widthGroups: () => [['din', 'dout']], label: (name) => name,
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {mem: {type: ram}}', doc: 'RAM: addr, din, we -> dout; optional S clk',
  },
  rom: {
    options: { clk: 'clock' }, ports: (b) => ({ W: ['addr'], E: ['dout'], S: b.clk ? ['clk'] : [] }), dirs: sideDirs,
    widths: () => ({ clk: 1 }), label: (name) => name,
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {lut: {type: rom}}', doc: 'ROM: addr -> dout; optional S clk',
  },
  fifo: {
    options: { clk: 'clock', rst: 'reset' },
    ports: (b) => ({ W: ['din', 'wr', 'rd'], E: ['dout', 'full', 'empty'], S: [...(b.clk ? ['clk'] : []), ...(b.rst ? ['rst'] : [])] }), dirs: sideDirs,
    widths: () => ({ wr: 1, rd: 1, full: 1, empty: 1, clk: 1, rst: 1 }), widthGroups: () => [['din', 'dout']], label: (name) => name,
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {q: {type: fifo, rst: sync}}', doc: 'FIFO: din, wr, rd -> dout, full, empty; optional S clk/rst',
  },
  split: bar('E', 'split', 'o', 'a'),
  concat: bar('W', 'concat', 'in', 'y'),
};

export const TYPES = Object.keys(REGISTRY);
