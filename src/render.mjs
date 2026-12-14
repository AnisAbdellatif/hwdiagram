// Positioned graph -> SVG with textbook symbols. Colours/fonts come from `theme` (override in the spec under `theme:`).
export const DEFAULT_THEME = {
  font: 'Liberation Sans, Helvetica, Arial, sans-serif', stroke: '#000',
  box: '#dbe9f7', reg: '#d9f0d9', op: '#fde9c9', gate: '#fde9c9', fontSize: 11, wire: 1.4, bus: 3,
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function renderSvg(g, model) {
  const t = { ...DEFAULT_THEME, ...model.theme };
  const sw = (w = 1.6) => `stroke="${t.stroke}" stroke-width="${w}" stroke-linejoin="round"`;
  let body = '';
  const text = (x, y, s, { a = 'middle', sz = t.fontSize, bold = false } = {}) =>
    body += `<text x="${x}" y="${y}" font-size="${sz}" text-anchor="${a}"${bold ? ' font-weight="bold"' : ''}>${esc(s)}</text>`;
  const tw = (s, sz = t.fontSize) => String(s).length * sz * 0.58;

  let padL = 24, padR = 24;
  for (const n of g.children) {
    if (n.io) {
      if (n.io.dir === 'in') padL = Math.max(padL, tw(n.id, 12) + 36); else padR = Math.max(padR, tw(n.id, 12) + 36);
    }
  }

  for (const n of g.children) {
    const { x, y, width: w, height: h } = n;
    if (n.io) { text(n.io.dir === 'in' ? x - 4 : x + w + 4, y + h / 2 + 4, n.id, { a: n.io.dir === 'in' ? 'end' : 'start', sz: 12 }); continue; }
    const b = n.block;
    const portLabels = () => { for (const p of n.ports) {
      const px = x + p.x, py = y + p.y;
      if (p.side === 'W') text(px + 5, py + 4, p.name, { a: 'start' });
      else if (p.side === 'E') text(px - 5, py + 4, p.name, { a: 'end' });
      else if (p.side === 'S') text(px, py - 6, p.name);
      else text(px, py + 14, p.name);
    } };
    switch (b.type) {
      case 'box': case 'reg':
        body += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${b.type === 'box' ? t.box : t.reg}" ${sw()}/>`;
        text(x + w / 2, y + 17, b.label, { bold: true, sz: 13 });
        if (b.type === 'reg') body += `<path d="M${x + w / 2 - 7} ${y + h} L${x + w / 2} ${y + h - 9} L${x + w / 2 + 7} ${y + h}" fill="none" ${sw(1.2)}/>`;
        portLabels(); break;
      case 'op':
        body += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${t.op}" ${sw()}/>`;
        text(x + w / 2, y + h / 2 + 4, b.label, { sz: 12 }); break;
      case 'mux': {
        const k = Math.min(14, h * 0.18);
        body += `<path d="M${x} ${y} L${x + w} ${y + k} L${x + w} ${y + h - k} L${x} ${y + h} Z" fill="${t.op}" ${sw()}/>`;
        n.ports.filter((p) => p.side === 'W').forEach((p, i) => text(x + 8, y + p.y + 3, b.labels?.[i] ?? i, { sz: 9 }));
        break;
      }
      case 'and': case 'or': case 'xor': {
        const r = h / 2, bx = x + w - r;
        const d = b.type === 'and'
          ? `M${x} ${y} H${bx} A${r} ${r} 0 0 1 ${bx} ${y + h} H${x} Z`
          : `M${x} ${y} Q${x + w * 0.62} ${y} ${x + w} ${y + h / 2} Q${x + w * 0.62} ${y + h} ${x} ${y + h} Q${x + w * 0.22} ${y + h / 2} ${x} ${y} Z`;
        body += `<path d="${d}" fill="${t.gate}" ${sw()}/>`;
        if (b.type === 'xor') body += `<path d="M${x - 5} ${y} Q${x + w * 0.17} ${y + h / 2} ${x - 5} ${y + h}" fill="none" ${sw(1.4)}/>`;
        break;
      }
      case 'not':
        body += `<path d="M${x} ${y} L${x + w - 7} ${y + h / 2} L${x} ${y + h} Z" fill="${t.gate}" ${sw()}/><circle cx="${x + w - 4}" cy="${y + h / 2}" r="3.5" fill="#fff" ${sw(1.4)}/>`; break;
      case 'const': text(x + w / 2, y + h / 2 + 4, b.label ?? '0', { sz: 12 }); break;
      default: // add sub mul cmp
        body += `<circle cx="${x + w / 2}" cy="${y + h / 2}" r="${w / 2}" fill="${t.op}" ${sw()}/>`;
        text(x + w / 2, y + h / 2 + 7, b.label, { sz: 22 });
    }
  }

  const slash = (p, q) => {                                    // bus marker: slash + width label near the start of a net
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
    return `<line x1="${mx - 3}" y1="${my + 6}" x2="${mx + 3}" y2="${my - 6}" ${sw(1.2)}/>`;
  };
  const labelled = new Set();
  for (const e of g.edges) for (const s of e.sections ?? []) {
    const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
    const bus = e.net.width > 1;
    body += `<polyline points="${pts.map((p) => `${p.x},${p.y}`).join(' ')}" fill="none" ${sw(bus ? t.bus : t.wire)} marker-end="url(#arr)"/>`;
    for (const j of e.junctionPoints ?? []) body += `<circle cx="${j.x}" cy="${j.y}" r="3.2" fill="${t.stroke}"/>`;
    const key = e.net.from;                                    // one marker per source net, on its longest segment
    if ((bus || e.net.label) && !labelled.has(key)) {
      let best = [pts[0], pts[1]], len = -1;
      for (let i = 0; i + 1 < pts.length; i++) { const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y); if (l > len) { len = l; best = [pts[i], pts[i + 1]]; } }
      if (len > 22) {
        labelled.add(key);
        if (bus) body += slash(...best);
        const mx = (best[0].x + best[1].x) / 2, my = (best[0].y + best[1].y) / 2;
        text(mx, my - (best[0].y === best[1].y ? 9 : 0), [bus ? e.net.width : '', e.net.label ?? ''].filter(Boolean).join(' '), { sz: 10 });
      }
    }
  }

  const xs = g.children.map((c) => c.x), ys = g.children.map((c) => c.y);
  const minX = Math.min(...xs) - padL, minY = Math.min(...ys) - 24 - (model.title ? 18 : 0);
  const W = g.width + padL + padR, H = g.height + 48 + (model.title ? 18 : 0);
  const title = model.title ? `<text x="${minX + W / 2}" y="${minY + 18}" font-size="15" font-weight="bold" text-anchor="middle">${esc(model.title)}</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W * 1.6}" height="${H * 1.6}" viewBox="${minX} ${minY} ${W} ${H}" font-family="${t.font}">`
    + `<defs><marker id="arr" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="auto"><path d="M0,1 L8,4.5 L0,8" fill="${t.stroke}"/></marker></defs>`
    + `<rect x="${minX}" y="${minY}" width="${W}" height="${H}" fill="#fff"/>${title}${body}</svg>`;
}
