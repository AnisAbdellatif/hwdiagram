// Optional SVG debug overlay (bounding boxes, port anchors, bend points, label boxes).
const EPS = 0.5;
const overlap = (a, b) => a.x0 < b.x1 - EPS && b.x0 < a.x1 - EPS && a.y0 < b.y1 - EPS && b.y0 < a.y1 - EPS;

export function debugOverlay(g, info, opts, S, esc) {
  if (!opts?.debug) return '';
  let out = '<g class="rtldraw-debug" font-family="monospace" font-size="8" pointer-events="none">';

  for (const gn of g.groups ?? []) {
    out += S`<rect x="${gn.x}" y="${gn.y}" width="${gn.width}" height="${gn.height}" fill="none" stroke="#6366f1" stroke-width="0.9" stroke-dasharray="3 2"/>`;
  }

  for (const n of g.children ?? []) {
    out += S`<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" fill="none" stroke="#d946ef" stroke-width="0.9" stroke-dasharray="3 2"/>`;
    out += S`<text x="${n.x}" y="${n.y - 2}" fill="#d946ef">${esc(n.id)} (${n.x},${n.y} ${n.width}×${n.height})</text>`;
    for (const p of n.ports ?? []) {
      out += S`<circle cx="${n.x + p.x}" cy="${n.y + p.y}" r="2.4" fill="#0284c7"/>`;
    }
  }

  for (const e of g.edges ?? []) {
    for (const s of e.sections ?? []) {
      for (const bp of s.bendPoints ?? []) {
        out += S`<circle cx="${bp.x}" cy="${bp.y}" r="2" fill="#16a34a"/>`;
      }
    }
  }

  const labels = info?.labels ?? [];
  const boxes = (g.children ?? []).filter((c) => !c.io).map((c) => ({ x0: c.x, y0: c.y, x1: c.x + c.width, y1: c.y + c.height }));
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    const hit = labels.some((o, j) => j !== i && overlap(l, o)) || boxes.some((b) => overlap(l, b));
    const style = hit ? 'stroke="#ef4444" stroke-width="0.9"' : 'stroke="#f59e0b" stroke-width="0.9" stroke-dasharray="3 2"';
    out += S`<rect x="${l.x0}" y="${l.y0}" width="${Math.max(0, l.x1 - l.x0)}" height="${Math.max(0, l.y1 - l.y0)}" fill="none" ${style}/>`;
  }

  return out + '</g>';
}
