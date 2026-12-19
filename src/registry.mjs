// Single source of truth for block types: options, default ports + directions, size, drawing, docs.
// widths(b): fixed port widths; widthGroups(b): lists of ports that share one width (used by width inference).
// draw(c, n, b): c = render context { S, sw, paint, text, anchor, t, f, fs }, n = { x, y, w, h, ports[{side,name,px,py}] }.
import { measure, bands, extraH, fonts } from './measure.mjs';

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
    grow: [1.2, 1], center: true, edge: ({ w, h }, hz, u) => {
      const k = Math.min(h / 2, w / 4);
      return hz ? 1 - 2 * k * u / w : Math.min(1, (1 - u) * w / (2 * k));
    },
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

const isClock = (b, p) => (CLOCKED.has(b.type) && p.name === 'clk')
  || REGISTRY[b.type]?.clocks?.includes(p.name) || b.clocks?.includes(p.name);
const inverted = (b, p) => (b.type === 'dff' && p.name === 'qn') || b.invert?.includes(p.name);
const invertedGates = new Set(['nand', 'nor', 'xnor', 'not']);

function triangle(c, b, side, x, y) {
  const [dx, dy] = { W: [1, 0], E: [-1, 0], N: [0, 1], S: [0, -1] }[side];
  return c.S`<path d="M${x + 7 * dy} ${y - 7 * dx} L${x + 9 * dx} ${y + 9 * dy} L${x - 7 * dy} ${y + 7 * dx}" fill="none" ${c.sw(1.2, { stroke: b.stroke })}/>`;
}

// Keep the centre on the wire axis. At each transverse offset, the circle
// must clear the outline by its half-chord. The tightest constraint gives
// tangency, including at a corner. Search each side separately for notches.
function tangentCenter(edge, t, sign, r) {
  const clearance = d => sign * edge(t + d) + Math.sqrt(Math.max(0, r * r - d * d));
  let best = clearance(0);
  for (const dir of [-1, 1]) {
    let lo = 0, hi = r;
    for (let i = 0; i < 20; i++) {
      const a = (2 * lo + hi) / 3, b = (lo + 2 * hi) / 3;
      if (clearance(dir * a) < clearance(dir * b)) lo = a;
      else hi = b;
    }
    best = Math.max(best, clearance(dir * (lo + hi) / 2));
  }
  return sign * best;
}

// edge maps a wire's transverse coordinate to the outline along its axis.
function portMark(c, b, p, edge) {
  const horizontal = p.side === 'W' || p.side === 'E';
  const sign = p.side === 'W' || p.side === 'N' ? -1 : 1;
  const t = horizontal ? p.py : p.px;
  const point = v => horizontal ? [v, t] : [t, v];
  let at = edge ? edge(t) : horizontal ? p.px : p.py;
  let bubble = 0;
  let s = isClock(b, p) ? triangle(c, b, p.side, ...point(at)) : '';
  if (inverted(b, p) && !(invertedGates.has(b.type) && p.name === 'y' && p.side === 'E')) {
    const r = 3.2;
    const center = edge ? tangentCenter(edge, t, sign, r) : at + sign * r;
    const [cx, cy] = point(center);
    at = center + sign * r;
    bubble = r;
    s += c.S`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c.t.bubble}" ${c.sw(1.3, { stroke: b.stroke })}/>`;
  }
  const [x, y] = point(at);
  if (x !== p.px || y !== p.py) c.anchor(p, x, y, bubble ? { bubble } : undefined);
  return s;
}

const marked = (draw) => (c, n, b) => draw(c, n, b) + n.ports.map(p => portMark(c, b, p)).join('');

function boxSize(b, { fs, f }) {
  const { W, E, N, S } = b.ports, { top, bottom } = boxMargins(b, fs);
  const lw = maxW(W, f.port) + maxW(E, f.port) + 28;
  const narrow = b.type === 'reg' || b.type === 'dff';
  const gap = narrow ? 30 : 46;
  const nsw = Math.max((N.length + 1) * Math.max(gap, maxW(N, f.port) + 12), (S.length + 1) * Math.max(gap, maxW(S, f.port) + 12));
  const init = CLOCKED.has(b.type) && b.init != null ? measure(`init ${b.init}`, f.mux) + 24 : 0;
  const w = Math.max(measure(b.label, f.title) * 1.1 + 24, init, lw, nsw, narrow ? 60 : 90);
  const h = Math.max(Math.max(W.length, E.length) * 26 + top + bottom - 10, 64);
  const sh = SHAPES[b.shape];
  // ELK spreads fixed-size ports evenly over the height, so a header pad must be added once per port gap
  return sh?.grow ? [w * sh.grow[0], h * sh.grow[1]] : [w, h + (sh?.pad ?? 0) * (Math.max(W.length, E.length, 1) + 1)];
}

