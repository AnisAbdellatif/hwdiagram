// Optional SVG debug overlay (bounding boxes, port anchors, bend points, label boxes).
import { overlap, blockBoxes } from './metrics.mjs';

export function debugOverlay(g, info, opts, S, esc) {
  if (!opts?.debug) return '';
  let out = '<g class="hwdiagram-debug" font-family="monospace" font-size="8" pointer-events="none">';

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
    // dot curves: control polygon, on-curve points (squares) and label anchor (cross)
    if (e.curve) {
      out += `<polyline points="${e.curve.map((p) => S`${p.x},${p.y}`).join(' ')}" fill="none" stroke="#16a34a" stroke-width="0.6" stroke-dasharray="2 2"/>`;
      e.curve.forEach((p, i) => { out += i % 3 ? S`<circle cx="${p.x}" cy="${p.y}" r="1.6" fill="#16a34a"/>` : S`<rect x="${p.x - 2}" y="${p.y - 2}" width="4" height="4" fill="#16a34a"/>`; });
    }
    for (const l of e.curve ? e.labels ?? [] : []) out += S`<path d="M${l.x - 3} ${l.y}h6M${l.x} ${l.y - 3}v6" stroke="#f59e0b" stroke-width="0.9"/>`;
  }

  const labels = info?.labels ?? [];
  const boxes = blockBoxes(g);
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    const hit = labels.some((o, j) => j !== i && overlap(l, o)) || boxes.some((b) => overlap(l, b));
    const style = hit ? 'stroke="#ef4444" stroke-width="0.9"' : 'stroke="#f59e0b" stroke-width="0.9" stroke-dasharray="3 2"';
    out += S`<rect x="${l.x0}" y="${l.y0}" width="${Math.max(0, l.x1 - l.x0)}" height="${Math.max(0, l.y1 - l.y0)}" fill="none" ${style}/>`;
  }

  return out + '</g>';
}
