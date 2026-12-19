// Draw an ELK-laid-out FSM graph as a textbook-style state diagram SVG.
import { DEFAULT_THEME, measure, extraH } from './measure.mjs';
import { svgContext, idOf, rotBounds } from './svg.mjs';

// Normalize tangent vector to a readable angle in [-90, 90) degrees (never upside-down; vertical reads bottom-to-top).
const readableAngle = (dx, dy) => {
  if (Math.hypot(dx, dy) < 1e-6) return 0;
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  else if (deg <= -90) deg += 180;
  if (Math.abs(deg - 90) < 0.5) deg = -90;
  return Math.abs(deg) < 0.5 ? 0 : deg;
};

const curveAngleAt = (cp, tip, px, py) => {
  let bestD2 = Infinity, bestDx = 0, bestDy = 0;
  const steps = 24;
  for (let i = 0; i + 3 < cp.length; i += 3) {
    const p0 = cp[i], p1 = cp[i + 1], p2 = cp[i + 2], p3 = cp[i + 3];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, u = 1 - t;
      const x = u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x;
      const y = u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y;
      const d2 = (x - px) ** 2 + (y - py) ** 2;
      if (d2 < bestD2) {
        let dx = 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x);
        let dy = 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y);
        if (Math.hypot(dx, dy) < 1e-6) { dx = p3.x - p0.x; dy = p3.y - p0.y; }
        bestD2 = d2; bestDx = dx; bestDy = dy;
      }
    }
  }
  if (tip && cp.length) {
    const a = cp.at(-1), dx = tip.x - a.x, dy = tip.y - a.y, l2 = dx * dx + dy * dy;
    if (l2 > 1e-12) {
      const s = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2));
      const d2 = (a.x + s * dx - px) ** 2 + (a.y + s * dy - py) ** 2;
      if (d2 < bestD2) { bestD2 = d2; bestDx = dx; bestDy = dy; }
    }
  }
  return readableAngle(bestDx, bestDy);
};

const segsAngleAt = (segs, px, py) => {
  let bestD2 = Infinity, bestDx = 0, bestDy = 0;
  for (const [a, b] of segs) {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) continue;
    const s = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2));
    const d2 = (a.x + s * dx - px) ** 2 + (a.y + s * dy - py) ** 2;
    if (d2 < bestD2) { bestD2 = d2; bestDx = dx; bestDy = dy; }
  }
  return readableAngle(bestDx, bestDy);
};