function boxDraw(c, n, b) {
  const { x, y, w, h } = n, { S, text, fs, f } = c, bd = boxMargins(b, fs);
  const sh = SHAPES[b.shape] ?? SHAPES.rounded, mx = x + w / 2, my = y + h / 2;
  const clocked = CLOCKED.has(b.type), fill = clocked ? c.t.reg : OP_BOX.has(b.type) ? c.t.op : c.t.box;
  let s = sh.draw(c, n, c.paint(b, fill), b);
  s += text(mx, sh.center ? my + f.title * 0.35 : y + bd.titleY + (sh.pad ?? 0), b.label, { bold: true, sz: f.title });
  if (clocked && b.init != null) s += text(mx, y + bd.titleY + bd.hL / 2 + f.mux + 3 + extraH(b.init, f.mux) / 2, `init ${b.init}`, { sz: f.mux });
  if (clocked && !n.ports.some(p => isClock(b, p))) {
    s += triangle(c, b, 'S', b.ports.S.length ? x + 14 : mx, y + h);
  }
  for (const p of n.ports) {
    let { px, py } = p;
    let edge;
    if (sh.edge) {
      const hz = p.side === 'W' || p.side === 'E', sg = p.side === 'W' || p.side === 'N' ? -1 : 1;
      const [mid, half, cross, span] = hz ? [mx, w / 2, my, h / 2] : [my, h / 2, mx, w / 2];
      edge = t => mid + sg * half * sh.edge(n, hz, Math.min(1, Math.abs(t - cross) / span));
      if (hz) px = edge(py);
      else py = edge(px);
    }
    s += portMark(c, b, p, edge);
    if (isClock(b, p)) continue;
    const inset = inverted(b, p) ? 8 : 5;
    if (p.side === 'W') s += text(px + inset, py + fs * 0.35, p.name, { a: 'start' });
    else if (p.side === 'E') s += text(px - inset, py + fs * 0.35, p.name, { a: 'end' });
    else if (p.side === 'S') s += text(px, py - 6, p.name);
    else s += text(px, py + fs + 3, p.name);
  }
  return s;
}

function circleDraw(c, { x, y, w, h, ports }, b) {
  const { S, text, f } = c, cx = x + w / 2, cy = y + h / 2, rx = w / 2, ry = h / 2;
  let s = Math.abs(w - h) <= 0.5
    ? S`<circle cx="${cx}" cy="${cy}" r="${rx}" ${c.paint(b, c.t.op)}/>`
    : S`<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" ${c.paint(b, c.t.op)}/>`;
  s += text(cx, cy + f.sym * 0.32, b.label, { sz: f.sym });
  for (const p of ports) {
    const sign = p.side === 'W' || p.side === 'N' ? -1 : 1;
    s += portMark(c, b, p, p.side === 'W' || p.side === 'E'
      ? t => cx + sign * rx * Math.sqrt(Math.max(0, 1 - ((t - cy) / ry) ** 2))
      : t => cy + sign * ry * Math.sqrt(Math.max(0, 1 - ((t - cx) / rx) ** 2)));
  }
  return s;
}
const circleOp = (sym, what) => ({
  options: {}, ports: () => ({ W: ['a', 'b'], E: ['y'] }), dirs: sideDirs, label: () => sym,
  size: (b, { f }) => { const d = Math.max(46, f.sym * 2.1); return [d, d]; }, draw: circleDraw,
  example: `blocks: {u: {type: ${what}}}`, doc: `circled '${sym}'${what === 'cmp' ? ', equal-width inputs, 1-bit y' : ''}`,
});

function andDraw(c, { x, y, w, h }, b) {
  const inv = b.type === 'nand', bw = inv ? w - 7 : w;
  const r = Math.min(h / 2, bw * 0.55), bx = x + bw - r;   // quarter arcs + straight right edge keep tall gates inside the box
  let s = c.S`<path d="M${x} ${y} H${bx} A${r} ${r} 0 0 1 ${x + bw} ${y + r} V${y + h - r} A${r} ${r} 0 0 1 ${bx} ${y + h} H${x} Z" ${c.paint(b, c.t.gate)}/>`;
  if (inv) s += c.S`<circle cx="${x + w - 3.5}" cy="${y + h / 2}" r="3.5" fill="${c.t.bubble}" ${c.sw(1.4, { stroke: b.stroke })}/>`;
  return s;
}

