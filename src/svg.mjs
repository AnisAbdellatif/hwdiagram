// SVG primitives shared by the datapath (render.mjs) and FSM (fsm.mjs) renderers.
import { DEFAULT_THEME, measure, advanceWidth, NEGATED_SIGNAL, fonts, LINE, extraH, scaleOf } from './measure.mjs';
import { debugOverlay } from './debug.mjs';

const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
// XML 1.0 forbids C0 controls other than tab/LF/CR, U+FFFE/U+FFFF and lone surrogates: drop them so the SVG always parses
const ILLEGAL = /[\x00-\x08\x0B\x0C\x0E-\x1F￾￿]/g;
export const esc = (s) => String(s).toWellFormed().replace(ILLEGAL, '').replace(/[&<>"']/g, (c) => ENT[c]);
// Strip negation slashes from negated signal identifiers; overlines are drawn as explicit SVG lines in text().
export function labelText(value) {
  const str = String(value);
  return esc(str.includes('/') ? str.replace(NEGATED_SIGNAL, '$1') : str);
}

export const num = (v) => {
  const r = Math.round(v * 10) / 10;
  if (!Number.isFinite(r)) throw new Error(`hwdiagram render: non-finite coordinate (${v}); the layout produced invalid geometry`);
  return String(r);
};
// tagged template: every number is checked finite and rounded to 0.1 (diff-stable output); strings pass through
export const S = (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? (typeof v[i] === 'number' ? num(v[i]) : v[i]) : ''), '');

// id-prefix placeholder: esc() strips \x01 from user text, so only generated ids carry it; replaced once the SVG is complete
const ID = '\x01';
/** element id of a named element; the name encoding is injective and id/CSS-safe (every '_' in it starts an escape) */
const enc = (s) => String(s).replace(/[^A-Za-z0-9.-]/gu, (c) => `_${c.codePointAt(0).toString(16)}_`);
export const idOf = (kind, name) => `${ID}${kind}-${enc(name)}`;
// 96-bit content digest: three 32-bit FNV-1a-style lanes with different offsets and primes (no node:crypto in the renderer)
const digest = (s) => {
  let a = 0x811c9dc5, b = 0x9e3779b9, c = 0x85ebca6b;
  for (let i = 0; i < s.length; i++) {
    const k = s.charCodeAt(i);
    a = Math.imul(a ^ k, 0x01000193); b = Math.imul(b ^ k, 0x5bd1e995); c = Math.imul(c ^ k, 0x27d4eb2d);
  }
  return [a, b, c].map((h) => (h >>> 0).toString(36).padStart(7, '0')).join('');
};

export const rotBounds = (x0, y0, x1, y1, deg, px, py) => {
  const rad = (deg * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
  let rx0 = Infinity, ry0 = Infinity, rx1 = -Infinity, ry1 = -Infinity;
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
    const dx = x - px, dy = y - py, rx = px + dx * c - dy * s, ry = py + dx * s + dy * c;
    if (rx < rx0) rx0 = rx; if (rx > rx1) rx1 = rx;
    if (ry < ry0) ry0 = ry; if (ry > ry1) ry1 = ry;
  }
  return { x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
};

/** drawing context of one render: theme, fonts, bounds tracking, text/marker helpers and the final SVG wrapper */
export function svgContext(model, info) {
  info.labels = []; info.dropped = 0;
  const t = Object.fromEntries(Object.entries({ ...DEFAULT_THEME, ...model.theme }).map(([k, v]) => [k, typeof v === 'string' ? esc(v) : v]));
  const fs = Number(t.fontSize), f = fonts(fs);
  const bb = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const ext = (x, y) => { bb.x0 = Math.min(bb.x0, x); bb.y0 = Math.min(bb.y0, y); bb.x1 = Math.max(bb.x1, x); bb.y1 = Math.max(bb.y1, y); };
  // per-element stroke/dash/fill overrides (b) fall back to the theme
  const sw = (w = 1.6, b) => S`stroke="${b?.stroke != null ? esc(b.stroke) : t.stroke}" stroke-width="${Number(w)}" stroke-linejoin="round"`
    + (b?.dash != null ? ` stroke-dasharray="${esc(b.dash)}"` : '');
  const paint = (b, fill, w) => `fill="${b.fill != null ? esc(b.fill) : fill}" ${sw(w, b)}`;
  const text = (x, y, s, { a = 'middle', sz = f.port, bold = false, halo = false, rotate = 0, fill = t.text } = {}) => {
    const str = String(s), col = esc(fill), w = measure(str, sz) * (bold ? 1.1 : 1), l = a === 'middle' ? x - w / 2 : a === 'end' ? x - w : x;
    const deg = Math.abs(rotate) >= 0.5 ? rotate : 0;
    const px = x, py = y - sz * 0.35;
    const haloCol = typeof halo === 'string' ? halo : halo ? t.bg : null;
    const safeHalo = haloCol && haloCol !== 'none' && haloCol !== 'transparent' ? haloCol : null;
    const rotAttr = deg ? S` transform="rotate(${deg} ${px} ${py})"` : '';
    const attrs = S` font-size="${sz}" text-anchor="${a}" fill="${col}"${bold ? ' font-weight="bold"' : ''}`
      + (safeHalo ? S` stroke="${safeHalo}" stroke-width="4" stroke-linejoin="round" paint-order="stroke"` : '')
      + rotAttr;
    let haloOver = '', over = '';
    const addOverlines = (ln, ly) => {
      if (!ln.includes('/')) return;
      const parts = ln.split(NEGATED_SIGNAL);
      if (parts.length <= 1) return;
      const total = advanceWidth(ln, sz, bold);
      let cur = a === 'middle' ? x - total / 2 : a === 'end' ? x - total : x;
      const oy = ly - sz * 0.93, strokeW = Math.max(0.8, sz * 0.09);
      for (let i = 0; i < parts.length; i++) {
        const pw = advanceWidth(parts[i], sz, bold);
        if (i % 2 && pw > 0) {
          if (safeHalo) haloOver += S`<line x1="${cur}" y1="${oy}" x2="${cur + pw}" y2="${oy}" stroke="${safeHalo}" stroke-width="${strokeW + 3}" stroke-linecap="round"${rotAttr}/>`;
          over += S`<line class="hwdiagram-overline" x1="${cur}" y1="${oy}" x2="${cur + pw}" y2="${oy}" stroke="${col}" stroke-width="${strokeW}"${rotAttr}/>`;
        }
        cur += pw;
      }
    };
    const mark = (y0, y1) => {
      const top = over ? y0 - sz * 0.1 : y0;
      if (deg) { const b = rotBounds(l, top, l + w, y1, deg, px, py); ext(b.x0, b.y0); ext(b.x1, b.y1); }
      else { ext(l, top); ext(l + w, y1); }
    };
    if (!str.includes('\n')) {
      addOverlines(str, y);
      mark(y - sz, y + sz * 0.3);
      return haloOver + S`<text x="${x}" y="${y}"` + attrs + `>${labelText(str)}</text>` + over;
    }
    const lines = str.split('\n'), lh = sz * LINE, ly0 = y - ((lines.length - 1) * lh) / 2;
    lines.forEach((ln, i) => addOverlines(ln, ly0 + i * lh));
    mark(ly0 - sz, ly0 + (lines.length - 1) * lh + sz * 0.3);
    return haloOver + S`<text x="${x}" y="${ly0}"` + attrs + '>' + lines.map((ln, i) => S`<tspan x="${x}" y="${ly0 + i * lh}">${labelText(ln)}</tspan>`).join('') + '</text>' + over;
  };
  /** a named element: id/class/data-name for CSS and scripts, <title> as hover tooltip */
  const el = (kind, name, inner, tip = name, attrs = '') => `<g id="${idOf(kind, name)}" class="hwdiagram-${kind}" data-name="${esc(name)}"${attrs}><title>${esc(tip)}</title>${inner}</g>`;

  // arrowhead markers, emitted only when used: theme stroke 'arr', muted 'arrm', other colours 'arrcN'; '_s' = start marker
  const bases = new Map([[t.stroke, 'arr'], [t.muted, 'arrm']]), baseSize = new Map(), used = new Map(), extraDefs = new Map();
  let nc = 1;
  const def = (name, markup) => {
    const id = ID + name;
    if (!extraDefs.has(name)) extraDefs.set(name, markup(id));
    return id;
  };
  const marker = (color, rev = false, size = 9) => {
    const sz = Math.round(size * 10) / 10;
    let base = bases.get(color);
    if (!base) bases.set(color, base = `arrc${nc++}`);
    // A single colour can be shared by control wires and several bus widths.
    if (!baseSize.has(base)) baseSize.set(base, sz);
    else if (baseSize.get(base) !== sz) base += '_' + String(sz).replace('.', '_');
    const id = rev ? `${base}_s` : base;
    if (!used.has(id)) used.set(id, { fill: color, rev, size: sz });
    return ID + id;
  };

  const groups = (g) => (g.groups ?? []).map((gn) => {
    const fill = gn.group.fill != null ? esc(gn.group.fill) : t.groupFill;
    const stroke = gn.group.stroke != null ? esc(gn.group.stroke) : t.groupStroke;
    const dash = gn.group.dash != null ? esc(gn.group.dash) : '6 4';
    const shape = gn.group.shape ?? 'rect';
    const common = S`fill="${fill}" stroke="${stroke}" stroke-width="1.4" stroke-dasharray="${dash}"`;
    if (shape === 'circle' || shape === 'ellipse') {
      const cx = gn.x + gn.width / 2, cy = gn.y + gn.height / 2;
      const rx = shape === 'circle' ? Math.hypot(gn.width, gn.height) / 2 + 6 : gn.width / Math.SQRT2;
      const ry = shape === 'circle' ? rx : gn.height / Math.SQRT2;
      ext(cx - rx, cy - ry); ext(cx + rx, cy + ry);
      const outline = shape === 'circle'
        ? S`<circle cx="${cx}" cy="${cy}" r="${rx}" ${common}/>`
        : S`<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" ${common}/>`;
      const ly = cy - ry + f.title + 10 + extraH(gn.group.label, f.title) / 2;
      return el('group', gn.group.name, outline + text(cx, ly, gn.group.label, { a: 'middle', sz: f.title, bold: true }), gn.group.label);
    }
    ext(gn.x, gn.y); ext(gn.x + gn.width, gn.y + gn.height);
    return el('group', gn.group.name, S`<rect x="${gn.x}" y="${gn.y}" width="${gn.width}" height="${gn.height}" rx="10" ${common}/>`
      + text(gn.x + 10, gn.y + f.title + 5 + extraH(gn.group.label, f.title) / 2, gn.group.label, { a: 'start', sz: f.title, bold: true }), gn.group.label);
  }).join('');

  /** wrap the drawn body: title above, caption below, background, markers, debug overlay; ids get opts.idPrefix (default: content hash) */
  const finish = (body, g, opts, fallbackTitle) => {
    const midX = (bb.x0 + bb.x1) / 2;
    let title = '';
    if (model.title) {
      // text() centres multi-line text on y: lift it so the last line's baseline sits 10px above the diagram
      const tsz = f.title + 4;
      title = text(midX, bb.y0 - 10 - extraH(model.title, tsz) / 2, model.title, { sz: tsz, bold: true });
    }
    let caption = '';
    if (model.caption) {
      // text() centres multi-line text on y: place the first line's top 10px below the diagram
      const csz = f.io;
      caption = `<g class="hwdiagram-caption">${text(midX, bb.y1 + 10 + csz + extraH(model.caption, csz) / 2, model.caption, { sz: csz })}</g>`;
    }
    const minX = bb.x0 - 16, minY = bb.y0 - 16, W = bb.x1 - bb.x0 + 32, H = bb.y1 - bb.y0 + 32;
    const sc = scaleOf(opts);
    info.canvas = { width: W, height: H };
    info.viewBox = { x0: minX, y0: minY, x1: minX + W, y1: minY + H };
    // Crop viewBox when opts.cropBox is provided (e.g. from --crop <block|issue-N>)
    const vb = opts?.cropBox ?? info.viewBox;
    const vbW = Math.max(1, vb.x1 - vb.x0), vbH = Math.max(1, vb.y1 - vb.y0);
    const defs = [...used].map(([id, m]) => S`<marker id="${ID}${id}" markerUnits="userSpaceOnUse" markerWidth="${m.size}" markerHeight="${m.size}" viewBox="0 0 9 9" refX="8" refY="4.5" orient="${m.rev ? 'auto-start-reverse' : 'auto'}"><path d="M0,1 L8,4.5 L0,8" fill="${m.fill}"/></marker>`).join('')
      + [...extraDefs.values()].join('');
    // tiny scales must not round the root size to 0 (an invisible image)
    const bgRect = t.bg === 'none' || t.bg === 'transparent' ? '' : S`<rect x="${vb.x0}" y="${vb.y0}" width="${vbW}" height="${vbH}" fill="${t.bg}"/>`;
    const svg = S`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(vbW * sc, 0.1)}" height="${Math.max(vbH * sc, 0.1)}" viewBox="${vb.x0} ${vb.y0} ${vbW} ${vbH}" font-family="${t.font}" role="img" aria-labelledby="${ID}hwdiagram-title">`
      + `<title id="${ID}hwdiagram-title">${esc(model.title || fallbackTitle)}</title>`
      + `<defs>${defs}</defs>`
      + `${bgRect}${title}${body}${caption}${debugOverlay(g, info, opts, S, esc)}</svg>`;
    const pre = opts?.idPrefix != null ? enc(opts.idPrefix) : `r${digest(svg)}-`;   // encoded like names: injective
    return svg.replaceAll(ID, pre);
  };

  return { S, esc, t, f, fs, bb, ext, sw, paint, text, el, marker, def, groups, finish };
}
