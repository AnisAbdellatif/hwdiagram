// Draw an ELK-laid-out graph as a textbook-style SVG block diagram.
import { DEFAULT_THEME, measure, fonts, LINE, extraH } from './measure.mjs';
import { REGISTRY } from './registry.mjs';
import { renderFsmSvg } from './fsm.mjs';
import { debugOverlay } from './debug.mjs';

export { DEFAULT_THEME };
const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ENT[c]);
const num = (v) => {
  if (!Number.isFinite(v)) throw new Error(`hwdraw render: non-finite coordinate (${v}); the layout produced invalid geometry`);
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
        const a = pts[i], b = pts[i + 1], k = `${bus}|${muted ? 1 : 0}|${stKey}|${[pk(a), pk(b)].sort().join('|')}`;
        segs.push([a, b]);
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
    if (e.net.toSlice && end) slice(end.x - 10, end.y - 5, e.net.toSlice, 'end');
    if (bus || e.net.label) {
      const key = `${e.net.from}${e.net.fromSlice ?? ''}|${e.net.width}|${e.net.label ?? ''}`;
      (groups.get(key) ?? groups.set(key, { net: e.net, segs: [] }).get(key)).segs.push(...segs);
    }
  }

  // width/label markers, one per (source, width, label), drawn last so no wire crosses them
  const len = ([a, b]) => Math.hypot(b.x - a.x, b.y - a.y), longest = (l) => l.reduce((m, s) => (len(s) > len(m) ? s : m));
  let slashes = '', labels = '';
  for (const { net, segs } of groups.values()) {
    if (!segs.length) { info.dropped++; continue; }
    const long = segs.filter((s) => len(s) > 22), hz = long.filter(([a, b]) => Math.abs(a.y - b.y) < 0.5);
    const best = hz.length ? longest(hz) : long.length ? longest(long) : longest(segs);   // never drop a label
    const horiz = Math.abs(best[0].y - best[1].y) < 0.5, mx = (best[0].x + best[1].x) / 2, my = (best[0].y + best[1].y) / 2;
    const str = [net.width > 1 ? net.width : '', net.label ?? ''].filter(Boolean).join(' ');
    const lw = measure(str, f.bus), lh = extraH(str, f.bus), lx = horiz ? mx - lw / 2 : mx + 8, ly = horiz ? my - 9 : my + f.bus * 0.35;
    info.labels.push({ x0: lx, x1: lx + lw, y0: ly - lh / 2 - f.bus, y1: ly + lh / 2 + f.bus * 0.3 });
    if (net.width > 1) slashes += horiz ? line(mx - 3, my + 6, mx + 3, my - 6, 1.2) : line(mx - 6, my + 3, mx + 6, my - 3, 1.2);
    labels += horiz ? text(mx, my - 9, str, { sz: f.bus, halo: true }) : text(mx + 8, my + f.bus * 0.35, str, { a: 'start', sz: f.bus, halo: true });
  }
  body += slashes + labels + slices;

  let title = '';
  if (model.title) {
    const tsz = f.title + 4, tw = measure(model.title, tsz) * 1.1, cx = (x0 + x1) / 2, ty = y0 - 10;
    title = text(cx, ty, model.title, { sz: tsz, bold: true });
    ext(cx - tw / 2, ty - tsz);
  }
  const minX = x0 - 16, minY = y0 - 16, W = x1 - x0 + 32, H = y1 - y0 + 32;
  info.canvas = { width: W, height: H };
  const mkMarker = (id, fill, rev = false) => S`<marker id="${id}" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="${rev ? 'auto-start-reverse' : 'auto'}"><path d="M0,1 L8,4.5 L0,8" fill="${fill}"/></marker>`;
  const defs = mkMarker('arr', t.stroke) + mkMarker('arrm', t.muted) + [...extraMarkers].map(([id, m]) => mkMarker(id, m.fill, m.rev)).join('');
  return S`<svg xmlns="http://www.w3.org/2000/svg" width="${W * 1.6}" height="${H * 1.6}" viewBox="${minX} ${minY} ${W} ${H}" font-family="${t.font}">`
    + `<defs>${defs}</defs>`
    + S`<rect x="${minX}" y="${minY}" width="${W}" height="${H}" fill="${t.bg}"/>${title}${body}${debugOverlay(g, info, opts, S, esc)}</svg>`;
}