function orDraw(c, { x, y, w, h, ports }, b) {
  const { S } = c, xorg = b.type === 'xor' || b.type === 'xnor', inv = b.type === 'nor' || b.type === 'xnor';
  const bw = inv ? w - 7 : w, gx = xorg ? x + 6 : x, gw = bw - (gx - x);
  let s = S`<path d="M${gx} ${y} Q${gx + gw * 0.62} ${y} ${x + bw} ${y + h / 2} Q${gx + gw * 0.62} ${y + h} ${gx} ${y + h} Q${gx + gw * 0.22} ${y + h / 2} ${gx} ${y} Z" ${c.paint(b, c.t.gate)}/>`;
  if (xorg) s += S`<path d="M${x} ${y} Q${x + gw * 0.22} ${y + h / 2} ${x} ${y + h}" fill="none" ${c.sw(1.4, { stroke: b.stroke })}/>`;
  if (inv) s += S`<circle cx="${x + w - 3.5}" cy="${y + h / 2}" r="3.5" fill="${c.t.bubble}" ${c.sw(1.4, { stroke: b.stroke })}/>`;
  for (const p of ports) if (p.side === 'W') {
    // XOR inputs meet the outer arc, six units before the gate body.
    s += portMark(c, b, p, t => {
      const u = (t - y) / h;
      return x + 2 * u * (1 - u) * gw * 0.22;
    });
  } else s += portMark(c, b, p);
  return s;
}
function gateSize(b, { f }, triangular = false) {
  const w = triangular ? 40 : 52, h = triangular ? 34 : 22 * Math.max(b.ports.W.length, 2) + 12;
  if (!b.label) return [w, h];
  const labelW = measure(b.label, f.op), labelH = f.op + extraH(b.label, f.op);
  return [Math.max(w, (labelW + 16) * (triangular ? 2 : 1.65) + 12), Math.max(h, (labelH + 6) * (triangular ? 3 : 2))];
}
const gateDraw = (draw, triangular = false) => (c, n, b) => draw(c, n, b) + (b.label
  ? c.text(n.x + n.w * (triangular ? 0.3 : 0.49), n.y + n.h / 2 + c.f.op * 0.35, b.label, { sz: c.f.op }) : '');

const nGate = (draw, what) => ({
  options: { n: 'int' }, ports: (b) => ({ W: idx('in', b.n), E: ['y'] }), dirs: sideDirs,
  widthGroups: (b) => [[...idx('in', b.n), 'y']],
  label: () => '', size: gateSize, draw: gateDraw(draw === andDraw ? marked(draw) : draw),
  example: `blocks: {g: {type: ${what}, n: 3}}`, doc: `${what.toUpperCase()} gate, in0..in{n-1} (default n=2)`,
});

function boxMargins(b, fs) {
  const bd = bands(b, fs);
  if (CLOCKED.has(b.type) && b.init != null) bd.top += extraH(b.init, fonts(fs).mux);
  return bd;
}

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
    const { S, text, f } = c, bx = many === 'E' ? x + 6 : x + w - 12, rg = partRanges(b, pfx);
    let s = S`<rect x="${bx}" y="${y}" width="6" height="${h}" ${c.paint(b, c.t.stroke, 1)}/>`;
    for (const p of ports) {
      const e = p.side === 'E' ? bx + 6 : bx;
      s += portMark(c, b, p, () => e);
      if (p.side === many) s += text(many === 'E' ? bx + 9 : x + 2, p.py - 4, rg[p.name], { a: 'start', sz: f.mux });
    }
    return s;
  },
  example: `blocks: {s: {type: ${one}, parts: [8, 8]}}`,
  doc: one === 'split'
    ? 'bus splitter: a (width = sum of parts) -> one E output per part (o0.. or the parts names), MSB part first; parts: [8, 8] or {hi: 8, lo: 8}'
    : 'bus concatenation: one W input per part (in0.. or the parts names), MSB part first -> y (width = sum of parts)',
});

function muxSize(b, { f }) {
  const lanes = b.ports[b.type === 'mux' ? 'W' : 'E'].map((_, i) => b.labels?.[i] ?? i);
  const title = b.label ? measure(b.label, f.op) + 14 : 0;
  const pitch = Math.max(28, ...lanes.map(l => f.mux + extraH(l, f.mux) + 10));
  return [Math.max(34, maxW(lanes, f.mux) + title + 20),
    Math.max(pitch * Math.max(lanes.length, 2) + 18, f.op + extraH(b.label, f.op) + 42)];
}

