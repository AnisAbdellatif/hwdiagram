// WaveDrom JSON (timing `{signal:[...]}` or bitfield `{reg:[...]}`) -> hwdiagram spec converter.
import { badName, isObj } from './grammar.mjs';

const WD_BUS_COLORS = {
  '2': '#fde8c8',
  '3': '#f8d0d0',
  '4': '#d6e6f9',
  '5': '#d4edda',
  '6': '#e6d8f5',
  '7': '#d1ecf1',
  '8': '#fce4ec',
  '9': '#fff3cd',
};

const WD_REG_TYPES = {
  2: { type: 'op' },
  3: { type: 'box' },
  4: { type: 'reg' },
  5: { fill: '#f8d0d0' },
  6: { fill: '#e6d8f5' },
  7: { fill: '#d1ecf1' },
};

function cleanName(raw, fallback = 'sig') {
  const s = String(raw ?? '').trim().replace(/[^\w/-]/g, '_').replace(/^_+/, '') || fallback;
  return badName(s) ? `${s}_` : s;
}

function makeUnique(used) {
  return (raw, fallback) => {
    const base = cleanName(raw, fallback);
    let name = base, k = 2;
    while (used.has(name)) name = `${base}_${k++}`;
    used.add(name);
    return name;
  };
}

/** Extract plain text from a WaveDrom string or JsonML array (e.g. `['tspan', {class:'...'}, 'Title']`). */
function extractTextRaw(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) {
    let out = '';
    for (let i = 1; i < v.length; i++) {
      if (i === 1 && isObj(v[i])) continue; // attributes object
      out += extractTextRaw(v[i]);
    }
    return out;
  }
  return '';
}

function extractText(v) {
  const s = extractTextRaw(v).trim();
  return s || null;
}

function fmtNs(ns) {
  const v = Math.round(ns * 1000) / 1000;
  return `${v}ns`;
}

function parsePeriodNs(raw) {
  if (raw === undefined || raw === null) return 10;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string') {
    const m = /^\s*(\d+\.?\d*|\.\d+)\s*(ps|ns|us|ms|s)?\s*$/i.exec(raw);
    if (m) {
      const mul = { ps: 1e-3, ns: 1, us: 1e3, ms: 1e6, s: 1e9 }[(m[2] ?? 'ns').toLowerCase()];
      const v = Number(m[1]) * mul;
      if (v > 0) return v;
    }
  }
  throw new Error(`invalid period ${JSON.stringify(raw)} (use e.g. '10ns' or positive number)`);
}

function fromWavedromBitfield(obj, opts, warnings) {
  const cfg = isObj(obj.config) ? obj.config : {};
  const fields = [];
  for (let i = 0; i < obj.reg.length; i++) {
    const item = obj.reg[i];
    if (!isObj(item)) { warnings.push(`reg[${i}] is not an object; skipped`); continue; }
    const bits = Number(item.bits);
    if (!Number.isInteger(bits) || bits < 1) {
      warnings.push(`reg[${i}] has invalid bits ${JSON.stringify(item.bits)}; skipped`);
      continue;
    }
    const f = { width: bits };
    const nm = extractText(item.name);
    if (!nm || item.type === 1) {
      f.reserved = true;
      if (nm && item.type === 1) f.name = nm;
    } else {
      f.name = nm;
    }
    if (item.attr !== undefined) {
      if (Array.isArray(item.attr)) {
        const list = item.attr.map(extractText).filter(Boolean);
        if (list.length === 1) f.attr = list[0];
        else if (list.length > 1) f.attr = list;
      } else {
        const a = extractText(item.attr);
        if (a) f.attr = a;
      }
    }
    if (item.type !== undefined && Object.hasOwn(WD_REG_TYPES, item.type)) {
      Object.assign(f, WD_REG_TYPES[item.type]);
    }
    if (typeof item.rotate === 'number' && Number.isFinite(item.rotate)) {
      f.rotate = item.rotate !== 0;
    } else if (typeof item.rotate === 'boolean') {
      f.rotate = item.rotate;
    }
    fields.push(f);
  }
  if (!fields.length) throw new Error('WaveDrom bitfield contains no valid reg entries');

  const title = opts.title ?? extractText(obj.head?.text) ?? extractText(cfg.title);
  const caption = extractText(obj.foot?.text);
  const spec = {
    ...(title && { title }),
    ...(caption && { caption }),
    mode: 'bitfield',
    ...(Number.isInteger(cfg.bits) && cfg.bits >= 1 && { bits: cfg.bits }),
    ...(Number.isInteger(cfg.lanes) && cfg.lanes >= 1 && cfg.lanes <= 16 && { lanes: cfg.lanes }),
    ...(cfg.bigendian === true && { msbFirst: false }),
    order: 'lsb',
    fields,
  };
  return { spec, warnings };
}

