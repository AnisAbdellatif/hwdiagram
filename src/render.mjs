// Draw an ELK-laid-out graph as a textbook-style SVG block diagram.
import { DEFAULT_THEME, measure, fonts, LINE, extraH, scaleOf } from './measure.mjs';
import { REGISTRY } from './registry.mjs';
import { renderFsmSvg } from './fsm.mjs';
import { debugOverlay } from './debug.mjs';

export { DEFAULT_THEME };
const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ENT[c]);
const num = (v) => {
  if (!Number.isFinite(v)) throw new Error(`rtldraw render: non-finite coordinate (${v}); the layout produced invalid geometry`);
  return String(Math.round(v * 10) / 10);
};
// tagged template: every number is checked finite and rounded to 0.1 (diff-stable output); strings pass through
const S = (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? (typeof v[i] === 'number' ? num(v[i]) : v[i]) : ''), '');

/** `info` (optional out-param) receives { labels: bbox[], dropped, canvas } for layout metrics */
export function renderSvg(g, model, info = {}, opts = {}) {
  if (model.mode === 'fsm') return renderFsmSvg(g, model, info, opts);
  info.labels = []; info.dropped = 0;
  const t = Object.fromEntries(Object.entries({ ...DEFAULT_THEME, ...model.theme }).map(([k, v]) => [k, typeof v === 'string' ? esc(v) : v]));
  const fs = Number(t.fontSize), f = fonts(fs);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const ext = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  // per-block stroke/dash/fill overrides (b) fall back to the theme
  const sw = (w = 1.6, b) => S`stroke="${b?.stroke != null ? esc(b.stroke) : t.stroke}" stroke-width="${Number(w)}" stroke-linejoin="round"`
    + (b?.dash != null ? ` stroke-dasharray="${esc(b.dash)}"` : '');
  const paint = (b, fill, w) => `fill="${b.fill != null ? esc(b.fill) : fill}" ${sw(w, b)}`;
  const text = (x, y, s, { a = 'middle', sz = f.port, bold = false, halo = false } = {}) => {
    const str = String(s), w = measure(str, sz) * (bold ? 1.1 : 1), l = a === 'middle' ? x - w / 2 : a === 'end' ? x - w : x;
    const attrs = S` font-size="${sz}" text-anchor="${a}" fill="${t.text}"${bold ? ' font-weight="bold"' : ''}`
      + (halo ? S` stroke="${t.bg}" stroke-width="4" stroke-linejoin="round" paint-order="stroke"` : '');
    if (!str.includes('\n')) {
      ext(l, y - sz); ext(l + w, y + sz * 0.3);
      return S`<text x="${x}" y="${y}"` + attrs + `>${esc(str)}</text>`;
    }
    const lines = str.split('\n'), lh = sz * LINE, ly0 = y - ((lines.length - 1) * lh) / 2;
    ext(l, ly0 - sz); ext(l + w, ly0 + (lines.length - 1) * lh + sz * 0.3);
    return S`<text x="${x}" y="${ly0}"` + attrs + '>' + lines.map((ln, i) => S`<tspan x="${x}" y="${ly0 + i * lh}">${esc(ln)}</tspan>`).join('') + '</text>';
  };
  const line = (ax, ay, bx, by, w = t.wire) => (Math.hypot(bx - ax, by - ay) < 0.5 ? '' : S`<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" ${sw(w)}/>`);
  const c = { S, sw, paint, text, line, t, f, fs };
  let body = '';

  for (const gn of g.groups ?? []) {
    ext(gn.x, gn.y); ext(gn.x + gn.width, gn.y + gn.height);
    const fill = gn.group.fill != null ? esc(gn.group.fill) : t.groupFill;
    const stroke = gn.group.stroke != null ? esc(gn.group.stroke) : t.groupStroke;
    const dash = gn.group.dash != null ? esc(gn.group.dash) : '6 4';
    body += S`<rect x="${gn.x}" y="${gn.y}" width="${gn.width}" height="${gn.height}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.4" stroke-dasharray="${dash}"/>`;
    body += text(gn.x + 10, gn.y + f.title + 5 + extraH(gn.group.label, f.title) / 2, gn.group.label, { a: 'start', sz: f.title, bold: true });
  }

  for (const n of g.children) {
    const { x, y, width: w, height: h } = n;
    ext(x, y); ext(x + w, y + h);
    if (n.io) {
      const inp = n.io.dir === 'in';
      body += text(inp ? x + w - 4 : x + 4, y + h / 2 + f.io * 0.35, n.id, { a: inp ? 'end' : 'start', sz: f.io });
      continue;
    }
    const b = n.block, ports = (n.ports ?? []).map((p) => ({ ...p, px: x + p.x, py: y + p.y }));
    body += REGISTRY[b.type].draw(c, { x, y, w, h, ports }, b);
  }

  // wires: fan-out branches share trunk segments, so each segment / junction dot is drawn once
  const colorIds = new Map([[t.stroke, 'arr'], [t.muted, 'arrm']]), extraMarkers = new Map();
  const marker = (color, rev = false) => {
    let base = colorIds.get(color);
    if (!base) { base = `arrc${colorIds.size - 1}`; colorIds.set(color, base); }
    const id = rev ? `${base}_s` : base;
    if (id !== 'arr' && id !== 'arrm' && !extraMarkers.has(id)) extraMarkers.set(id, { fill: color, rev });
    return id;
  };
  const pk = (p) => `${num(p.x)},${num(p.y)}`, drawn = new Set(), dots = new Set(), groups = new Map();
  const nodeBoxes = g.children.map((n) => ({ x0: n.x - 2, y0: n.y - 2, x1: n.x + n.width + 2, y1: n.y + n.height + 2 }));
  const allSegs = [], seenSeg = new Set(), arrowBoxes = [];
  const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  // uniform-grid index: query() returns overlapping-cell items once, in insertion order (keeps score summation order)
  const grid = (cell = 64) => {
    const cells = new Map(), items = [], rng = (b) => [Math.floor(b.x0 / cell), Math.floor(b.x1 / cell), Math.floor(b.y0 / cell), Math.floor(b.y1 / cell)];
    return {
      add(b) {
        const i = items.push(b) - 1, [a, c, d, e] = rng(b);
        for (let x = a; x <= c; x++) for (let y = d; y <= e; y++) { const k = x + ',' + y; (cells.get(k) ?? cells.set(k, []).get(k)).push(i); }
      },
      query(b) {
        const [a, c, d, e] = rng(b), ids = new Set();
        for (let x = a; x <= c; x++) for (let y = d; y <= e; y++) for (const i of cells.get(x + ',' + y) ?? []) ids.add(i);
        return [...ids].sort((p, q) => p - q).map((i) => items[i]);
      },
    };
  };
  let slices = '';
  const slice = (x, y, str, a) => { const w = measure(str, f.mux), l = a === 'end' ? x - w : x; info.labels.push({ x0: l, x1: l + w, y0: y - f.mux, y1: y + f.mux * 0.3 }); slices += text(x, y, str, { a, sz: f.mux, halo: true }); };
  for (const e of g.edges) {
    const bus = e.net.width > 1, segs = [], muted = !!e.net.role, st = e.net.style;
    const stKey = st ? `${st.color ?? ''}|${st.dashed ? 1 : 0}|${st.thick ? 1 : 0}|${st.bidir ? 1 : 0}` : '';
    let d = '', last = null, branch = null;   // branch: first segment not shared with an earlier edge (where a slice label goes)
    for (const s of e.sections ?? []) {
      const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      for (const p of pts) ext(p.x, p.y);
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1], segKey = [pk(a), pk(b)].sort().join('|');
        const k = `${bus}|${muted ? 1 : 0}|${stKey}|${segKey}`;
        segs.push([a, b]);
        if (!seenSeg.has(segKey)) {
          seenSeg.add(segKey);
          allSegs.push({ x0: Math.min(a.x, b.x) - 3, y0: Math.min(a.y, b.y) - 3, x1: Math.max(a.x, b.x) + 3, y1: Math.max(a.y, b.y) + 3, key: segKey });
        }
        if (!branch && !drawn.has(k)) branch = [a, b];
        if (drawn.has(k) && i + 2 < pts.length && !(st?.bidir && i === 0)) continue;   // keep the last segment so the arrowhead is drawn
        drawn.add(k);
        if (last !== pk(a)) d += S`M${a.x} ${a.y}`;
        d += S`L${b.x} ${b.y}`; last = pk(b);
      }
    }
    const col = st?.color ? esc(st.color) : muted ? t.muted : t.stroke;
    const wd = bus ? (st?.thick ? Number(t.bus) + 1.5 : t.bus) : (st?.thick ? t.bus : t.wire);
    const dash = st?.dashed || muted ? ' stroke-dasharray="4 3"' : '';
    const style = S`stroke="${col}" stroke-width="${Number(wd)}"${dash} stroke-linejoin="round"`;
    const mStart = st?.bidir ? ` marker-start="url(#${marker(col, true)})"` : '';
    if (d) body += `<path d="${d}" fill="none" ${style}${mStart} marker-end="url(#${marker(col)})"/>`;
    for (const j of e.junctionPoints ?? []) if (!dots.has(pk(j))) { dots.add(pk(j)); body += S`<circle cx="${j.x}" cy="${j.y}" r="3.2" fill="${col}"/>`; }
    if (e.net.fromSlice && branch) {
      const [a, b] = branch, hz = Math.abs(a.y - b.y) < 0.5;
      slice(hz ? a.x + 4 : a.x + 5, hz ? a.y - 5 : a.y + (b.y > a.y ? f.mux + 4 : -6), e.net.fromSlice, 'start');
    }
    const end = e.sections?.at(-1)?.endPoint;
    if (end) arrowBoxes.push({ x0: end.x - 10, y0: end.y - 7, x1: end.x + 10, y1: end.y + 7 });
    if (st?.bidir) {
      const start = e.sections?.[0]?.startPoint;
      if (start) arrowBoxes.push({ x0: start.x - 10, y0: start.y - 7, x1: start.x + 10, y1: start.y + 7 });
    }
    if (e.net.toSlice && end) slice(end.x - 10, end.y - 5, e.net.toSlice, 'end');
    if (bus || e.net.label) {
      const key = `${e.net.from}${e.net.fromSlice ?? ''}|${e.net.width}|${e.net.label ?? ''}`;
      (groups.get(key) ?? groups.set(key, { net: e.net, segs: [] }).get(key)).segs.push(...segs);
    }
  }

  // width/label markers, one per (source, width, label), drawn last so no wire crosses them
  const len = ([a, b]) => Math.hypot(b.x - a.x, b.y - a.y);
  const nodeGrid = grid(), arrowGrid = grid(), segGrid = grid(), labelGrid = grid();
  for (const b of nodeBoxes) nodeGrid.add(b);
  for (const b of arrowBoxes) arrowGrid.add(b);
  for (const b of allSegs) segGrid.add(b);
  for (const b of info.labels) labelGrid.add(b);
  let slashes = '', labels = '';
  for (const { net, segs } of groups.values()) {
    if (!segs.length) { info.dropped++; continue; }
    const uniq = new Map();
    for (const s of segs) {
      const k = [pk(s[0]), pk(s[1])].sort().join('|');
      if (!uniq.has(k)) uniq.set(k, s);
    }
    const str = [net.width > 1 ? net.width : '', net.label ?? ''].filter(Boolean).join(' ');
    const lw = measure(str, f.bus), lh = extraH(str, f.bus);
    let best = null;
    for (const [segKey, seg] of uniq) {
      const [a, b] = seg, L = len(seg), horiz = Math.abs(a.y - b.y) < 0.5;
      const fracs = L >= 32 ? [0.5, 0.35, 0.65, 0.25, 0.75] : L >= 20 ? [0.5, 0.35, 0.65] : [0.5];
      for (const frac of fracs) {
        const mx = a.x + (b.x - a.x) * frac, my = a.y + (b.y - a.y) * frac;
        const slashBox = net.width > 1
          ? (horiz ? { x0: mx - 4, x1: mx + 4, y0: my - 6, y1: my + 6 } : { x0: mx - 6, x1: mx + 6, y0: my - 4, y1: my + 4 })
          : null;
        const sides = horiz
          ? [
            { tx: mx, ty: my - 9, anchor: 'middle', sidePen: 0, box: { x0: mx - lw / 2, x1: mx + lw / 2, y0: my - 9 - lh / 2 - f.bus, y1: my - 9 + lh / 2 + f.bus * 0.3 } },
            { tx: mx, ty: my + f.bus + 7, anchor: 'middle', sidePen: 1, box: { x0: mx - lw / 2, x1: mx + lw / 2, y0: my + f.bus + 7 - lh / 2 - f.bus, y1: my + f.bus + 7 + lh / 2 + f.bus * 0.3 } },
          ]
          : [
            { tx: mx + 8, ty: my + f.bus * 0.35, anchor: 'start', sidePen: 0.5, box: { x0: mx + 8, x1: mx + 8 + lw, y0: my + f.bus * 0.35 - lh / 2 - f.bus, y1: my + f.bus * 0.35 + lh / 2 + f.bus * 0.3 } },
            { tx: mx - 8, ty: my + f.bus * 0.35, anchor: 'end', sidePen: 1.5, box: { x0: mx - 8 - lw, x1: mx - 8, y0: my + f.bus * 0.35 - lh / 2 - f.bus, y1: my + f.bus * 0.35 + lh / 2 + f.bus * 0.3 } },
          ];
        for (const cand of sides) {
          let score = (horiz ? 0 : 8) + (L < 22 ? 20 : 0) + Math.max(0, 10 - L / 25) + Math.abs(frac - 0.5) * 6 + cand.sidePen * 2;
          const un = slashBox ? { x0: Math.min(cand.box.x0, slashBox.x0), x1: Math.max(cand.box.x1, slashBox.x1), y0: Math.min(cand.box.y0, slashBox.y0), y1: Math.max(cand.box.y1, slashBox.y1) } : cand.box;
          for (const nb of nodeGrid.query(cand.box)) if (overlaps(cand.box, nb)) score += 1000;
          for (const lb of labelGrid.query(cand.box)) if (overlaps(cand.box, lb)) score += 500;
          for (const ab of arrowGrid.query(un)) if (overlaps(cand.box, ab) || (slashBox && overlaps(slashBox, ab))) score += 300;
          for (const sg of segGrid.query(un)) {
            if (overlaps(cand.box, sg)) score += 100;
            if (slashBox && sg.key !== segKey && overlaps(slashBox, sg)) score += 80;
          }
          if (!best || score < best.score) best = { score, mx, my, horiz, ...cand };
        }
      }
    }
    info.labels.push(best.box); labelGrid.add(best.box);
    if (net.width > 1) slashes += best.horiz ? line(best.mx - 3, best.my + 6, best.mx + 3, best.my - 6, 1.2) : line(best.mx - 6, best.my + 3, best.mx + 6, best.my - 3, 1.2);
    labels += text(best.tx, best.ty, str, { a: best.anchor, sz: f.bus, halo: true });
  }
  body += slashes + labels + slices;

  let title = '';
  if (model.title) {
    const tsz = f.title + 4, tw = measure(model.title, tsz) * 1.1, cx = (x0 + x1) / 2, ty = y0 - 10;
    title = text(cx, ty, model.title, { sz: tsz, bold: true });
    ext(cx - tw / 2, ty - tsz);
  }
  const minX = x0 - 16, minY = y0 - 16, W = x1 - x0 + 32, H = y1 - y0 + 32;
  const sc = scaleOf(opts);
  info.canvas = { width: W, height: H };
  const mkMarker = (id, fill, rev = false) => S`<marker id="${id}" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="${rev ? 'auto-start-reverse' : 'auto'}"><path d="M0,1 L8,4.5 L0,8" fill="${fill}"/></marker>`;
  const defs = mkMarker('arr', t.stroke) + mkMarker('arrm', t.muted) + [...extraMarkers].map(([id, m]) => mkMarker(id, m.fill, m.rev)).join('');
  return S`<svg xmlns="http://www.w3.org/2000/svg" width="${W * sc}" height="${H * sc}" viewBox="${minX} ${minY} ${W} ${H}" font-family="${t.font}" role="img" aria-labelledby="rtldraw-title">`
    + `<title id="rtldraw-title">${esc(model.title || "rtldraw diagram")}</title>`
    + `<defs>${defs}</defs>`
    + S`<rect x="${minX}" y="${minY}" width="${W}" height="${H}" fill="${t.bg}"/>${title}${body}${debugOverlay(g, info, opts, S, esc)}</svg>`;
}