function muxDraw(c, { x, y, w, h, ports }, b) {
  const mux = b.type === 'mux', side = mux ? 'W' : 'E', dir = mux ? 1 : -1;
  const wide = mux ? x : x + w, narrow = wide + dir * w, k = Math.min(14, h * 0.18);
  let s = c.S`<path d="M${wide} ${y} L${narrow} ${y + k} L${narrow} ${y + h - k} L${wide} ${y + h} Z" ${c.paint(b, c.t.op)}/>`;
  if (b.label) s += c.text(narrow - dir * 9, y + h / 2 + c.f.op * 0.35, b.label, { a: mux ? 'end' : 'start', sz: c.f.op });
  let i = 0;
  for (const p of ports) {
    if (p.side === side) {
      if (!isClock(b, p)) s += c.text(wide + dir * 8, p.py + c.f.mux * 0.35, b.labels?.[i] ?? i, { a: mux ? 'start' : 'end', sz: c.f.mux });
      i++;
    }
    const slope = t => k * dir * (t - wide) / w;
    if (p.side === 'S' || p.side === 'N') s += portMark(c, b, p, t => p.side === 'S' ? y + h - slope(t) : y + slope(t));
    else s += portMark(c, b, p);
  }
  return s;
}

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
    doc: 'register with optional en, S clk (true or input name), S rst (true|async|sync) and displayed init',
  },
  pipereg: {
    options: { lanes: 'int', clk: 'clock' }, clocks: ['clk'], label: () => '',
    ports: (b) => ({ W: idx('in', b.lanes, 1), E: idx('out', b.lanes, 1), S: b.clk === false ? [] : ['clk'] }), dirs: sideDirs,
    widths: () => ({ clk: 1 }),
    widthGroups: (b) => idx('in', b.lanes, 1).map((name, i) => [name, `out${i}`]),
    size: (b, { f }) => [Math.max(28, measure(b.label, f.op) + 18),
      Math.max(64, 24 * Math.max(b.ports.W.length, b.ports.E.length) + 28) + (b.label ? f.op + extraH(b.label, f.op) + 6 : 0)],
    margins: (b, fs) => ({ top: b.label ? fonts(fs).op + extraH(b.label, fonts(fs).op) + 8 : 6, bottom: 14 }),
    draw: marked((c, { x, y, w, h, ports }, b) => c.S`<rect x="${x}" y="${y}" width="${w}" height="${h}" ${c.paint(b, c.t.reg)}/>`
      + (b.label ? c.text(x + w / 2, y + c.f.op + 4 + extraH(b.label, c.f.op) / 2, b.label, { sz: c.f.op }) : '')
      + (!ports.some((p) => isClock(b, p)) ? triangle(c, b, 'S', x + w / 2, y + h) : '')),
    example: 'blocks: {stage: {type: pipereg, lanes: 2}}',
    doc: 'pipeline register, inN -> outN per lane (1..16, default 1), shared clk',
  },
  mux: {
    options: { n: 'int', labels: 'list' }, ports: (b) => ({ W: idx('in', b.n), S: ['sel'], E: ['y'] }), dirs: sideDirs,
    widthGroups: (b) => [[...idx('in', b.n), 'y']],
    label: () => '', size: muxSize, draw: muxDraw,
    example: 'blocks: {m: {type: mux, n: 4, labels: [a, b, c, d]}}', doc: 'multiplexer, labels for in0..in{n-1}',
  },
  op: {
    options: { binary: 'bool' }, ports: (b) => ({ W: ['a', ...(b.binary ? ['b'] : [])], E: ['y'] }), dirs: sideDirs,
    widthGroups: () => [['a', 'b', 'y']],
    size: (b, { f }) => [Math.max(measure(b.label, f.op) + 24, 56), Math.max(b.ports.W.length, b.ports.E.length) * 24 + 16 + extraH(b.label, f.op)],
    draw: marked((c, { x, y, w, h }, b) => c.S`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ${c.paint(b, c.t.op)}/>`
      + c.text(x + w / 2, y + h / 2 + c.f.op * 0.35, b.label, { sz: c.f.op })),
    example: 'blocks: {s: {type: op, label: ">> 6"}}', doc: 'rounded operator box with a text label: a (+ b when binary: true) -> y',
  },
  const: {
    options: {}, ports: () => ({ E: ['y'] }), dirs: sideDirs, label: () => '0',
    size: (b, { f }) => [Math.max(measure(b.label, f.op) + 10, 22), 18 + extraH(b.label, f.op)],
    draw: marked((c, { x, y, w, h }, b) => c.text(x + w / 2, y + h / 2 + c.f.op * 0.35, b.label ?? '0', { sz: c.f.op })),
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
    label: () => '', size: (b, ctx) => gateSize(b, ctx, true),
    draw: gateDraw(marked((c, { x, y, w, h }, b) => c.S`<path d="M${x} ${y} L${x + w - 7} ${y + h / 2} L${x} ${y + h} Z" ${c.paint(b, c.t.gate)}/><circle cx="${x + w - 3.5}" cy="${y + h / 2}" r="3.5" fill="${c.t.bubble}" ${c.sw(1.4, { stroke: b.stroke })}/>`), true),
    example: 'blocks: {i: {type: not}}', doc: 'inverter: a -> y',
  },
  buf: {
    options: { en: 'bool' }, ports: (b) => ({ W: ['a'], E: ['y'], S: b.en ? ['en'] : [] }), dirs: sideDirs,
    widths: () => ({ en: 1 }), widthGroups: () => [['a', 'y']], label: () => '', size: (b, ctx) => gateSize(b, ctx, true),
    draw: gateDraw((c, { x, y, w, h, ports }, b) => {
      let s = c.S`<path d="M${x} ${y} L${x + w} ${y + h / 2} L${x} ${y + h} Z" ${c.paint(b, c.t.gate)}/>`;
      for (const p of ports) {
        if (p.side === 'S') s += portMark(c, b, p, t => y + h - (h / 2) * ((t - x) / w));
        else if (p.side === 'N') s += portMark(c, b, p, t => y + (h / 2) * ((t - x) / w));
        else s += portMark(c, b, p);
      }
      return s;
    }, true),
    example: 'blocks: {b: {type: buf, en: true}}', doc: 'buffer / tri-state (en: true adds S en): a -> y',
  },
  demux: {
    options: { n: 'int', labels: 'list' }, ports: (b) => ({ W: ['a'], S: ['sel'], E: idx('y', b.n) }), dirs: sideDirs,
    widthGroups: (b) => [['a', ...idx('y', b.n)]],
    label: () => '', size: muxSize, draw: muxDraw,
    example: 'blocks: {d: {type: demux, n: 4}}', doc: 'demultiplexer, labels for y0..y{n-1}',
  },
  alu: {
    options: { flags: 'bool' }, ports: (b) => ({ W: ['a', 'b'], S: ['op'], E: ['y', ...(b.flags ? ['flags'] : [])] }), dirs: sideDirs,
    widthGroups: () => [['a', 'b', 'y']], label: () => 'ALU',
    size: (b, { f }) => [Math.max(64, measure(b.label, f.title) * 1.1 + 38),
      Math.max(84, Math.max(b.ports.W.length, b.ports.E.length) * 30 + 24, f.title + extraH(b.label, f.title) + 52)],
    draw(c, { x, y, w, h, ports }, b) {
      const { S, text, f } = c, k = Math.min(18, h * 0.22), my = y + h / 2, nw = Math.min(14, w * 0.22), nh = Math.min(12, h * 0.14);
      const slope = (px) => k * (px - x) / w;
      let s = S`<path d="M${x} ${y} L${x + w} ${y + k} L${x + w} ${y + h - k} L${x} ${y + h} L${x} ${my + nh} L${x + nw} ${my} L${x} ${my - nh} Z" ${c.paint(b, c.t.op)}/>`;
      s += text(x + (w + nw) / 2, my + f.title * 0.35, b.label, { bold: true, sz: f.title });
      for (const p of ports) {
        if (p.side === 'W' && Math.abs(p.py - my) < nh) s += portMark(c, b, p, t => x + nw * Math.max(0, 1 - Math.abs(t - my) / nh));
        else if (p.side === 'S') s += portMark(c, b, p, t => y + h - slope(t));
        else if (p.side === 'N') s += portMark(c, b, p, t => y + slope(t));
        else s += portMark(c, b, p);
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
  dcfifo: {
    options: {}, clocks: ['wclk', 'rclk'], label: (name) => name,
    ports: () => ({ W: ['wdata', 'wr', 'wclk'], E: ['rdata', 'empty', 'full'], S: ['rd', 'rclk'] }), dirs: sideDirs,
    widths: () => ({ wr: 1, rd: 1, wclk: 1, rclk: 1, full: 1, empty: 1 }), widthGroups: () => [['wdata', 'rdata']],
    size: boxSize, margins: boxMargins, draw: boxDraw,
    example: 'blocks: {q: {type: dcfifo}}',
    doc: 'dual-clock FIFO with wclk and rclk',
  },
  split: bar('E', 'split', 'o', 'a'),
  concat: bar('W', 'concat', 'in', 'y'),
};

export const TYPES = Object.keys(REGISTRY);
