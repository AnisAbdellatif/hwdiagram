// Optional SVG debug overlay (bounding boxes, port anchors, arrowheads, bend points, label boxes, layout issues).
import { auditGeometry } from './metrics.mjs';

export function debugOverlay(g, info, opts, S, esc) {
  if (!opts?.debug) return '';
  let out = '<g class="hwdiagram-debug" font-family="monospace" font-size="8" pointer-events="none">';
  const issues = auditGeometry(g, info);
  const hitArrows = new Set(issues.filter((it) => it.code === 'wire-hits-arrow' && it.box).map((it) => `${it.box.x0},${it.box.y0},${it.box.x1},${it.box.y1}`));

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

  for (const a of info?.audit?.anchors ?? []) {
    out += S`<circle cx="${a.x}" cy="${a.y}" r="${a.bubble ? a.bubble + 2 : 2}" fill="none" stroke="#0d9488" stroke-width="0.9" stroke-dasharray="${a.bubble ? '2 1' : ''}"/>`;
  }

  for (const ar of info?.audit?.arrows ?? []) {
    const style = hitArrows.has(`${ar.x0},${ar.y0},${ar.x1},${ar.y1}`) ? 'stroke="#ef4444" stroke-width="1.2"' : 'stroke="#64748b" stroke-width="0.7" stroke-dasharray="2 2"';
    out += S`<rect x="${ar.x0}" y="${ar.y0}" width="${Math.max(0, ar.x1 - ar.x0)}" height="${Math.max(0, ar.y1 - ar.y0)}" fill="none" ${style}/>`;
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
  const labelHits = issues.filter((it) => it.code === 'label-collision' && it.box).map((it) => it.box);
  for (const l of labels) {
    const hit = labelHits.some((b) => b.x0 < l.x1 && l.x0 < b.x1 && b.y0 < l.y1 && l.y0 < b.y1);
    const style = hit ? 'stroke="#ef4444" stroke-width="0.9"' : 'stroke="#f59e0b" stroke-width="0.9" stroke-dasharray="3 2"';
    out += S`<rect x="${l.x0}" y="${l.y0}" width="${Math.max(0, l.x1 - l.x0)}" height="${Math.max(0, l.y1 - l.y0)}" fill="none" ${style}/>`;
  }

  issues.forEach((it, idx) => {
    if (it.box) {
      out += S`<rect x="${it.box.x0}" y="${it.box.y0}" width="${Math.max(0, it.box.x1 - it.box.x0)}" height="${Math.max(0, it.box.y1 - it.box.y0)}" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-width="1.2"/>`;
    }
    if (it.at) {
      out += S`<g class="hwdiagram-debug-issue"><title>${esc(it.code + ': ' + it.message)}</title><circle cx="${it.at.x}" cy="${it.at.y}" r="5.5" fill="#ef4444"/><text x="${it.at.x}" y="${it.at.y + 2.6}" text-anchor="middle" fill="#fff" font-size="7" font-weight="bold">${idx + 1}</text></g>`;
    }
  });

  return out + '</g>';
}
