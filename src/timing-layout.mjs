// Deterministic timing diagram timeline layout and lane packing.
import { measure, extraH } from './measure.mjs';
import { timeEps } from './timing-parse.mjs';

function packLanes(items, pad = 6) {
  const laneEnds = [];
  const sorted = items.map((it, idx) => ({ ...it, idx })).sort((a, b) => a.x0 - b.x0);
  const out = new Array(items.length);
  for (const it of sorted) {
    let lane = laneEnds.findIndex((end) => end + pad <= it.x0);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(-Infinity); }
    laneEnds[lane] = it.x1;
    out[it.idx] = lane;
  }
  return { lanes: out, count: laneEnds.length };
}


export function layoutTiming(model) {
  const { time, signals, markers, spans } = model.timing;
  const fs = Number(model.theme?.fontSize ?? 11);
  const labelSz = fs + 0.5, subSz = Math.max(8, fs - 2);
  let maxLabelW = 40;
  for (const s of signals) {
    const w = measure(s.label, labelSz) + (s.sub ? 4 + measure(`(${s.sub})`, subSz) : 0);
    if (w > maxLabelW) maxLabelW = w;
  }

  const rawGroups = Object.values(model.groups ?? {});
  const parentMap = model.parent ?? {};
  // Build group forest once and compute maximal contiguous runs + nesting depth bottom-up in O(S + G)
  const grpObjByName = new Map(rawGroups.map((g) => [g.name, g]));
  const directSigs = new Map(rawGroups.map((g) => [g.name, []]));
  const childGrps = new Map(rawGroups.map((g) => [g.name, []]));
  for (let i = 0; i < signals.length; i++) {
    const p = parentMap[signals[i].name];
    if (p && directSigs.has(p)) directSigs.get(p).push(i);
  }
  const rootGroups = [];
  for (const g of rawGroups) {
    const p = parentMap[g.name];
    if (p && childGrps.has(p)) childGrps.get(p).push(g.name);
    else rootGroups.push(g.name);
  }
  // Iterative post-order traversal over the group forest (stack-safe and cycle-safe)
  const postOrder = [];
  const visitState = new Map();
  for (const root of [...rootGroups, ...rawGroups.map((g) => g.name)]) {
    if (visitState.has(root)) continue;
    const stack = [[root, false]];
    while (stack.length) {
      const [name, expanded] = stack.pop();
      if (expanded) {
        visitState.set(name, 2);
        postOrder.push(name);
        continue;
      }
      if (visitState.has(name)) continue;
      visitState.set(name, 1);
      stack.push([name, true]);
      for (const ch of childGrps.get(name) ?? []) {
        if (!visitState.has(ch)) stack.push([ch, false]);
      }
    }
  }
  const MAX_GROUP_RUNS = 2000;
  const MAX_GROUP_SVG_BYTES = 200_000;
  const groupInfo = new Map(); // name -> { group, runs, depth }
  const timingGroups = [];
  const layoutWarnings = [];
  let totalRuns = 0;
  let totalGroupBytes = 0;
  let runsCapped = false;
  for (const name of postOrder) {
    const sigs = directSigs.get(name) ?? [];
    const chList = childGrps.get(name) ?? [];
    // Collapse contiguous direct signal indices into runs first so consecutive members never inflate estimates
    const sigRuns = [];
    for (const idx of sigs) {
      if (!sigRuns.length || idx > sigRuns.at(-1).maxIdx + 1) sigRuns.push({ minIdx: idx, maxIdx: idx });
      else sigRuns.at(-1).maxIdx = idx;
    }
    let maxChildDepth = -1;
    let estRuns = sigRuns.length;
    for (const ch of chList) {
      const ci = groupInfo.get(ch);
      if (!ci) continue;
      if (ci.depth > maxChildDepth) maxChildDepth = ci.depth;
      estRuns += ci.runs.length;
    }
    if (estRuns === 0) continue;

    const grpObj = grpObjByName.get(name);
    // Worst-case per-run SVG byte cost across escaped id, data-name, visible text, <title>, and effective styles
    const effStroke = grpObj?.stroke ?? model.theme?.groupStroke ?? '';
    const runByteCost = 200
      + String(grpObj?.label ?? '').length * 10
      + String(grpObj?.name ?? '').length * 10
      + String(grpObj?.fill ?? '').length * 6
      + String(effStroke).length * 6
      + String(grpObj?.dash ?? '').length * 6;
    let runs;
    if (runsCapped || (estRuns > 1 && totalRuns + estRuns > MAX_GROUP_RUNS)) {
      // Collapse fragmented nested groups to their bounding span once cumulative run budget is exceeded
      let minIdx = Infinity, maxIdx = -Infinity;
      if (sigRuns.length) { minIdx = sigRuns[0].minIdx; maxIdx = sigRuns[sigRuns.length - 1].maxIdx; }
      for (const ch of chList) {
        const ci = groupInfo.get(ch);
        if (!ci) continue;
        if (ci.runs[0].minIdx < minIdx) minIdx = ci.runs[0].minIdx;
        if (ci.runs[ci.runs.length - 1].maxIdx > maxIdx) maxIdx = ci.runs[ci.runs.length - 1].maxIdx;
      }
      runs = [{ minIdx, maxIdx }];
      if (estRuns > 1) runsCapped = true;
    } else {
      const intervals = sigRuns.slice();
      for (const ch of chList) {
        const ci = groupInfo.get(ch);
        if (!ci) continue;
        for (const r of ci.runs) intervals.push({ minIdx: r.minIdx, maxIdx: r.maxIdx });
      }
      intervals.sort((a, b) => a.minIdx - b.minIdx || a.maxIdx - b.maxIdx);
      runs = [];
      for (const iv of intervals) {
        if (!runs.length || iv.minIdx > runs.at(-1).maxIdx + 1) runs.push({ minIdx: iv.minIdx, maxIdx: iv.maxIdx });
        else if (iv.maxIdx > runs.at(-1).maxIdx) runs.at(-1).maxIdx = iv.maxIdx;
      }
      // Enforce serialized SVG byte budget against merged runs so contiguous members never trigger premature collapse
      if (runs.length > 1 && totalGroupBytes + runs.length * runByteCost > MAX_GROUP_SVG_BYTES) {
        runs = [{ minIdx: runs[0].minIdx, maxIdx: runs[runs.length - 1].maxIdx }];
        runsCapped = true;
      }
    }
    totalRuns += runs.length;
    totalGroupBytes += runs.length * runByteCost;
    const tg = { group: grpObj, runs, depth: maxChildDepth + 1 };
    groupInfo.set(name, tg);
    timingGroups.push(tg);
  }
  if (runsCapped) {
    layoutWarnings.push({
      code: 'group-runs-capped',
      severity: 'warning',
      message: `fragmented timing groups exceeded run or SVG size budget; remaining groups collapsed to bounding spans`,
      path: 'groups',
      line: null,
      col: null,
    });
  }
  const baseRowH = 18, rowGap = 10;
  const rowHeights = signals.map((s) => Math.max(baseRowH, Math.ceil(labelSz + extraH(s.label, labelSz) + 6)));
  // Prefix sums for O(1) group span height calculation
  const rowPrefixH = new Array(signals.length + 1);
  rowPrefixH[0] = 0;
  for (let i = 0; i < signals.length; i++) rowPrefixH[i + 1] = rowPrefixH[i] + rowHeights[i] + rowGap;

  const gsz = Math.max(8.5, subSz);
  // Assign non-overlapping bracket lanes using sorted per-lane interval lists (O(1) append fast path, O(log K) overlap check)
  const groupRuns = [];
  const laneOccupied = new Map(); // lane -> sorted disjoint [{minIdx, maxIdx}]
  const laneConflicts = (arr, run) => {
    const len = arr.length;
    if (!len) return false;
    if (arr[len - 1].maxIdx < run.minIdx) return false;
    // Binary search for first interval with maxIdx >= run.minIdx
    let lo = 0, hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].maxIdx < run.minIdx) lo = mid + 1;
      else hi = mid;
    }
    return lo < len && arr[lo].minIdx <= run.maxIdx;
  };
  const laneInsert = (arr, run) => {
    const len = arr.length;
    if (!len || arr[len - 1].maxIdx < run.minIdx) { arr.push(run); return; }
    let lo = 0, hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].minIdx < run.minIdx) lo = mid + 1;
      else hi = mid;
    }
    arr.splice(lo, 0, run);
  };
  for (const tg of [...timingGroups].sort((a, b) => a.depth - b.depth)) {
    tg.runs.forEach((run, runIdx) => {
      let lane = tg.depth;
      while (laneOccupied.has(lane) && laneConflicts(laneOccupied.get(lane), run)) lane++;
      let arr = laneOccupied.get(lane);
      if (!arr) laneOccupied.set(lane, arr = []);
      laneInsert(arr, run);
      groupRuns.push({ group: tg.group, runIdx, minIdx: run.minIdx, maxIdx: run.maxIdx, depth: tg.depth, lane });
    });
  }
  const laneWidths = new Map();
  let maxLane = -1;
  for (const gr of groupRuns) {
    if (gr.lane > maxLane) maxLane = gr.lane;
    const estSpanH = rowPrefixH[gr.maxIdx + 1] - rowPrefixH[gr.minIdx] - rowGap;
    const lw = measure(gr.group.label, gsz);
    const laneW = estSpanH >= lw + 4 ? Math.max(22, gsz * 1.3 + extraH(gr.group.label, gsz) + 12) : lw + 16;
    laneWidths.set(gr.lane, Math.max(laneWidths.get(gr.lane) ?? 0, laneW));
  }
  // Allocate gutter x right-to-left (lane 0 closest to labels, outer lanes further left)
  let groupGutterW = 0;
  const laneBracketX = new Map();
  for (let l = maxLane; l >= 0; l--) {
    const w = laneWidths.get(l) ?? 22;
    groupGutterW += w;
    laneBracketX.set(l, groupGutterW - 4);
  }

  let minPeriodNs = Infinity;
  for (const s of signals) if (s.kind === 'clock' && !s.dense && s.periodNs < minPeriodNs) minPeriodNs = s.periodNs;
  const minTraceW = Number.isFinite(minPeriodNs) ? Math.min(1800, Math.max(680, (time.durationNs / minPeriodNs) * 10)) : 680;
  const traceW = time.width ?? minTraceW;
  const traceX = groupGutterW + maxLabelW + 18;
  const xOf = (relNs) => traceX + (relNs / time.durationNs) * traceW;
  const msz = Math.max(9, labelSz - 0.5), ssz = Math.max(9, subSz);

  // Compute non-overlapping lane assignments for markers and spans ahead of row Y placement
  const firstSig = signals[0]?.name, lastSig = signals.at(-1)?.name;
  const packMarkerList = (list) => {
    const items = list.map((m) => { const mx = xOf(m.r), w = measure(m.label, msz); return { m, x0: mx - w / 2, x1: mx + w / 2 }; });
    const { lanes, count } = packLanes(items, 6);
    const map = new Map();
    items.forEach((it, idx) => map.set(it.m, lanes[idx]));
    return { map, count };
  };
  const visibleMarkers = markers.filter((m) => m.label && m.r >= -timeEps(0, m.r) && m.r <= time.durationNs + timeEps(time.durationNs, m.r));
  const topMarkers = packMarkerList(visibleMarkers.filter((m) => m.pos === 'top' && (!m.from || m.from === firstSig)));
  const botMarkers = packMarkerList(visibleMarkers.filter((m) => m.pos === 'bottom' && (!m.to || m.to === lastSig)));
  const rowTopMarkers = new Map(signals.map((s) => [s.name, packMarkerList(visibleMarkers.filter((m) => m.pos === 'top' && m.from === s.name && s.name !== firstSig))]));
  const rowBotMarkers = new Map(signals.map((s) => [s.name, packMarkerList(visibleMarkers.filter((m) => m.pos === 'bottom' && m.to === s.name && s.name !== lastSig))]));

  const packSpans = (pos) => {
    const items = spans.filter((sp) => sp.pos === pos && sp.r1 >= -timeEps(0, sp.r1) && sp.r0 <= time.durationNs + timeEps(time.durationNs, sp.r0))
      .map((sp) => {
        const x0 = xOf(Math.max(0, sp.r0)), x1 = xOf(Math.min(time.durationNs, sp.r1));
        const lw = sp.label ? measure(sp.label, ssz) : 0, cx = (x0 + x1) / 2;
        return { sp, x0: Math.min(x0, cx - lw / 2), x1: Math.max(x1, cx + lw / 2) };
      });
    const { lanes, count } = packLanes(items, 6);
    const map = new Map();
    items.forEach((it, idx) => map.set(it.sp, lanes[idx]));
    return { map, count };
  };

  const topSpans = packSpans('top'), botSpans = packSpans('bottom');
  const rowSpans = new Map(signals.map((s) => [s.name, packSpans(s.name)]));

  const topY = 6 + (topMarkers.count ? 22 + (topMarkers.count - 1) * 16 : 0) + (topSpans.count ? topSpans.count * 18 + 4 : 0);
  let y = topY;
  const rows = signals.map((s, i) => {
    const rh = rowHeights[i];
    const spanTop = rowSpans.get(s.name)?.count ? 10 + rowSpans.get(s.name).count * 16 : 0;
    const mkTop = rowTopMarkers.get(s.name)?.count ? 6 + rowTopMarkers.get(s.name).count * 16 : 0;
    const prevMkBot = i > 0 && rowBotMarkers.get(signals[i - 1].name)?.count ? 6 + rowBotMarkers.get(signals[i - 1].name).count * 16 : 0;
    const extraTop = spanTop + mkTop + prevMkBot;
    if (i > 0) y += rowGap + extraTop;
    else y += extraTop;
    const r = { id: s.name, signal: s, x: traceX, y, width: traceW, height: rh, yTop: y, yMid: y + rh / 2, yBot: y + rh };
    y += rh;
    return r;
  });
  const botY = rows.length ? rows.at(-1).yBot : topY + baseRowH;
  const children = rows.map((r) => ({ id: r.id, x: groupGutterW, y: r.y, width: Math.max(0, traceX - groupGutterW - 6), height: r.height }));
  // Outer groups first so inner tints paint on top; allocate unique run IDs avoiding collisions with explicit group names
  const usedGroupIds = new Set(timingGroups.map((tg) => tg.group.name));
  const laidGroups = [...groupRuns].sort((a, b) => b.depth - a.depth || b.lane - a.lane).map((gr) => {
    const r0 = rows[gr.minIdx], r1 = rows[gr.maxIdx];
    const bx = laneBracketX.get(gr.lane) ?? (groupGutterW - 4);
    let id = gr.group.name;
    if (gr.runIdx > 0) {
      let n = gr.runIdx;
      id = `${gr.group.name}-part-${n}`;
      while (usedGroupIds.has(id)) id = `${gr.group.name}-part-${++n}`;
      usedGroupIds.add(id);
    }
    return { id, group: gr.group, x: 0, y: r0.yTop - 3, width: traceX + traceW, height: (r1.yBot + 3) - (r0.yTop - 3), yTop: r0.yTop, yBot: r1.yBot, bx };
  });
  return {
    id: 'root', mode: 'timing', children, groups: laidGroups, edges: [], rows, traceX, traceW, topY, botY, groupGutterW,
    topMarkers, botMarkers, rowTopMarkers, rowBotMarkers, topSpans, botSpans, rowSpans, labelSz, subSz, warnings: layoutWarnings,
  };
}
