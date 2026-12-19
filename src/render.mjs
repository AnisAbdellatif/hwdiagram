// Draw an ELK-laid-out graph as a textbook-style SVG block diagram.
import { DEFAULT_THEME, measure, extraH } from './measure.mjs';
import { REGISTRY } from './registry.mjs';
import { renderFsmSvg } from './fsm.mjs';
import { renderTimingSvg } from './timing.mjs';
import { renderBitfieldSvg } from './bitfield.mjs';
import { svgContext, idOf, num } from './svg.mjs';

export { DEFAULT_THEME };

/** `info` (optional out-param) receives { labels: bbox[], dropped, canvas } for layout metrics */
export function renderSvg(g, model, info = {}, opts = {}) {
  if (model.mode === 'fsm') return renderFsmSvg(g, model, info, opts);
  if (model.mode === 'timing') return renderTimingSvg(g, model, info, opts);
  if (model.mode === 'bitfield') return renderBitfieldSvg(g, model, info, opts);
  const cx = svgContext(model, info), { S, esc, t, f, fs, bb, ext, sw, paint, text, el, marker } = cx;
  const line = (ax, ay, bx, by, w = t.wire, b) => (Math.hypot(bx - ax, by - ay) < 0.5 ? '' : S`<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" ${sw(w, b)}/>`);
  const anchors = new Map(), anchorMeta = [];
  const pk = (p) => `${num(p.x)},${num(p.y)}`;
  function anchor(p, x, y, meta) {
    const raw = pk({ x: p.px, y: p.py });
    anchors.set(raw, { x, y });
    anchorMeta.push({ x, y, rawX: p.px, rawY: p.py, side: p.side, ...(meta?.bubble && { bubble: meta.bubble }) });
    ext(x, y);
  }
  const c = { anchor, S, sw, paint, text, line, t, f, fs };
  let body = cx.groups(g);

  for (const n of g.children) {
    const { x, y, width: w, height: h } = n;
    ext(x, y); ext(x + w, y + h);
    if (n.io) {
      // the text hugs the port, which faces away from the diagram side the I/O sits on
      const sd = n.io.side ?? (n.io.dir === 'in' ? 'W' : 'E');
      const [tx, a] = sd === 'W' ? [x + w - 4, 'end'] : sd === 'E' ? [x + 4, 'start'] : [x + w / 2, 'middle'];
      body += el('io', n.id, text(tx, y + h / 2 + f.io * 0.35, n.io.label ?? n.id, { a, sz: f.io }));
      continue;
    }
    const b = n.block, ports = (n.ports ?? []).map((p) => ({ ...p, px: x + p.x, py: y + p.y }));
    body += el('block', b.name, REGISTRY[b.type].draw(c, { x, y, w, h, ports }, b), b.name, ` data-type="${esc(b.type)}"`);
  }

  // wires: fan-out branches share trunk segments, so each segment / junction dot is drawn once
  // Keep the layout reusable. Wire paths, arrow bounds and labels share the adjusted endpoints.
  const edges = anchors.size ? g.edges.map(e => ({
    ...e, sections: e.sections?.map(s => ({
      ...s, startPoint: anchors.get(pk(s.startPoint)) ?? s.startPoint,
      endPoint: anchors.get(pk(s.endPoint)) ?? s.endPoint,
    })),
  })) : g.edges;
  const drawn = new Set(), dots = new Set(), groups = new Map();
  const nodeBoxes = g.children.map((n) => ({ x0: n.x - 2, y0: n.y - 2, x1: n.x + n.width + 2, y1: n.y + n.height + 2 }));
  const allSegs = [], seenSeg = new Set(), arrowBoxes = [];
  const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  // uniform-grid index: query() returns overlapping-cell items once, in insertion order (keeps score summation order).
  // A box spanning more than MAX_CELLS cells (a huge multi-line label) is kept in a list every query checks, and such a
  // query scans all items, so work stays linear in the box count instead of growing with the box area.
  const MAX_CELLS = 256;
  const grid = (cell = 64) => {
    const cells = new Map(), items = [], big = [], rng = (b) => [Math.floor(b.x0 / cell), Math.floor(b.x1 / cell), Math.floor(b.y0 / cell), Math.floor(b.y1 / cell)];
    const huge = ([a, c, d, e]) => (c - a + 1) * (e - d + 1) > MAX_CELLS;
    return {
      add(b) {
        const i = items.push(b) - 1, r = rng(b), [a, c, d, e] = r;
        if (huge(r)) { big.push(i); return; }
        for (let x = a; x <= c; x++) for (let y = d; y <= e; y++) { const k = x + ',' + y; (cells.get(k) ?? cells.set(k, []).get(k)).push(i); }
      },
      query(b) {
        const r = rng(b), [a, c, d, e] = r;
        if (huge(r)) return items;
        const ids = new Set(big);
        for (let x = a; x <= c; x++) for (let y = d; y <= e; y++) for (const i of cells.get(x + ',' + y) ?? []) ids.add(i);
        return [...ids].sort((p, q) => p - q).map((i) => items[i]);
      },
    };
  };
  const wires = [], hops = opts.hops ?? model.layout?.hops;   // every wire segment with its style, for hops
  const auditArrows = [];
  const addArrow = (edgeIdx, netName, source, end, from, tip, size) => {
    const dx = tip.x - from.x, dy = tip.y - from.y, L = Math.hypot(dx, dy);
    if (L < 1e-6) return;
    const ux = dx / L, uy = dy / L, sc = size / 9;
    const arrowLen = 8 * sc, halfW = 3.5 * sc;
    const bx = tip.x - ux * arrowLen, by = tip.y - uy * arrowLen;
    const px = -uy * halfW, py = ux * halfW;
    auditArrows.push({
      edgeIdx, net: netName, source, end, from, tip, size, arrowLen,
      x0: Math.min(tip.x, bx + px, bx - px), y0: Math.min(tip.y, by + py, by - py),
      x1: Math.max(tip.x, bx + px, bx - px), y1: Math.max(tip.y, by + py, by - py),
    });
  };
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const bus = e.net.width > 1, segs = [], muted = !!e.net.role, st = e.net.style;
    const stKey = st ? `${st.color ?? ''}|${st.dashed ? 1 : 0}|${st.thick ? 1 : 0}|${st.bidir ? 1 : 0}` : '';
    let d = '', last = null;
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
        if (drawn.has(k) && i + 2 < pts.length && !(st?.bidir && i === 0)) continue;   // keep the last segment so the arrowhead is drawn
        drawn.add(k);
        if (last !== pk(a)) d += S`M${a.x} ${a.y}`;
        d += S`L${b.x} ${b.y}`; last = pk(b);
      }
    }
    const col = st?.color ? esc(st.color) : muted ? t.muted : t.stroke;
    const wd = bus ? (st?.thick ? Number(t.bus) + 0.5 : t.bus) : (st?.thick ? t.bus : t.wire);
    const dash = st?.dashed || muted ? ' stroke-dasharray="4 3"' : '';
    const style = S`stroke="${col}" stroke-width="${Number(wd)}"${dash} stroke-linejoin="round"`;
    // Keep the standard wire marker and grow both dimensions for wider strokes.
    const size = 9 + 1.5 * Math.max(0, wd - DEFAULT_THEME.wire);
    const mStart = st?.bidir ? ` marker-start="url(#${marker(col, true, size)})"` : '';
    if (hops) for (const [a, b] of segs) wires.push({ a, b, col, wd: Number(wd), dash, src: `${e.net.from}${e.net.fromSlice ?? ''}` });
    const nn = `${e.net.from}${e.net.fromSlice ?? ''} -> ${e.net.to}${e.net.toSlice ?? ''}`;
    if (d) body += `<path d="${d}" fill="none" ${style}${mStart} marker-end="url(#${marker(col, false, size)})" id="${idOf('net', e.id)}" class="hwdiagram-net" data-name="${esc(nn)}"><title>${esc(nn)}</title></path>`;
    for (const j of e.junctionPoints ?? []) if (!dots.has(pk(j))) { dots.add(pk(j)); body += S`<circle cx="${j.x}" cy="${j.y}" r="3.2" fill="${col}"/>`; }
    const reserveArrow = p => {
      if (p) arrowBoxes.push({ x0: p.x - size - 1, y0: p.y - size + 2, x1: p.x + size + 1, y1: p.y + size - 2 });
    };
    reserveArrow(e.sections?.at(-1)?.endPoint);
    if (st?.bidir) reserveArrow(e.sections?.[0]?.startPoint);
    const nonZero = segs.filter(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y) >= 0.5);
    if (nonZero.length) {
      const [la, lb] = nonZero.at(-1);
      addArrow(ei, nn, e.net.from, 'to', la, lb, size);
      if (st?.bidir) {
        const [fa, fb] = nonZero[0];
        addArrow(ei, nn, e.net.from, 'from', fb, fa, size);
      }
    }
    if (bus || e.net.label) {
      const key = `${e.net.from}${e.net.fromSlice ?? ''}|${e.net.width}|${e.net.label ?? ''}`;
      (groups.get(key) ?? groups.set(key, { net: e.net, segs: [] }).get(key)).segs.push(...segs);
    }
  }

  // Effective painted background at (x, y): innermost enclosing opaque group fill, else canvas background.
  const gs = g.groups ?? [];
  const bgAt = (x, y) => {
    for (let i = gs.length - 1; i >= 0; i--) {
      const gn = gs[i], sh = gn.group.shape ?? 'rect';
      let hit = false;
      if (sh === 'circle' || sh === 'ellipse') {
        const gcx = gn.x + gn.width / 2, gcy = gn.y + gn.height / 2;
        const rx = sh === 'circle' ? Math.hypot(gn.width, gn.height) / 2 + 6 : gn.width / Math.SQRT2;
        const ry = sh === 'circle' ? rx : gn.height / Math.SQRT2;
        hit = ((x - gcx) / rx) ** 2 + ((y - gcy) / ry) ** 2 <= 1;
      } else {
        hit = x >= gn.x && x <= gn.x + gn.width && y >= gn.y && y <= gn.y + gn.height;
      }
      if (hit) {
        const gf = gn.group.fill;
        if (gf == null) return t.groupFill;
        if (gf !== 'none' && gf !== 'transparent') return esc(gf);
      }
    }
    return t.bg;
  };

  // slice labels: one per bus endpoint, slice and end (source/sink), at the net's tap, where it leaves the wires it
  // shares with the endpoint's other slices. A label that still collides moves away from its tap and keeps a leader to it.
  // shortcut: taps compare each slice with every distinct route of its endpoint, and each collision step scans all slice
  // labels: ~100 ms for 1000 coincident bits; index the boxes if wide buses with many distinct routes get slow
  const poly = (e) => (e.sections ?? []).flatMap((sc, i) => [...(i ? [] : [sc.startPoint]), ...(sc.bendPoints ?? []), sc.endPoint]);
  const ends = new Map();   // 'from|a' / 'to|r.d' -> [{ e, p (polyline from that endpoint), sl }]
  for (const e of edges) {
    const p = poly(e);
    if (p.length < 2) continue;
    for (const [role, at, sl, pp] of [['from', e.net.from, e.net.fromSlice, p], ['to', e.net.to, e.net.toSlice, [...p].reverse()]]) {
      const k = `${role}|${at}`;
      (ends.get(k) ?? ends.set(k, []).get(k)).push({ e, p: pp, sl, role, key: pp.map(pk).join(';') });
    }
  }
  const len1 = (a, b) => Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
  const dirOf = (a, b) => `${Math.sign(Math.round(b.x - a.x))},${Math.sign(Math.round(b.y - a.y))}`;
  // how far q runs along p from their shared start: { i (p's last vertex passed), pt, d (distance along p) }
  const along = (p, q) => {
    let i = 0, j = 0, pt = p[0], d = 0;
    if (pk(p[0]) !== pk(q[0])) return { i, pt, d };
    while (i + 1 < p.length && j + 1 < q.length) {
      const lp = len1(pt, p[i + 1]), lq = len1(pt, q[j + 1]);
      if (lp < 0.5) { i++; continue; }
      if (lq < 0.5) { j++; continue; }
      if (dirOf(pt, p[i + 1]) !== dirOf(pt, q[j + 1])) break;
      const step = Math.min(lp, lq), to = lp <= lq ? p[i + 1] : q[j + 1];
      if (lp <= lq + 0.5) i++;
      if (lq <= lp + 0.5) j++;
      pt = to; d += step;
    }
    return { i, pt, d };
  };
  const sliceBoxes = [], done = new Set(), resume = new Map();   // label start -> where the last label from there ended
  let slices = '';
  for (const list of ends.values()) {
    const routes = new Map();   // distinct route -> { p, slices on it }
    for (const o of list) (routes.get(o.key) ?? routes.set(o.key, { p: o.p, sls: new Set() }).get(o.key)).sls.add(o.sl);
    for (const { e, p, sl, role, key } of list) {
      if (!sl || done.has(`${role}|${role === 'from' ? e.net.from : e.net.to}|${sl}`)) continue;
      done.add(`${role}|${role === 'from' ? e.net.from : e.net.to}|${sl}`);
      let tap = { i: 0, pt: p[0], d: 0 };
      for (const [k, o] of routes) {
        if (k === key || (o.sls.size === 1 && o.sls.has(sl))) continue;
        // a route shared to the very end (bits wired in parallel) has no tap: the label stays at its own end
        const t = along(p, o.p);
        if (t.d > tap.d && t.i < p.length - 1) tap = t;
      }
      const { pt } = tap, nx = p[Math.min(tap.i + 1, p.length - 1)], hz = Math.abs(nx.y - pt.y) < 0.5;
      const sx = Math.sign(nx.x - pt.x) || 1, down = nx.y > pt.y, off = role === 'to' && !tap.d ? 10 : 4;   // clear the arrowhead
      // a vertical branch is labelled beside it, clear of the junction and on the side the shared trunk doesn't come from
      const from = tap.i > 0 && pk(p[tap.i]) === pk(pt) ? p[tap.i - 1] : p[tap.i], w = measure(sl, f.mux);
      const dist = Math.max(off + f.mux * 0.65, Math.min(len1(pt, nx) / 2, 2 * f.mux + 8));
      let y = hz ? pt.y - 5 : pt.y + (down ? dist : -dist) + f.mux * 0.35, left = !hz && from.x > pt.x + 0.5;
      // ...unless an unrelated wire runs through it: a branch label takes the other side, a run label slides along its run
      const hits = (x0) => allSegs.filter((o) => overlaps(o, { x0, x1: x0 + w, y0: y - f.mux, y1: y + f.mux * 0.3 }));
      if (!hz && hits(left ? pt.x - 5 - w : pt.x + 5).length && !hits(left ? pt.x + 5 : pt.x - 5 - w).length) left = !left;
      const a = (hz && sx < 0) || left ? 'end' : 'start';
      let x = hz ? pt.x + sx * off : pt.x + (left ? -5 : 5);
      if (hz) {
        const cross = (x0) => hits(x0).filter((o) => o.x1 - o.x0 < 7);   // wires crossing the run, not runs along it
        const hit = cross(a === 'end' ? x - w : x), past = hit.length && (sx > 0 ? Math.max(...hit.map((o) => o.x1)) + 2 : Math.min(...hit.map((o) => o.x0)) - 2);
        if (hit.length && Math.abs(past - pt.x) + w <= len1(pt, nx) && !cross(sx > 0 ? past : past - w).length) x = past;
      }
      const l = a === 'end' ? x - w : x, step = (!hz && down ? 1 : -1) * (f.mux * 1.3 + 1), y0 = y;
      const at = `${l}|${w}|${y}|${step}`;
      // moves one way only, so it always ends on a free spot; boxes are never removed, so a label starting where an
      // earlier one did can resume where that one ended
      y = resume.get(at) ?? y;
      let box = { x0: l, x1: l + w, y0: y - f.mux, y1: y + f.mux * 0.3 };
      const hitsWire = (b) => allSegs.some((o) => overlaps({ x0: o.x0 + 2, x1: o.x1 - 2, y0: o.y0 + 2, y1: o.y1 - 2 }, b));
      while (sliceBoxes.some((o) => overlaps(o, box)) || nodeBoxes.some((o) => overlaps(o, box))) { y += step; box = { ...box, y0: box.y0 + step, y1: box.y1 + step }; }
      if (hitsWire(box)) {
        // Try shifting up to 6 steps to clear crossing wires; keep the first non-wire spot if found
        let ty = y, tbox = box;
        for (let k = 0; k < 6; k++) {
          ty += step; tbox = { ...tbox, y0: tbox.y0 + step, y1: tbox.y1 + step };
          if (sliceBoxes.some((o) => overlaps(o, tbox)) || nodeBoxes.some((o) => overlaps(o, tbox))) continue;
          if (!hitsWire(tbox)) { y = ty; box = tbox; break; }
        }
      }
      resume.set(at, y);
      if (y !== y0) slices += line(pt.x, pt.y, a === 'end' ? box.x1 + 1 : box.x0 - 1, (box.y0 + box.y1) / 2, 0.6);
      sliceBoxes.push(box); info.labels.push(box); slices += text(x, y, sl, { a, sz: f.mux, halo: bgAt((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2) });
    }
  }

  // opt-in hop-overs: where wires of different sources cross away from a junction, the horizontal one jumps over the
  // vertical one (erase a gap, redraw the vertical piece, draw the arc).
  // shortcut: pairwise over all segments, fine for hand-sized diagrams; reuse metrics' sweep if big specs turn it on
  if (hops) {
    const r = 4, hopAt = new Set(), hz = wires.filter((w) => Math.abs(w.a.y - w.b.y) < 0.5);
    const vt = wires.filter((w) => Math.abs(w.a.x - w.b.x) < 0.5 && Math.abs(w.a.y - w.b.y) >= 0.5);
    const inside = (v, p, q) => v > Math.min(p, q) + r + 1 && v < Math.max(p, q) - r - 1;
    for (const h of hz) for (const v of vt) {
      const x = v.a.x, y = h.a.y, key = pk({ x, y });
      if (h.src === v.src || !inside(x, h.a.x, h.b.x) || !inside(y, v.a.y, v.b.y) || hopAt.has(key) || dots.has(key)) continue;
      hopAt.add(key);
      body += S`<line x1="${x - r}" y1="${y}" x2="${x + r}" y2="${y}" stroke="${bgAt(x, y)}" stroke-width="${h.wd + 2}"/>`
        + S`<line x1="${x}" y1="${y - r - 1}" x2="${x}" y2="${y + r + 1}" stroke="${v.col}" stroke-width="${v.wd}"${v.dash}/>`
        + S`<path class="hwdiagram-hop" d="M${x - r} ${y}A${r} ${r} 0 0 1 ${x + r} ${y}" fill="none" stroke="${h.col}" stroke-width="${h.wd}"${h.dash}/>`;
    }
  }

  // width/label markers, one per (source, width, label), drawn last so no wire crosses them
  const len = ([a, b]) => Math.hypot(b.x - a.x, b.y - a.y);
  // cells grow with the drawing so huge blocks (size: [1e6, 1e6]) don't index millions of cells
  const cell = Math.max(64, (bb.x1 - bb.x0) / 256, (bb.y1 - bb.y0) / 256);
  const nodeGrid = grid(cell), arrowGrid = grid(cell), segGrid = grid(cell), labelGrid = grid(cell);
  if (groups.size) {
    for (const b of nodeBoxes) nodeGrid.add(b);
    for (const b of arrowBoxes) arrowGrid.add(b);
    for (const b of allSegs) segGrid.add(b);
    for (const b of info.labels) labelGrid.add(b);
  }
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
      const fracs = L >= 48 ? [0.5, 0.35, 0.65, 0.25, 0.75, 0.15, 0.85] : L >= 32 ? [0.5, 0.35, 0.65, 0.25, 0.75] : L >= 20 ? [0.5, 0.35, 0.65] : [0.5];
      for (const frac of fracs) {
        const mx = a.x + (b.x - a.x) * frac, my = a.y + (b.y - a.y) * frac;
        const slashBox = net.width > 1
          ? (horiz ? { x0: mx - 4, x1: mx + 4, y0: my - 6, y1: my + 6 } : { x0: mx - 6, x1: mx + 6, y0: my - 4, y1: my + 4 })
          : null;
        const rowStep = lh + f.bus + 4;
        const sides = horiz
          ? [
            { tx: mx, ty: my - 9, anchor: 'middle', sidePen: 0, box: { x0: mx - lw / 2, x1: mx + lw / 2, y0: my - 9 - lh / 2 - f.bus, y1: my - 9 + lh / 2 + f.bus * 0.3 } },
            { tx: mx, ty: my + f.bus + 7, anchor: 'middle', sidePen: 1, box: { x0: mx - lw / 2, x1: mx + lw / 2, y0: my + f.bus + 7 - lh / 2 - f.bus, y1: my + f.bus + 7 + lh / 2 + f.bus * 0.3 } },
            { tx: mx, ty: my - 9 - rowStep, anchor: 'middle', sidePen: 3, box: { x0: mx - lw / 2, x1: mx + lw / 2, y0: my - 9 - rowStep - lh / 2 - f.bus, y1: my - 9 - rowStep + lh / 2 + f.bus * 0.3 } },
            { tx: mx, ty: my + f.bus + 7 + rowStep, anchor: 'middle', sidePen: 3.5, box: { x0: mx - lw / 2, x1: mx + lw / 2, y0: my + f.bus + 7 + rowStep - lh / 2 - f.bus, y1: my + f.bus + 7 + rowStep + lh / 2 + f.bus * 0.3 } },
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
    const slashStyle = net.style?.color ? { stroke: net.style.color } : net.role ? { stroke: t.muted } : undefined;
    if (net.width > 1) slashes += best.horiz ? line(best.mx - 3, best.my + 6, best.mx + 3, best.my - 6, 1.2, slashStyle) : line(best.mx - 6, best.my + 3, best.mx + 6, best.my - 3, 1.2, slashStyle);
    labels += text(best.tx, best.ty, str, { a: best.anchor, sz: f.bus, halo: bgAt((best.box.x0 + best.box.x1) / 2, (best.box.y0 + best.box.y1) / 2) });
  }
  body += slashes + labels + slices;
  info.audit = { edges, anchors: anchorMeta, arrows: auditArrows, pk };

  return cx.finish(body, g, opts, 'hwdiagram diagram');
}
