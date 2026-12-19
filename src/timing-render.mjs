// Timing diagram SVG renderer (waveforms, bands, X regions, markers, spans, arrows, groups).
import { measure, advanceWidth, extraH } from './measure.mjs';
import { svgContext, idOf } from './svg.mjs';
import { UNIT_NS, MAX_CLOCK_CYCLES, timeEps } from './timing-parse.mjs';

function isDarkBg(bg) {
  const s = String(bg ?? '').trim().toLowerCase();
  if (s === 'black') return true;
  const m = /^#([\da-f]{3}|[\da-f]{6})$/.exec(s);
  if (!m) return false;
  const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

function bandColour(t) {
  if (t.bg === '#15407a') return '#1c4d8d';
  if (isDarkBg(t.bg)) return '#282828';
  return '#f0f0f0';
}

function unknownFill(t) {
  if (t.bg === '#15407a') return '#2a5fa3';
  if (isDarkBg(t.bg)) return '#444444';
  return '#c4c4c4';
}

function formatTick(tNs, unit) {
  const v = Math.round((tNs / UNIT_NS[unit]) * 100) / 100;
  return `${v}${unit}`;
}

/** Render a laid-out timing diagram to SVG using shared svgContext(). */
export function renderTimingSvg(g, model, info, opts) {
  const cx = svgContext(model, info);
  const { S, esc, t, ext, text, el, marker: arrowMarker } = cx;
  const { time, markers, spans, arrows } = model.timing;
  const { rows, traceX, traceW, topY, botY, groupGutterW = 0, topMarkers, botMarkers, rowTopMarkers, rowBotMarkers, topSpans, botSpans, rowSpans, labelSz, subSz } = g;
  const xOf = (relNs) => traceX + (relNs / time.durationNs) * traceW;
  const rowByName = new Map(rows.map((r) => [r.id, r]));
  if (!rows.length) ext(0, topY);

  let body = '';

  // 1. Alternating background bands & vertical grid lines
  if (time.gridNs && rows.length && (time.bands || time.lines)) {
    const step = time.gridNs;
    const kMin = Math.floor((0 - time.gridPhaseNs / step) - 1);
    const kMax = Math.ceil((time.durationNs - time.gridPhaseNs) / step + 1);
    const fill = bandColour(t);
    let bandsSvg = '', linesSvg = '';
    const maxIter = MAX_CLOCK_CYCLES + 4;
    for (let k = kMin, iter = 0; k <= kMax && iter <= maxIter; k++, iter++) {
      const r0 = time.gridPhaseNs + k * step;
      const r1 = time.gridPhaseNs + (k + 1) * step;
      if (time.lines && r0 >= -timeEps(0, r0) && r0 <= time.durationNs + timeEps(time.durationNs, r0)) {
        const lx = xOf(r0);
        linesSvg += S`<line x1="${lx}" y1="${topY - 6}" x2="${lx}" y2="${botY + 6}" stroke="${t.muted}" stroke-width="0.6" stroke-dasharray="2 3" opacity="0.5"/>`;
      }
      if (time.bands && Math.abs(k % 2) === 1) {
        const c0 = Math.max(0, r0), c1 = Math.min(time.durationNs, r1);
        if (c1 - c0 > timeEps(c0, c1)) {
          const x0 = xOf(c0), w = xOf(c1) - x0;
          bandsSvg += S`<rect x="${x0}" y="${topY - 6}" width="${w}" height="${botY - topY + 12}" fill="${fill}"/>`;
        }
      }
    }
    if (bandsSvg) body += `<g class="hwdiagram-timing-bands">${bandsSvg}</g>`;
    if (linesSvg) body += `<g class="hwdiagram-timing-grid">${linesSvg}</g>`;
  }

  // 1b. Optional signal groups (subtle row tint + left bracket & label)
  if (g.groups?.length && rows.length) {
    let grpSvg = '';
    for (const gn of g.groups) {
      const grp = gn.group;
      const strokeCol = grp.stroke != null ? esc(grp.stroke) : t.groupStroke;
      const dashAttr = grp.dash != null ? ` stroke-dasharray="${esc(grp.dash)}"` : '';
      let gInner = '';
      if (grp.fill != null) {
        gInner += S`<rect x="${traceX}" y="${gn.yTop - 3}" width="${traceW}" height="${gn.yBot - gn.yTop + 6}" fill="${esc(grp.fill)}" opacity="0.22"/>`;
      }
      const bx = gn.bx ?? (groupGutterW - 4);
      gInner += S`<path d="M${bx + 4} ${gn.yTop} H${bx} V${gn.yBot} H${bx + 4}" fill="none" stroke="${strokeCol}" stroke-width="1.3"${dashAttr}/>`;
      const gyMid = (gn.yTop + gn.yBot) / 2;
      const gsz = Math.max(8.5, subSz);
      const spanH = gn.yBot - gn.yTop;
      const lw = measure(grp.label, gsz);
      if (spanH >= lw + 4) {
        const gex = extraH(grp.label, gsz);
        gInner += text(bx - 5 - gex / 2 - gsz * 0.65, gyMid + gsz * 0.35, grp.label, { a: 'middle', sz: gsz, bold: true, rotate: -90 });
      } else {
        gInner += text(bx - 5, gyMid + gsz * 0.35, grp.label, { a: 'end', sz: gsz, bold: true });
      }
      ext(0, gn.yTop - 3); ext(traceX + traceW, gn.yBot + 3);
      grpSvg += el('group', gn.id, gInner, grp.label);
    }
    body += grpSvg;
  }

  // 1c. Optional shaded vertical highlight bands for spans with `fill:`
  {
    let hlSvg = '';
    for (const sp of spans) {
      if (!sp.fill || sp.r1 < -timeEps(0, sp.r1) || sp.r0 > time.durationNs + timeEps(time.durationNs, sp.r0)) continue;
      const x0 = xOf(Math.max(0, sp.r0)), x1 = xOf(Math.min(time.durationNs, sp.r1));
      if (x1 - x0 <= 1) continue;
      const r = rowByName.get(sp.pos);
      const y0 = r ? r.yTop - 3 : topY - 6;
      const y1 = r ? r.yBot + 3 : botY + 6;
      hlSvg += S`<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="${esc(sp.fill)}" opacity="0.18"/>`;
    }
    if (hlSvg) body += `<g class="hwdiagram-timing-highlights">${hlSvg}</g>`;
  }

  // Optional time ruler ticks (below botY)
  const hasTicks = Boolean(time.ticks && time.gridNs && rows.length);
  const tickClearY = hasTicks ? botY + 24 : botY + 6;
  if (hasTicks) {
    const step = time.gridNs;
    const kMin = Math.ceil((0 - time.gridPhaseNs / step) - 1e-9);
    const kMax = Math.floor((time.durationNs - time.gridPhaseNs) / step + 1e-9);
    let tickSvg = '', lastTickRight = -Infinity;
    const maxIter = MAX_CLOCK_CYCLES + 4;
    for (let k = kMin, iter = 0; k <= kMax && iter <= maxIter; k++, iter++) {
      const rNs = time.gridPhaseNs + k * step;
      if (rNs < -timeEps(0, rNs) || rNs > time.durationNs + timeEps(time.durationNs, rNs)) continue;
      const tx = xOf(rNs);
      tickSvg += S`<line x1="${tx}" y1="${botY + 6}" x2="${tx}" y2="${botY + 10}" stroke="${t.muted}" stroke-width="1"/>`;
      const lbl = time.ticks === 'cycles' ? String(k - kMin) : formatTick(time.startNs + rNs, time.unit);
      const lw = measure(lbl, subSz), ty = botY + 20;
      if (tx - lw / 2 >= lastTickRight + 6) {
        tickSvg += text(tx, ty, lbl, { a: 'middle', sz: subSz });
        info.labels.push({ x0: tx - lw / 2, x1: tx + lw / 2, y0: ty - subSz, y1: ty + subSz * 0.3 });
        lastTickRight = tx + lw / 2;
      }
    }
    body += `<g class="hwdiagram-timing-ticks">${tickSvg}</g>`;
  }

  // 2. Signals: label + subtle baseline + waveform path/regions
  const xFill = unknownFill(t);
  const strokeW = Math.min(1.4, Number(t.wire) || 1.2);

  for (const row of rows) {
    const sig = row.signal;
    const labelX = traceX - 10;
    const labelY = row.yMid + labelSz * 0.35;
    ext(0, row.yTop); ext(traceX + traceW, row.yBot);

    let lblSvg;
    if (sig.sub) {
      const subText = `(${sig.sub})`;
      const subW = advanceWidth(subText, subSz);
      lblSvg = text(labelX - subW - 4, labelY, sig.label, { a: 'end', sz: labelSz })
        + text(labelX, labelY, subText, { a: 'end', sz: subSz, fill: t.muted });
    } else {
      lblSvg = text(labelX, labelY, sig.label, { a: 'end', sz: labelSz });
    }

    let waveSvg = S`<line x1="${traceX}" y1="${row.yBot}" x2="${traceX + traceW}" y2="${row.yBot}" stroke="${t.muted}" stroke-width="0.7" stroke-dasharray="1 2.5" opacity="0.55"/>`;
    const segs = sig.segments;
    const stroke = sig.stroke != null ? esc(sig.stroke) : t.stroke;
    let dLine = '';
    const flushLine = () => { if (dLine) { waveSvg += `<path d="${dLine}" fill="none" stroke="${stroke}" stroke-width="${strokeW}"/>`; dLine = ''; } };
    const levelY = (st) => (st === '1' ? row.yTop : st === 'z' ? row.yMid : row.yBot);
    const closePrev = (prev, x0) => {
      if (!prev) return;
      if (prev.state === 'x') waveSvg += S`<line x1="${x0}" y1="${row.yTop}" x2="${x0}" y2="${row.yBot}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
      else if (prev.state === '0' || prev.state === '1') waveSvg += S`<line x1="${x0}" y1="${levelY(prev.state)}" x2="${x0}" y2="${row.yMid}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
    };

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const sr0 = seg.r0 ?? (seg.t0 - time.startNs);
      const sr1 = seg.r1 ?? (seg.t1 - time.startNs);
      const x0 = xOf(sr0), x1 = xOf(sr1), w = x1 - x0;
      if (sr1 <= sr0 + timeEps(sr0, sr1)) continue;
      const prev = i > 0 ? segs[i - 1] : null;

      if (seg.state === '0' || seg.state === '1') {
        const y = levelY(seg.state);
        if (!prev || !dLine) {
          if (prev?.state === 'x') waveSvg += S`<line x1="${x0}" y1="${row.yTop}" x2="${x0}" y2="${row.yBot}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
          else if (prev?.state === 'z' || prev?.state === 'bus') waveSvg += S`<line x1="${x0}" y1="${row.yMid}" x2="${x0}" y2="${y}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
          dLine = S`M${x0} ${y} H${x1}`;
        } else {
          dLine += S`V${y} H${x1}`;
        }
      } else if (seg.state === 'x') {
        flushLine();
        waveSvg += S`<rect x="${x0}" y="${row.yTop}" width="${w}" height="${row.height}" fill="${xFill}"/>`;
        waveSvg += S`<path d="M${x0} ${row.yTop} H${x1} M${x0} ${row.yBot} H${x1}" fill="none" stroke="${stroke}" stroke-width="${strokeW}"/>`;
        if (prev && prev.state !== 'x') waveSvg += S`<line x1="${x0}" y1="${row.yTop}" x2="${x0}" y2="${row.yBot}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
      } else if (seg.state === 'z') {
        flushLine();
        closePrev(prev, x0);
        waveSvg += S`<line x1="${x0}" y1="${row.yMid}" x2="${x1}" y2="${row.yMid}" stroke="${t.muted}" stroke-width="${strokeW}" stroke-dasharray="4 3"/>`;
      } else if (seg.state === 'bus') {
        flushLine();
        closePrev(prev, x0);
        const slope = Math.min(4, w / 3);
        const fill = seg.fill ?? sig.fill ?? t.box;
        const pts = [
          [x0, row.yMid], [x0 + slope, row.yTop], [x1 - slope, row.yTop],
          [x1, row.yMid], [x1 - slope, row.yBot], [x0 + slope, row.yBot],
        ].map(([px, py]) => S`${px},${py}`).join(' ');
        waveSvg += `<polygon points="${pts}" fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="${strokeW}" stroke-linejoin="round"/>`;
        if (seg.label) {
          const bw = measure(seg.label, subSz);
          if (bw <= w - slope * 2 - 4) {
            const tx = (x0 + x1) / 2, ty = row.yMid + subSz * 0.35;
            waveSvg += text(tx, ty, seg.label, { a: 'middle', sz: subSz });
            info.labels.push({ x0: tx - bw / 2, x1: tx + bw / 2, y0: ty - subSz, y1: ty + subSz * 0.3 });
          } else {
            info.dropped++;
            (info.droppedBusLabels ??= []).push({
              signal: sig.name, label: seg.label, box: { x0, x1, y0: row.yTop, y1: row.yBot },
            });
          }
        }
      }
    }
    flushLine();

    body += el('signal', sig.name, lblSvg + waveSvg, sig.sub ? `${sig.label} (${sig.sub})` : sig.label);
  }

  // 3. Vertical dashed markers (MSB / LSB / etc., lane-stacked when close)
  const botMarkerY = tickClearY + 8;
  markers.forEach((m, i) => {
    if (m.r < -timeEps(0, m.r) || m.r > time.durationNs + timeEps(time.durationNs, m.r)) return;
    const mx = xOf(m.r);
    const fromRow = m.from ? rowByName.get(m.from) : null;
    const toRow = m.to ? rowByName.get(m.to) : null;
    const isTop = m.pos === 'top';
    const isRowTop = isTop && fromRow && m.from !== rows[0]?.id;
    const isRowBot = !isTop && toRow && m.to !== rows.at(-1)?.id;
    const lane = (isRowTop ? rowTopMarkers?.get(m.from)?.map.get(m)
      : isRowBot ? rowBotMarkers?.get(m.to)?.map.get(m)
        : isTop ? topMarkers.map.get(m) : botMarkers.map.get(m)) ?? 0;
    const y0 = isRowTop ? fromRow.yTop - 4 - lane * 16
      : isTop ? topY - 12 - lane * 16
        : (fromRow ? fromRow.yTop - 4 : topY - 4);
    const y1 = isRowBot ? toRow.yBot + 6 + lane * 16
      : !isTop ? botMarkerY + lane * 16
        : (toRow ? toRow.yBot + 6 : botY + 6);
    ext(mx, y0); ext(mx, y1);
    let mSvg = S`<line x1="${mx}" y1="${y0}" x2="${mx}" y2="${y1}" stroke="${esc(m.color)}" stroke-width="1.2" stroke-dasharray="${esc(m.dash)}"/>`;
    if (m.label) {
      const msz = Math.max(9, labelSz - 0.5);
      const mw = measure(m.label, msz), mh = extraH(m.label, msz);
      const ly = isTop ? y0 - 5 - mh / 2 : y1 + msz + 3 + mh / 2;
      mSvg += text(mx, ly, m.label, { a: 'middle', sz: msz });
      info.labels.push({ x0: mx - mw / 2, x1: mx + mw / 2, y0: ly - msz - mh / 2, y1: ly + msz * 0.3 + mh / 2 });
    }
    body += `<g id="${idOf('marker', `${i}-${m.label || 'm'}`)}" class="hwdiagram-marker">${mSvg}</g>`;
  });

  // 4. Horizontal interval spans (<--- label --->, lane-stacked when overlapping)
  const topSpanBase = topMarkers.count ? topY - 37 - (topMarkers.count - 1) * 16 : topY - 14;
  const botSpanBase = botMarkerY + (botMarkers.count ? 26 + (botMarkers.count - 1) * 16 : 4);
  spans.forEach((sp, i) => {
    if (sp.r1 < -timeEps(0, sp.r1) || sp.r0 > time.durationNs + timeEps(time.durationNs, sp.r0)) return;
    const x0 = xOf(Math.max(0, sp.r0)), x1 = xOf(Math.min(time.durationNs, sp.r1));
    if (x1 - x0 <= 2) return;
    const row = rowByName.get(sp.pos);
    const lane = (row ? rowSpans.get(sp.pos)?.map.get(sp) : sp.pos === 'top' ? topSpans.map.get(sp) : botSpans.map.get(sp)) ?? 0;
    const rowMkH = row && rowTopMarkers?.get(sp.pos)?.count ? 6 + rowTopMarkers.get(sp.pos).count * 16 : 0;
    const sy = row ? row.yTop - 10 - rowMkH - lane * 16 : sp.pos === 'top' ? topSpanBase - lane * 18 : botSpanBase + lane * 18;
    const col = esc(sp.color);
    const mid = arrowMarker(col), sid = arrowMarker(col, true);
    ext(x0, sy - 6); ext(x1, sy + 6);
    let sSvg = S`<line x1="${x0}" y1="${sy - 4}" x2="${x0}" y2="${sy + 4}" stroke="${col}" stroke-width="1"/>`
      + S`<line x1="${x1}" y1="${sy - 4}" x2="${x1}" y2="${sy + 4}" stroke="${col}" stroke-width="1"/>`
      + S`<line x1="${x0 + 2}" y1="${sy}" x2="${x1 - 2}" y2="${sy}" stroke="${col}" stroke-width="1.2" marker-start="url(#${sid})" marker-end="url(#${mid})"/>`;
    if (sp.label) {
      const ssz = Math.max(9, subSz);
      const sw = measure(sp.label, ssz), mh = extraH(sp.label, ssz);
      const tx = (x0 + x1) / 2, ty = sy + ssz * 0.35;
      sSvg += text(tx, ty, sp.label, { a: 'middle', sz: ssz, halo: true });
      info.labels.push({ x0: tx - sw / 2, x1: tx + sw / 2, y0: ty - ssz - mh / 2, y1: ty + ssz * 0.3 + mh / 2 });
    }
    body += `<g id="${idOf('span', `${i}-${sp.label || 's'}`)}" class="hwdiagram-span">${sSvg}</g>`;
  });

  // 5. Causal transition arrows between signal edges
  arrows.forEach((ar, i) => {
    const r0 = rowByName.get(ar.fromSig), r1 = rowByName.get(ar.toSig);
    if (!r0 || !r1) return;
    const x0 = xOf(ar.r0), y0 = r0.yMid;
    const x1 = xOf(ar.r1), y1 = r1.yMid;
    const col = esc(ar.color), mid = arrowMarker(col);
    const dx = x1 - x0, curve = Math.max(18, Math.min(80, Math.abs(dx) * 0.45));
    const c1x = x0 + (dx >= 0 ? curve : -curve), c2x = x1 - (dx >= 0 ? curve : -curve);
    const arcY = r0 === r1 ? -14 : 0;
    ext(Math.min(x0, x1), Math.min(y0, y1) + arcY); ext(Math.max(x0, x1), Math.max(y0, y1));
    let aSvg = S`<path d="M${x0} ${y0} C${c1x} ${y0 + arcY} ${c2x} ${y1 + arcY} ${x1} ${y1}" fill="none" stroke="${col}" stroke-width="1.2"${ar.dash ? ` stroke-dasharray="${esc(ar.dash)}"` : ''} marker-end="url(#${mid})"/>`;
    if (ar.label) {
      const asz = Math.max(8.5, subSz);
      const aw = measure(ar.label, asz), mh = extraH(ar.label, asz);
      const mx = (x0 + c1x + c2x + x1) / 4, my = (y0 + y1) / 2 + arcY * 0.75 + asz * 0.35;
      aSvg += text(mx, my, ar.label, { a: 'middle', sz: asz, halo: true });
      info.labels.push({ x0: mx - aw / 2, x1: mx + aw / 2, y0: my - asz - mh / 2, y1: my + asz * 0.3 + mh / 2 });
    }
    body += `<g id="${idOf('arrow', `${i}-${ar.label || 'a'}`)}" class="hwdiagram-arrow">${aSvg}</g>`;
  });

  return cx.finish(body, g, opts, 'hwdiagram timing diagram');
}
