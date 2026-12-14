// Draw an ELK-laid-out FSM graph as a textbook-style state diagram SVG.
import { DEFAULT_THEME, measure, fonts, LINE, extraH, scaleOf } from './measure.mjs';
import { debugOverlay } from './debug.mjs';

const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ENT[c]);
const num = (v) => {
  if (!Number.isFinite(v)) throw new Error(`rtldraw render: non-finite coordinate (${v}); the layout produced invalid geometry`);
  return String(Math.round(v * 10) / 10);
};
const S = (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? (typeof v[i] === 'number' ? num(v[i]) : v[i]) : ''), '');

export function renderFsmSvg(g, model, info = {}, opts = {}) {
  info.labels = []; info.dropped = 0;
  const t = Object.fromEntries(Object.entries({ ...DEFAULT_THEME, ...model.theme }).map(([k, v]) => [k, typeof v === 'string' ? esc(v) : v]));
  const fs = Number(t.fontSize), f = fonts(fs);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const ext = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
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
  let body = '';

  // 1. Groups
  for (const gn of g.groups ?? []) {
    ext(gn.x, gn.y); ext(gn.x + gn.width, gn.y + gn.height);
    const fill = gn.group.fill != null ? esc(gn.group.fill) : t.groupFill;
    const stroke = gn.group.stroke != null ? esc(gn.group.stroke) : t.groupStroke;
    const dash = gn.group.dash != null ? esc(gn.group.dash) : '6 4';
    body += S`<rect x="${gn.x}" y="${gn.y}" width="${gn.width}" height="${gn.height}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.4" stroke-dasharray="${dash}"/>`;
    body += text(gn.x + 10, gn.y + f.title + 5 + extraH(gn.group.label, f.title) / 2, gn.group.label, { a: 'start', sz: f.title, bold: true });
  }

  // 2. States
  const dir = model.layout?.direction ?? 'right';
  for (const n of g.children ?? []) {
    const { x, y, width: w, height: h, state: s } = n;
    const cx = x + w / 2, cy = y + h / 2;
    ext(x, y); ext(x + w, y + h);

    if (s.shape === 'circle') {
      const r = Math.min(w, h) / 2;
      body += S`<circle cx="${cx}" cy="${cy}" r="${r}" ${paint(s, t.box, 1.6)}/>`;
      if (s.accepting) body += S`<circle cx="${cx}" cy="${cy}" r="${r - 4}" fill="none" ${sw(1.3, s)}/>`;
    } else if (s.shape === 'rounded') {
      body += S`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" ${paint(s, t.box, 1.6)}/>`;
      if (s.accepting) body += S`<rect x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${h - 8}" rx="7" fill="none" ${sw(1.3, s)}/>`;
    } else if (s.shape === 'rect') {
      body += S`<rect x="${x}" y="${y}" width="${w}" height="${h}" ${paint(s, t.box, 1.6)}/>`;
      if (s.accepting) body += S`<rect x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${h - 8}" fill="none" ${sw(1.3, s)}/>`;
    } else {
      body += S`<ellipse cx="${cx}" cy="${cy}" rx="${w / 2}" ry="${h / 2}" ${paint(s, t.box, 1.6)}/>`;
      if (s.accepting) body += S`<ellipse cx="${cx}" cy="${cy}" rx="${w / 2 - 4}" ry="${h / 2 - 4}" fill="none" ${sw(1.3, s)}/>`;
    }

    if (s.initial) {
      const [sx, sy, ex, ey] = dir === 'down' ? [cx, y - 24, cx, y]
        : dir === 'left' ? [x + w + 24, cy, x + w, cy]
          : dir === 'up' ? [cx, y + h + 24, cx, y + h]
            : [x - 24, cy, x, cy];
      ext(sx - 3, sy - 3); ext(sx + 3, sy + 3);
      body += S`<circle cx="${sx}" cy="${sy}" r="3" fill="${t.stroke}"/>`;
      body += S`<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${t.stroke}" stroke-width="${Number(t.wire)}" marker-end="url(#arr)"/>`;
    }

    if (s.outputs) {
      const lh1 = f.title + extraH(s.label, f.title), lh2 = f.port + extraH(s.outputs, f.port);
      const total = lh1 + lh2 + 12, topY = cy - total / 2, divY = topY + lh1 + 6;
      const inset = s.accepting ? 4 : 0;
      let lx0 = x + inset, lx1 = x + w - inset;
      if (s.shape === 'ellipse') {
        const rx = w / 2 - inset, ry = h / 2 - inset, dy = divY - cy;
        const hw = Math.abs(dy) < ry ? rx * Math.sqrt(1 - (dy / ry) ** 2) : 0;
        lx0 = cx - hw; lx1 = cx + hw;
      } else if (s.shape === 'circle') {
        const r = Math.min(w, h) / 2 - inset, dy = divY - cy;
        const hw = Math.abs(dy) < r ? Math.sqrt(r * r - dy * dy) : 0;
        lx0 = cx - hw; lx1 = cx + hw;
      }
      body += S`<line x1="${lx0}" y1="${divY}" x2="${lx1}" y2="${divY}" ${sw(1.1, s)}/>`;
      body += text(cx, (topY + divY) / 2 + f.title * 0.35, s.label, { sz: f.title, bold: true });
      body += text(cx, (divY + topY + total) / 2 + f.port * 0.35, s.outputs, { sz: f.port });
    } else {
      body += text(cx, cy + f.title * 0.35, s.label, { sz: f.title, bold: true });
    }
  }

  // 3. Inter-state transitions & 4. Self-loops
  const colorIds = new Map([[t.stroke, 'arr'], [t.muted, 'arrm']]), extraMarkers = new Map();
  const marker = (color, rev = false) => {
    let base = colorIds.get(color);
    if (!base) { base = `arrc${colorIds.size - 1}`; colorIds.set(color, base); }
    const id = rev ? `${base}_s` : base;
    if (id !== 'arr' && id !== 'arrm' && !extraMarkers.has(id)) extraMarkers.set(id, { fill: color, rev });
    return id;
  };
  const edgeAttrs = (st) => {
    const col = st?.color ? esc(st.color) : t.stroke;
    const wd = st?.thick ? t.bus : t.wire;
    const dash = st?.dashed ? ' stroke-dasharray="4 3"' : '';
    const mStart = st?.bidir ? ` marker-start="url(#${marker(col, true)})"` : '';
    return S`stroke="${col}" stroke-width="${Number(wd)}"${dash} stroke-linejoin="round"${mStart} marker-end="url(#${marker(col)})"`;
  };
  const len = ([a, b]) => Math.hypot(b.x - a.x, b.y - a.y);
  const longest = (l) => l.reduce((m, s) => (len(s) > len(m) ? s : m));
  let labels = '';
  const recordLabel = (lx, ly, str) => {
    const lw = measure(str, f.bus), lh = extraH(str, f.bus);
    info.labels.push({ x0: lx - lw / 2, x1: lx + lw / 2, y0: ly - lh / 2 - f.bus, y1: ly + lh / 2 + f.bus * 0.3 });
    labels += text(lx, ly, str, { sz: f.bus, halo: true });
  };

  for (const e of g.edges ?? []) {
    const tr = e.transition, segs = [];
    let d = '';
    if (e.curve) {   // dot: cubic Bezier control points (3n+1), then a straight run to the arrow tip
      const [p0, ...rest] = e.curve;
      for (const p of [...e.curve, ...(e.tip ? [e.tip] : [])]) ext(p.x, p.y);
      d = S`M${p0.x} ${p0.y}`;
      for (let i = 0; i + 2 < rest.length; i += 3) d += S`C${rest[i].x} ${rest[i].y} ${rest[i + 1].x} ${rest[i + 1].y} ${rest[i + 2].x} ${rest[i + 2].y}`;
      if (e.tip) d += S`L${e.tip.x} ${e.tip.y}`;
    }
    for (const s of e.sections ?? []) {
      const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      for (const p of pts) ext(p.x, p.y);
      d += S`M${pts[0].x} ${pts[0].y}`;
      for (let i = 1; i < pts.length; i++) {
        d += S`L${pts[i].x} ${pts[i].y}`;
        segs.push([pts[i - 1], pts[i]]);
      }
    }
    if (d) body += `<path d="${d}" fill="none" ${edgeAttrs(tr.style)}/>`;
    if (tr.label) {
      const lb = e.labels?.[0];
      if (lb && Number.isFinite(lb.x) && Number.isFinite(lb.y)) {
        recordLabel(lb.x + lb.width / 2, lb.y + lb.height / 2 + f.bus * 0.35, tr.label);
      } else if (segs.length) {
        const best = longest(segs);
        recordLabel((best[0].x + best[1].x) / 2, (best[0].y + best[1].y) / 2 - 6, tr.label);
      } else {
        info.dropped++;
      }
    }
  }

  for (const sl of g.selfLoops ?? []) {
    const { x, y, width: w, height: h, transition: tr, indexOnState: idx, state } = sl;
    const cx = x + w / 2, dx = Math.min(w * 0.22, 16);
    const sx = cx - dx, ex = cx + dx;
    let ay = y;
    if (state?.shape === 'ellipse') {
      const rx = w / 2, ry = h / 2;
      ay = y + ry - ry * Math.sqrt(Math.max(0, 1 - (dx / rx) ** 2));
    } else if (state?.shape === 'circle') {
      const r = Math.min(w, h) / 2;
      ay = y + h / 2 - Math.sqrt(Math.max(0, r * r - dx * dx));
    }
    const loopH = 34 + idx * 24;
    const c1x = sx - 18 - idx * 8, c1y = ay - loopH;
    const c2x = ex + 18 + idx * 8, c2y = ay - loopH;
    const apexY = ay - 0.75 * loopH;
    ext(Math.min(sx, c1x), apexY - 4); ext(Math.max(ex, c2x), ay);
    body += S`<path d="M${sx} ${ay} C${c1x} ${c1y} ${c2x} ${c2y} ${ex} ${ay}" fill="none" ${edgeAttrs(tr.style)}/>`;
    if (tr.label) recordLabel(cx, apexY - 6, tr.label);
  }

  body += labels;

  // 5. Title & wrapper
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
    + `<title id="rtldraw-title">${esc(model.title || "rtldraw state machine")}</title>`
    + `<defs>${defs}</defs>`
    + S`<rect x="${minX}" y="${minY}" width="${W}" height="${H}" fill="${t.bg}"/>${title}${body}${debugOverlay(g, info, opts, S, esc)}</svg>`;
}