export function renderFsmSvg(g, model, info = {}, opts = {}) {
  const cx = svgContext(model, info), { S, esc, t, f, ext, sw, paint, text, el, marker } = cx;
  let body = cx.groups(g);

  // 2. States
  const dir = model.layout?.direction ?? 'right';
  const circular = g.engine === 'circular';
  const nodes = g.children ?? [];
  const gx = nodes.length ? nodes.reduce((a, n) => a + n.x + n.width / 2, 0) / nodes.length : 0;
  const gy = nodes.length ? nodes.reduce((a, n) => a + n.y + n.height / 2, 0) / nodes.length : 0;
  let outer = '';
  const looped = new Set((g.selfLoops ?? []).map((l) => l.stateId));
  for (const n of nodes) {
    const { x, y, width: w, height: h, state: s } = n;
    const cx = x + w / 2, cy = y + h / 2;
    ext(x, y); ext(x + w, y + h);
    let body = '';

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
      let sx, sy, ex, ey;
      if (circular && nodes.length > 1) {
        // point radially inward from outside the ring (away from the graph centroid)
        const dx = cx - gx, dy = cy - gy, dist = Math.hypot(dx, dy);
        const ux = dist > 1e-3 ? dx / dist : -1, uy = dist > 1e-3 ? dy / dist : 0;
        let t;
        if (s.shape === 'circle') t = Math.min(w, h) / 2;
        else if (s.shape === 'rounded' || s.shape === 'rect') t = Math.min(ux ? (w / 2) / Math.abs(ux) : Infinity, uy ? (h / 2) / Math.abs(uy) : Infinity);
        else t = 1 / Math.hypot(ux / (w / 2), uy / (h / 2));
        ex = cx + ux * t; ey = cy + uy * t;
        sx = ex + ux * 24; sy = ey + uy * 24;
      } else {
        // ELK self-loops sit on top of the state: with direction down the arrow comes from the left instead
        [sx, sy, ex, ey] = dir === 'down' && !looped.has(s.name) ? [cx, y - 24, cx, y]
          : dir === 'left' ? [x + w + 24, cy, x + w, cy]
            : dir === 'up' ? [cx, y + h + 24, cx, y + h]
              : [x - 24, cy, x, cy];
      }
      ext(sx - 3, sy - 3); ext(sx + 3, sy + 3);
      body += S`<circle cx="${sx}" cy="${sy}" r="3" fill="${t.stroke}"/>`;
      body += S`<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${t.stroke}" stroke-width="${Number(t.wire)}" marker-end="url(#${marker(t.stroke)})"/>`;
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
    outer += el('state', s.name, body);
  }
  body += outer;

  // 3. Inter-state transitions & 4. Self-loops
  // transition ids use the spec index: <prefix>transition-<index>
  const edgeAttrs = (tr) => {
    const st = tr.style, nm = `${tr.from} -> ${tr.to}${tr.label ? `: ${tr.label}` : ''}`;
    const col = st?.color ? esc(st.color) : t.stroke;
    const wd = st?.thick ? t.bus : t.wire;
    const size = 9 + 1.5 * Math.max(0, Number(wd) - DEFAULT_THEME.wire);
    const dash = st?.dashed ? ' stroke-dasharray="4 3"' : '';
    const mStart = st?.bidir ? ` marker-start="url(#${marker(col, true, size)})"` : '';
    return S`stroke="${col}" stroke-width="${Number(wd)}"${dash} stroke-linejoin="round"${mStart} marker-end="url(#${marker(col, false, size)})"`
      + ` id="${idOf('transition', tr.index)}" class="hwdiagram-transition" data-name="${esc(nm)}"><title>${esc(nm)}</title></path>`;
  };
  const len = ([a, b]) => Math.hypot(b.x - a.x, b.y - a.y);
  const longest = (l) => l.reduce((m, s) => (len(s) > len(m) ? s : m));
  const alignLabels = !!model.layout?.alignLabels;
  let labels = '';
  const recordLabel = (lx, ly, str, angle = 0) => {
    const lw = measure(str, f.bus), lh = extraH(str, f.bus);
    const x0 = lx - lw / 2, x1 = lx + lw / 2, y0 = ly - lh / 2 - f.bus, y1 = ly + lh / 2 + f.bus * 0.3;
    const deg = Math.abs(angle) >= 0.5 ? angle : 0;
    info.labels.push(deg ? rotBounds(x0, y0, x1, y1, deg, lx, ly - f.bus * 0.35) : { x0, x1, y0, y1 });
    labels += text(lx, ly, str, { sz: f.bus, halo: true, rotate: deg });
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
    if (d) body += `<path d="${d}" fill="none" ${edgeAttrs(tr)}`;
    if (tr.label) {
      const lb = e.labels?.[0];
      if (lb && Number.isFinite(lb.x) && Number.isFinite(lb.y)) {
        const lx = lb.x + lb.width / 2, lcy = lb.y + lb.height / 2;
        const angle = alignLabels ? (e.curve ? curveAngleAt(e.curve, e.tip, lx, lcy) : segsAngleAt(segs, lx, lcy)) : 0;
        recordLabel(lx, lcy + f.bus * 0.35, tr.label, angle);
      } else if (segs.length) {
        const best = longest(segs);
        const angle = alignLabels ? readableAngle(best[1].x - best[0].x, best[1].y - best[0].y) : 0;
        recordLabel((best[0].x + best[1].x) / 2, (best[0].y + best[1].y) / 2 - 6, tr.label, angle);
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
    body += S`<path d="M${sx} ${ay} C${c1x} ${c1y} ${c2x} ${c2y} ${ex} ${ay}" fill="none" ${edgeAttrs(tr)}`;
    if (tr.label) recordLabel(cx, apexY - 6, tr.label);
  }

  body += labels;

  return cx.finish(body, g, opts, 'hwdiagram state machine');
}
