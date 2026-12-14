// Draw an ELK-laid-out graph as a textbook-style SVG block diagram.
import { DEFAULT_THEME, measure, fonts, bands } from './measure.mjs';

export { DEFAULT_THEME };
const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ENT[c]);
const num = (v) => {
  if (!Number.isFinite(v)) throw new Error(`hwdraw render: non-finite coordinate (${v}); the layout produced invalid geometry`);
  return String(Math.round(v * 10) / 10);
};
// tagged template: every number is checked finite and rounded to 0.1 (diff-stable output); strings pass through
const S = (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? (typeof v[i] === 'number' ? num(v[i]) : v[i]) : ''), '');

export function renderSvg(g, model) {
  const t = Object.fromEntries(Object.entries({ ...DEFAULT_THEME, ...model.theme }).map(([k, v]) => [k, typeof v === 'string' ? esc(v) : v]));
  const fs = Number(t.fontSize), f = fonts(fs);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const ext = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  const sw = (w = 1.6) => S`stroke="${t.stroke}" stroke-width="${Number(w)}" stroke-linejoin="round"`;
  const text = (x, y, s, { a = 'middle', sz = f.port, bold = false, halo = false } = {}) => {
    const w = measure(s, sz) * (bold ? 1.1 : 1), l = a === 'middle' ? x - w / 2 : a === 'end' ? x - w : x;
    ext(l, y - sz); ext(l + w, y + sz * 0.3);
    return S`<text x="${x}" y="${y}" font-size="${sz}" text-anchor="${a}" fill="${t.text}"${bold ? ' font-weight="bold"' : ''}`
      + (halo ? S` stroke="${t.bg}" stroke-width="4" stroke-linejoin="round" paint-order="stroke"` : '') + `>${esc(s)}</text>`;
  };
  const line = (ax, ay, bx, by, w = t.wire) => (Math.hypot(bx - ax, by - ay) < 0.5 ? '' : S`<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" ${sw(w)}/>`);
  let body = '';

  for (const n of g.children) {
    const { x, y, width: w, height: h } = n;
    ext(x, y); ext(x + w, y + h);
    if (n.io) {
      const inp = n.io.dir === 'in';
      body += text(inp ? x + w - 4 : x + 4, y + h / 2 + f.io * 0.35, n.id, { a: inp ? 'end' : 'start', sz: f.io });
      continue;
    }
    const b = n.block, ports = (n.ports ?? []).map((p) => ({ ...p, px: x + p.x, py: y + p.y }));
    switch (b.type) {
      case 'box': case 'reg': {
        const bd = bands(b, fs);
        body += S`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${b.type === 'box' ? t.box : t.reg}" ${sw()}/>`;
        body += text(x + w / 2, y + bd.titleY, b.label, { bold: true, sz: f.title });
        // clock triangle: bottom centre, or bottom-left when S ports would land on it
        const cx = b.ports.S.length ? x + 14 : x + w / 2;
        if (b.type === 'reg') body += S`<path d="M${cx - 7} ${y + h} L${cx} ${y + h - 9} L${cx + 7} ${y + h}" fill="none" ${sw(1.2)}/>`;
        for (const p of ports) {
          if (p.side === 'W') body += text(p.px + 5, p.py + fs * 0.35, p.name, { a: 'start' });
          else if (p.side === 'E') body += text(p.px - 5, p.py + fs * 0.35, p.name, { a: 'end' });
          else if (p.side === 'S') body += text(p.px, p.py - 6, p.name);
          else body += text(p.px, p.py + fs + 3, p.name);
        }
        break;
      }
      case 'op':
        body += S`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${t.op}" ${sw()}/>`;
        body += text(x + w / 2, y + h / 2 + f.op * 0.35, b.label, { sz: f.op }); break;
      case 'mux': {
        const k = Math.min(14, h * 0.18), slope = (px) => k * (px - x) / w;
        body += S`<path d="M${x} ${y} L${x + w} ${y + k} L${x + w} ${y + h - k} L${x} ${y + h} Z" fill="${t.op}" ${sw()}/>`;
        ports.filter((p) => p.side === 'W').forEach((p, i) => { body += text(x + 8, p.py + 3, b.labels?.[i] ?? i, { sz: f.mux }); });
        for (const p of ports) {
          if (p.side === 'S') body += line(p.px, p.py, p.px, y + h - slope(p.px));
          if (p.side === 'N') body += line(p.px, p.py, p.px, y + slope(p.px));
        }
        break;
      }
      case 'and': {
        const r = Math.min(h / 2, w * 0.55), bx = x + w - r;   // quarter arcs + straight right edge keep tall gates inside the box
        body += S`<path d="M${x} ${y} H${bx} A${r} ${r} 0 0 1 ${x + w} ${y + r} V${y + h - r} A${r} ${r} 0 0 1 ${bx} ${y + h} H${x} Z" fill="${t.gate}" ${sw()}/>`;
        break;
      }
      case 'or': case 'xor': {
        const gx = b.type === 'xor' ? x + 6 : x, gw = w - (gx - x);
        body += S`<path d="M${gx} ${y} Q${gx + gw * 0.62} ${y} ${x + w} ${y + h / 2} Q${gx + gw * 0.62} ${y + h} ${gx} ${y + h} Q${gx + gw * 0.22} ${y + h / 2} ${gx} ${y} Z" fill="${t.gate}" ${sw()}/>`;
        if (b.type === 'xor') body += S`<path d="M${x} ${y} Q${x + gw * 0.22} ${y + h / 2} ${x} ${y + h}" fill="none" ${sw(1.4)}/>`;
        for (const p of ports) if (p.side === 'W') {
          const u = (y + h - p.py) / h;   // back curve is a quadratic with linear y, so solve x directly
          body += line(p.px, p.py, gx + 2 * u * (1 - u) * gw * 0.22, p.py);
        }
        break;
      }
      case 'not':
        body += S`<path d="M${x} ${y} L${x + w - 7} ${y + h / 2} L${x} ${y + h} Z" fill="${t.gate}" ${sw()}/><circle cx="${x + w - 4}" cy="${y + h / 2}" r="3.5" fill="${t.bubble}" ${sw(1.4)}/>`; break;
      case 'const': body += text(x + w / 2, y + h / 2 + f.op * 0.35, b.label ?? '0', { sz: f.op }); break;
      default: { // add sub mul cmp
        const cx = x + w / 2, cy = y + h / 2, r = w / 2, off = (d) => Math.sqrt(Math.max(0, r * r - d * d));
        body += S`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${t.op}" ${sw()}/>`;
        body += text(cx, cy + f.sym * 0.32, b.label, { sz: f.sym });
        for (const p of ports) {
          if (p.side === 'W') body += line(p.px, p.py, cx - off(p.py - cy), p.py);
          else if (p.side === 'E') body += line(p.px, p.py, cx + off(p.py - cy), p.py);
          else if (p.side === 'N') body += line(p.px, p.py, p.px, cy - off(p.px - cx));
          else body += line(p.px, p.py, p.px, cy + off(p.px - cx));
        }
      }
    }
  }

  // wires: fan-out branches share trunk segments, so each segment / junction dot is drawn once
  const pk = (p) => `${num(p.x)},${num(p.y)}`, drawn = new Set(), dots = new Set(), groups = new Map();
  for (const e of g.edges) {
    const bus = e.net.width > 1, segs = [];
    let d = '', last = null;
    for (const s of e.sections ?? []) {
      const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      for (const p of pts) ext(p.x, p.y);
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], c = pts[i + 1], k = `${bus}|${[pk(a), pk(c)].sort().join('|')}`;
        segs.push([a, c]);
        if (drawn.has(k) && i + 2 < pts.length) continue;   // keep the last segment so the arrowhead is drawn
        drawn.add(k);
        if (last !== pk(a)) d += S`M${a.x} ${a.y}`;
        d += S`L${c.x} ${c.y}`; last = pk(c);
      }
    }
    if (d) body += `<path d="${d}" fill="none" ${sw(bus ? t.bus : t.wire)} marker-end="url(#arr)"/>`;
    for (const j of e.junctionPoints ?? []) if (!dots.has(pk(j))) { dots.add(pk(j)); body += S`<circle cx="${j.x}" cy="${j.y}" r="3.2" fill="${t.stroke}"/>`; }
    if (bus || e.net.label) {
      const key = `${e.net.from}|${e.net.width}|${e.net.label ?? ''}`;
      (groups.get(key) ?? groups.set(key, { net: e.net, segs: [] }).get(key)).segs.push(...segs);
    }
  }

  // width/label markers, one per (source, width, label), drawn last so no wire crosses them
  const len = ([a, c]) => Math.hypot(c.x - a.x, c.y - a.y), longest = (l) => l.reduce((m, s) => (len(s) > len(m) ? s : m));
  let slashes = '', labels = '';
  for (const { net, segs } of groups.values()) {
    if (!segs.length) continue;
    const long = segs.filter((s) => len(s) > 22), hz = long.filter(([a, c]) => Math.abs(a.y - c.y) < 0.5);
    const best = hz.length ? longest(hz) : long.length ? longest(long) : longest(segs);   // never drop a label
    const horiz = Math.abs(best[0].y - best[1].y) < 0.5, mx = (best[0].x + best[1].x) / 2, my = (best[0].y + best[1].y) / 2;
    const str = [net.width > 1 ? net.width : '', net.label ?? ''].filter(Boolean).join(' ');
    if (net.width > 1) slashes += horiz ? line(mx - 3, my + 6, mx + 3, my - 6, 1.2) : line(mx - 6, my + 3, mx + 6, my - 3, 1.2);
    labels += horiz ? text(mx, my - 9, str, { sz: f.bus, halo: true }) : text(mx + 8, my + f.bus * 0.35, str, { a: 'start', sz: f.bus, halo: true });
  }
  body += slashes + labels;

  let title = '';
  if (model.title) {
    const tsz = f.title + 4, tw = measure(model.title, tsz) * 1.1, cx = (x0 + x1) / 2, ty = y0 - 10;
    title = text(cx, ty, model.title, { sz: tsz, bold: true });
    ext(cx - tw / 2, ty - tsz);
  }
  const minX = x0 - 16, minY = y0 - 16, W = x1 - x0 + 32, H = y1 - y0 + 32;
  return S`<svg xmlns="http://www.w3.org/2000/svg" width="${W * 1.6}" height="${H * 1.6}" viewBox="${minX} ${minY} ${W} ${H}" font-family="${t.font}">`
    + S`<defs><marker id="arr" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="auto"><path d="M0,1 L8,4.5 L0,8" fill="${t.stroke}"/></marker></defs>`
    + S`<rect x="${minX}" y="${minY}" width="${W}" height="${H}" fill="${t.bg}"/>${title}${body}</svg>`;
}