function isPureClockWave(wave) {
  if (!wave || !/^[pPnN]/.test(wave)) return null;
  const first = wave[0];
  const sameKind = first === 'p' || first === 'P' ? /^[pP.]+$/ : /^[nN.]+$/;
  if (!sameKind.test(wave)) return null;
  return { invert: first === 'n' || first === 'N' };
}

function fromWavedromTiming(obj, opts, warnings) {
  const basePeriodNs = parsePeriodNs(opts.period);
  const usedNames = new Set();
  const allocName = makeUnique(usedNames);
  const signals = {};
  const groups = {};
  const nodes = new Map(); // char -> { sig, tNs }
  const sigMeta = new Map(); // sigName -> { kind, periodNs, phase, invert, events: [{t, state}] }
  let maxEndNs = 0;
  let firstClock = null;
  let warnedGap = false;

  const walk = (items, depth = 0) => {
    const members = [];
    for (const item of items) {
      if (Array.isArray(item)) {
        if (!item.length) continue;
        const gLabel = extractText(item[0]) ?? `Group ${Object.keys(groups).length + 1}`;
        const childMembers = walk(item.slice(1), depth + 1);
        if (childMembers.length) {
          const gName = allocName(gLabel, 'grp');
          groups[gName] = { label: gLabel, members: childMembers };
          members.push(gName);
        }
        continue;
      }
      if (!isObj(item)) continue;
      if (item.wave === undefined && item.name === undefined) continue; // spacer `{}`

      const rawName = extractText(item.name) ?? `sig${Object.keys(signals).length}`;
      const sigName = allocName(rawName, 'sig');
      const wave = typeof item.wave === 'string' ? item.wave : '';
      const periodMul = typeof item.period === 'number' && Number.isFinite(item.period) && item.period > 0 ? item.period : 1;
      const sigPeriodNs = periodMul * basePeriodNs;
      const phaseSteps = typeof item.phase === 'number' && Number.isFinite(item.phase) ? item.phase : 0;
      const endNs = Math.max(0, (wave.length - phaseSteps) * sigPeriodNs);
      if (endNs > maxEndNs) maxEndNs = endNs;

      // Record node anchors (each non-'.' character in item.node)
      if (typeof item.node === 'string') {
        for (let i = 0; i < item.node.length; i++) {
          const ch = item.node[i];
          if (ch !== '.' && ch !== ' ') {
            nodes.set(ch, { sig: sigName, tNs: (i - phaseSteps) * sigPeriodNs });
          }
        }
      }

      const pureClk = isPureClockWave(wave);
      if (pureClk) {
        const entry = {
          ...(rawName !== sigName && { label: rawName }),
          period: fmtNs(sigPeriodNs),
          ...(pureClk.invert && { invert: true }),
          ...(Math.abs(phaseSteps) > 1e-9 && { phase: Math.round(-phaseSteps * 10000) / 10000 }),
        };
        signals[sigName] = entry;
        sigMeta.set(sigName, { kind: 'clock', periodNs: sigPeriodNs, phase: -phaseSteps, invert: pureClk.invert });
        if (!firstClock) firstClock = sigName;
        members.push(sigName);
        continue;
      }

      const dataList = Array.isArray(item.data)
        ? item.data.map((d) => String(d))
        : typeof item.data === 'string'
          ? item.data.trim().split(/\s+/).filter(Boolean)
          : [];
      let dataIdx = 0;

      // Build timed events from wave characters
      const events = [];
      let prevKey = null;
      const pushEv = (tNs, val, key) => {
        if (tNs <= 1e-9 && !events.length) {
          events.push({ t: 0, val, key });
          prevKey = key;
          return;
        }
        if (key === prevKey && !val.bus) return;
        events.push({ t: tNs, val, key });
        prevKey = key;
      };

      for (let i = 0; i < wave.length; i++) {
        const ch = wave[i];
        const tNs = (i - phaseSteps) * sigPeriodNs;
        if (ch === '.') continue;
        if (ch === '|') {
          if (!warnedGap) { warnings.push("WaveDrom gap '|' is rendered as continuous time"); warnedGap = true; }
          continue;
        }
        if (ch === '0' || ch === 'l' || ch === 'L' || ch === 'd') {
          pushEv(tNs, { state: '0' }, '0');
        } else if (ch === '1' || ch === 'h' || ch === 'H' || ch === 'u') {
          pushEv(tNs, { state: '1' }, '1');
        } else if (ch === 'x') {
          pushEv(tNs, { state: 'x' }, 'x');
        } else if (ch === 'z') {
          pushEv(tNs, { state: 'z' }, 'z');
        } else if (ch === 'p' || ch === 'P') {
          pushEv(tNs, { state: '1' }, '1');
          pushEv(tNs + sigPeriodNs / 2, { state: '0' }, '0');
        } else if (ch === 'n' || ch === 'N') {
          pushEv(tNs, { state: '0' }, '0');
          pushEv(tNs + sigPeriodNs / 2, { state: '1' }, '1');
        } else if (ch === '=' || Object.hasOwn(WD_BUS_COLORS, ch)) {
          const lbl = dataList[dataIdx++] ?? '';
          const fill = WD_BUS_COLORS[ch] ?? null;
          pushEv(tNs, { bus: lbl, ...(fill && { fill }) }, `bus:${lbl}:${fill ?? ''}`);
        } else {
          warnings.push(`signal '${rawName}': unrecognized wave token '${ch}' treated as hold`);
        }
      }

      // Separate pre/at-t=0 init state from post-t=0 transitions
      let initVal = { state: '0' };
      const after = [];
      for (const ev of events) {
        if (ev.t <= 1e-9) initVal = ev.val;
        else after.push(ev);
      }

      const fmtVal = (v) => {
        if (v.bus !== undefined) {
          if (v.fill) return { bus: v.bus, fill: v.fill };
          return `=${v.bus}`;
        }
        return v.state === '0' ? 0 : v.state === '1' ? 1 : v.state;
      };

      const entry = {
        ...(rawName !== sigName && { label: rawName }),
        init: fmtVal(initVal),
      };
      if (after.length) {
        entry.at = after.map((ev) => (
          ev.val.bus !== undefined && ev.val.fill
            ? { at: fmtNs(ev.t), bus: ev.val.bus, fill: ev.val.fill }
            : `${fmtNs(ev.t)}: ${fmtVal(ev.val)}`
        ));
      }
      signals[sigName] = entry;
      sigMeta.set(sigName, { kind: 'data', events: after });
      members.push(sigName);
    }
    return members;
  };

  walk(obj.signal);
  if (!Object.keys(signals).length) throw new Error('WaveDrom timing JSON contains no signals');

  const durationNs = maxEndNs > 0 ? maxEndNs : basePeriodNs * 8;

  // Convert node references to hwdiagram signal-edge expressions for arrows
  const toEdgeExpr = (node) => {
    const meta = sigMeta.get(node.sig);
    if (!meta) return null;
    if (meta.kind === 'clock') {
      const edgeKind = meta.invert ? 'fall' : 'rise';
      const k0 = Math.ceil((0 - meta.phase) - 1e-9);
      const firstEdge = (k0 + meta.phase) * meta.periodNs;
      let k = Math.round((node.tNs - firstEdge) / meta.periodNs);
      if (k < 0) k = 0;
      const edgeT = firstEdge + k * meta.periodNs;
      const delta = node.tNs - edgeT;
      if (Math.abs(delta) <= 1e-4) return `${node.sig}.${edgeKind}[${k}]`;
      const sign = delta >= 0 ? '+' : '-';
      return `${node.sig}.${edgeKind}[${k}] ${sign} ${fmtNs(Math.abs(delta))}`;
    }
    if (!meta.events.length) return null;
    let bestIdx = 0, bestDist = Infinity;
    for (let i = 0; i < meta.events.length; i++) {
      const d = Math.abs(meta.events[i].t - node.tNs);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
    const delta = node.tNs - meta.events[bestIdx].t;
    if (Math.abs(delta) <= 1e-4) return `${node.sig}.change[${bestIdx}]`;
    const sign = delta >= 0 ? '+' : '-';
    return `${node.sig}.change[${bestIdx}] ${sign} ${fmtNs(Math.abs(delta))}`;
  };

  const arrows = [];
  const spans = [];
  if (Array.isArray(obj.edge)) {
    for (const rawEdge of obj.edge) {
      if (typeof rawEdge !== 'string') continue;
      const m = /^\s*(\S)\s*([<~|-]+>?|[-~]+>)\s*(\S)(?:\s+(.*))?$/.exec(rawEdge.trim());
      if (!m) { warnings.push(`unrecognized WaveDrom edge '${rawEdge}'; skipped`); continue; }
      const [, uCh, op, vCh, lblRaw = ''] = m;
      const u = nodes.get(uCh), v = nodes.get(vCh);
      if (!u || !v) { warnings.push(`WaveDrom edge '${rawEdge}' references undefined node(s); skipped`); continue; }
      const label = lblRaw.trim();
      if (op.includes('<') && op.includes('>')) {
        spans.push({
          from: fmtNs(Math.min(u.tNs, v.tNs)),
          to: fmtNs(Math.max(u.tNs, v.tNs)),
          ...(label && { label }),
        });
      } else {
        const fromExpr = toEdgeExpr(u), toExpr = toEdgeExpr(v);
        if (fromExpr && toExpr) {
          arrows.push({
            from: fromExpr,
            to: toExpr,
            ...(label && { label }),
            ...(op.includes('~') && { dash: '4 3' }),
          });
        } else {
          spans.push({
            from: fmtNs(Math.min(u.tNs, v.tNs)),
            to: fmtNs(Math.max(u.tNs, v.tNs)),
            ...(label && { label }),
          });
        }
      }
    }
  }

  const title = opts.title ?? extractText(obj.head?.text);
  const caption = extractText(obj.foot?.text);
  const showTicks = obj.head?.tick !== undefined || obj.head?.tock !== undefined || obj.foot?.tick !== undefined || obj.foot?.tock !== undefined;

  const spec = {
    ...(title && { title }),
    ...(caption && { caption }),
    mode: 'timing',
    time: {
      unit: 'ns',
      duration: fmtNs(durationNs),
      grid: firstClock ?? fmtNs(basePeriodNs),
      bands: true,
      ...(showTicks && { ticks: 'cycles' }),
    },
    signals,
    ...(Object.keys(groups).length && { groups }),
    ...(spans.length && { spans }),
    ...(arrows.length && { arrows }),
  };
  return { spec, warnings };
}

/**
 * Convert a WaveDrom JSON object or JSON string (timing `signal:` or bitfield `reg:`)
 * into `{ spec, warnings }`, where `spec` is a valid `hwdiagram` specification object.
 */
export function fromWavedrom(input, opts = {}) {
  let obj = input;
  if (typeof input === 'string') {
    if (!input.trim()) throw new Error('WaveDrom input must be a non-empty JSON string');
    obj = JSON.parse(input);
  }
  if (!isObj(obj)) throw new Error('WaveDrom input must be a JSON object');
  const warnings = [];
  if (Array.isArray(obj.reg)) return fromWavedromBitfield(obj, opts, warnings);
  if (Array.isArray(obj.signal)) return fromWavedromTiming(obj, opts, warnings);
  throw new Error("WaveDrom JSON must contain a 'signal' array (timing) or 'reg' array (bitfield)");
}
