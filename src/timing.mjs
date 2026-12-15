// Timing diagram parser, timeline resolver, layout, and SVG renderer.
import { TIME_KEYS, SIGNAL_KEYS, MARKER_KEYS, SPAN_KEYS, ARROW_KEYS, TIME_UNITS, isObj, badName, BAD_NAME_HINT, closest } from './grammar.mjs';
import { measure, extraH } from './measure.mjs';
import { svgContext, idOf } from './svg.mjs';

const UNIT_NS = { ps: 1e-3, ns: 1, us: 1e3, ms: 1e6, s: 1e9 };
const FREQ_HZ = { hz: 1, khz: 1e3, mhz: 1e6, ghz: 1e9 };
const FREQ_LABEL = { hz: 'Hz', khz: 'kHz', mhz: 'MHz', ghz: 'GHz' };
const MARKER_POS = ['top', 'bottom'];
const EDGES = ['rise', 'fall'];
const EPS = 1e-6;
const MAX_CLOCK_CYCLES = 2000;

function parseTimeVal(v, defaultUnit = 'ns') {
  if (typeof v === 'number' && Number.isFinite(v)) return v * UNIT_NS[defaultUnit];
  if (typeof v !== 'string') return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(ps|ns|us|ms|s)?\s*$/i.exec(v);
  if (!m) return null;
  const num = Number(m[1]), u = (m[2] ?? defaultUnit).toLowerCase();
  return Number.isFinite(num) && Object.hasOwn(UNIT_NS, u) ? num * UNIT_NS[u] : null;
}

function parseFreqVal(v) {
  if (typeof v !== 'string') return null;
  const m = /^\s*(\d+\.?\d*|\.\d+)(?:e([+-]?\d+))?\s*(hz|khz|mhz|ghz)\s*$/i.exec(v);
  if (!m) return null;
  const num = Number(m[1] + (m[2] ? `e${m[2]}` : '')), u = m[3].toLowerCase();
  if (!(num > 0) || !Number.isFinite(num)) return null;
  return { periodNs: 1e9 / (num * FREQ_HZ[u]), label: `${m[1]}${m[2] ? `e${m[2]}` : ''} ${FREQ_LABEL[u]}` };
}

function parseStateVal(v, who, path, err, okColour) {
  if (v === 0 || v === '0' || v === false) return { state: '0' };
  if (v === 1 || v === '1' || v === true) return { state: '1' };
  if (typeof v === 'string') {
    const s = v.trim(), lo = s.toLowerCase();
    if (lo === 'x') return { state: 'x' };
    if (lo === 'z') return { state: 'z' };
    if (lo === 'pulse') return { state: 'pulse' };
    if (s.startsWith('=')) return { state: 'bus', label: s.slice(1).trim() };
    err('bad-timing', `${who}: state must be 0, 1, x, z, pulse, or '=LABEL', got ${JSON.stringify(v)}`, path);
    return { state: 'x' };
  }
  if (isObj(v)) {
    const label = v.bus ?? v.val ?? v.label ?? '';
    const fill = v.fill !== undefined ? (okColour(v.fill) ? v.fill : (err('bad-option', `${who}: invalid fill colour`, [...path, 'fill']), undefined)) : undefined;
    return { state: 'bus', label: String(label), ...(fill && { fill }) };
  }
  err('bad-timing', `${who}: invalid signal value ${JSON.stringify(v)}`, path);
  return { state: 'x' };
}

function clockStateAt(clk, tNs) {
  const rel = (tNs - clk.startNs) / clk.periodNs - clk.phase;
  const u = ((rel % 1) + 1) % 1;
  const hi = u < clk.duty - 1e-9;
  return (clk.invert ? !hi : hi) ? '1' : '0';
}

function clockEdgeAt(clk, kind, idx) {
  const isRise = clk.invert ? kind === 'fall' : kind === 'rise';
  const offset = isRise ? clk.phase : clk.phase + clk.duty;
  const k0 = Math.ceil((0 - offset) - 1e-9);
  return clk.startNs + (k0 + idx + offset) * clk.periodNs;
}

function clockSegments(clk, startNs, endNs) {
  const segs = [];
  const edges = [];
  const kMin = Math.floor((startNs - clk.startNs) / clk.periodNs - clk.phase) - 1;
  const kMax = Math.ceil((endNs - clk.startNs) / clk.periodNs - clk.phase) + 1;
  for (let k = kMin; k <= kMax; k++) {
    const tr = clk.startNs + (k + clk.phase) * clk.periodNs;
    const tf = clk.startNs + (k + clk.phase + clk.duty) * clk.periodNs;
    if (tr > startNs + EPS && tr < endNs - EPS) edges.push(tr);
    if (tf > startNs + EPS && tf < endNs - EPS) edges.push(tf);
  }
  edges.sort((a, b) => a - b);
  let prev = startNs;
  let state = clockStateAt(clk, startNs + Math.min(EPS, (endNs - startNs) * 0.01));
  for (const t of edges) {
    if (t - prev > EPS) segs.push({ t0: prev, t1: t, state });
    state = state === '1' ? '0' : '1';
    prev = t;
  }
  if (endNs - prev > EPS || !segs.length) segs.push({ t0: prev, t1: Math.max(prev, endNs), state });
  return segs;
}

/** Parse and validate `mode: timing` specs. Returns a normalized timing model. */
export function parseTiming(root, { section, err, warn, hint, okColour, okDash, nl }) {
  const timeIn = section('time', isObj, 'a mapping like {unit: ns, duration: 1800ns, grid: 100ns}', {});
  for (const k of Object.keys(timeIn)) {
    if (!TIME_KEYS.includes(k)) warn('unknown-key', `time: unknown key '${k}'`, ['time', k], { valid: TIME_KEYS, suggestion: closest(k, TIME_KEYS) });
  }
  const unit = timeIn.unit ?? 'ns';
  if (!TIME_UNITS.includes(unit)) err('bad-timing', `time.unit must be one of ${TIME_UNITS.join(', ')}, got ${JSON.stringify(unit)}`, ['time', 'unit'], { valid: TIME_UNITS, suggestion: closest(unit, TIME_UNITS) });
  const defUnit = TIME_UNITS.includes(unit) ? unit : 'ns';

  const startNs = timeIn.start !== undefined ? parseTimeVal(timeIn.start, defUnit) : 0;
  if (startNs === null || startNs < 0) err('bad-timing', `time.start must be a non-negative time like '0ns'`, ['time', 'start']);
  const tStart = startNs ?? 0;

  let durationNs = null;
  if (timeIn.duration !== undefined) {
    durationNs = parseTimeVal(timeIn.duration, defUnit);
    if (!(durationNs > 0)) err('bad-timing', `time.duration must be a positive time like '1800ns'`, ['time', 'duration']);
  }
  const bands = timeIn.bands !== undefined ? !!timeIn.bands : true;
  if (timeIn.bands !== undefined && typeof timeIn.bands !== 'boolean') err('bad-timing', 'time.bands must be true or false', ['time', 'bands']);
  const lines = timeIn.lines !== undefined ? !!timeIn.lines : false;
  if (timeIn.lines !== undefined && typeof timeIn.lines !== 'boolean') err('bad-timing', 'time.lines must be true or false', ['time', 'lines']);
  const ticks = timeIn.ticks !== undefined ? !!timeIn.ticks : false;
  if (timeIn.ticks !== undefined && typeof timeIn.ticks !== 'boolean') err('bad-timing', 'time.ticks must be true or false', ['time', 'ticks']);
  let traceWidth = null;
  if (timeIn.width !== undefined) {
    if (typeof timeIn.width === 'number' && Number.isFinite(timeIn.width) && timeIn.width >= 100 && timeIn.width <= 4000) traceWidth = timeIn.width;
    else err('bad-timing', 'time.width must be a number in 100..4000 px', ['time', 'width']);
  }

  const sdefs = section('signals', isObj, 'a mapping of signalName: {freq | init, at, ...}', {});
  const sigNames = Object.keys(sdefs);
  if (!sigNames.length) err('empty-spec', 'timing spec declares no signals', ['signals']);

  const signals = Object.create(null);
  const clocks = Object.create(null);

  for (const [name, s0] of Object.entries(sdefs)) {
    const sp = ['signals', name];
    if (badName(name)) err('bad-name', `'${name}' is not a valid signal name (${BAD_NAME_HINT})`, sp);
    if (s0 === null || s0 === undefined) {
      signals[name] = { name, label: name, sub: null, kind: 'bit', init: { state: '0' }, raw: {} };
      continue;
    }
    if (!isObj(s0)) { err('bad-structure', `signal '${name}' must be a mapping`, sp); continue; }
    for (const k of Object.keys(s0)) {
      if (!SIGNAL_KEYS.includes(k)) warn('unknown-key', `signal '${name}': unknown key '${k}'`, [...sp, k], { valid: SIGNAL_KEYS, suggestion: closest(k, SIGNAL_KEYS) });
    }
    const label = s0.label !== undefined ? (typeof s0.label === 'string' ? nl(s0.label) : (err('bad-option', `signal '${name}': label must be a string`, [...sp, 'label']), name)) : name;
    const isClock = s0.freq !== undefined || s0.period !== undefined;
    let sub = null;
    if (s0.sub !== undefined && s0.sub !== false) {
      if (typeof s0.sub === 'string' || typeof s0.sub === 'number') sub = String(s0.sub);
      else err('bad-option', `signal '${name}': sub must be a string, number, or false`, [...sp, 'sub']);
    }

    if (isClock) {
      let periodNs = null, autoSub = null;
      if (s0.freq !== undefined) {
        const f = parseFreqVal(String(s0.freq));
        if (!f) err('bad-timing', `signal '${name}': freq must look like '12MHz' or '50 MHz'`, [...sp, 'freq']);
        else { periodNs = f.periodNs; autoSub = f.label; }
      }
      if (s0.period !== undefined) {
        const p = parseTimeVal(s0.period, defUnit);
        if (!(p > 0)) err('bad-timing', `signal '${name}': period must be a positive time`, [...sp, 'period']);
        else if (periodNs === null) periodNs = p;
      }
      let duty = 0.5;
      if (s0.duty !== undefined) {
        if (typeof s0.duty === 'number' && Number.isFinite(s0.duty) && s0.duty > 0 && s0.duty < 1) duty = s0.duty;
        else err('bad-timing', `signal '${name}': duty must be between 0 and 1`, [...sp, 'duty']);
      }
      let phase = 0;
      if (s0.phase !== undefined) {
        if (typeof s0.phase === 'number' && Number.isFinite(s0.phase)) phase = s0.phase;
        else {
          const pNs = parseTimeVal(s0.phase, defUnit);
          if (pNs !== null && periodNs) phase = pNs / periodNs;
          else err('bad-timing', `signal '${name}': phase must be a cycle fraction (e.g. -0.25) or time (e.g. -20ns)`, [...sp, 'phase']);
        }
      }
      const invert = s0.invert === true;
      if (s0.invert !== undefined && typeof s0.invert !== 'boolean') err('bad-option', `signal '${name}': invert must be true or false`, [...sp, 'invert']);
      if (sub === null && s0.sub !== false && autoSub) sub = autoSub;
      const clk = { name, label, sub, kind: 'clock', periodNs: periodNs ?? 100, phase, duty, invert, startNs: tStart };
      signals[name] = clk;
      clocks[name] = clk;
    } else {
      const init = s0.init !== undefined ? parseStateVal(s0.init, `signal '${name}'.init`, [...sp, 'init'], err, okColour) : { state: '0' };
      const fill = s0.fill !== undefined ? (okColour(s0.fill) ? s0.fill : (err('bad-option', `signal '${name}': invalid fill colour`, [...sp, 'fill']), undefined)) : undefined;
      const stroke = s0.stroke !== undefined ? (okColour(s0.stroke) ? s0.stroke : (err('bad-option', `signal '${name}': invalid stroke colour`, [...sp, 'stroke']), undefined)) : undefined;
      signals[name] = { name, label, sub, kind: 'data', init, ...(fill && { fill }), ...(stroke && { stroke }), raw: s0 };
    }
  }

  // Validate grid option
  let gridNs = null, gridPhaseNs = 0;
  if (timeIn.grid !== undefined && timeIn.grid !== false) {
    if (typeof timeIn.grid === 'string' && Object.hasOwn(clocks, timeIn.grid)) {
      const gc = clocks[timeIn.grid];
      gridNs = gc.periodNs;
      gridPhaseNs = gc.phase * gc.periodNs;
    } else {
      const g = parseTimeVal(timeIn.grid, defUnit);
      if (g !== null && g > 0) gridNs = g;
      else err('bad-timing', `time.grid must be a clock signal name or positive duration, got ${JSON.stringify(timeIn.grid)}`, ['time', 'grid'], hint(String(timeIn.grid), Object.keys(clocks)));
    }
  }

  // Time expression parser with lazy dependency resolution across signals
  const resolvedEvents = new Map();
  const visiting = new Set();

  function parseOffset(term, path) {
    const s = term.trim();
    const mul = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*\*\s*([A-Za-z_][\w-]*)$/.exec(s)
      || /^([+-]?(?:\d+\.?\d*|\.\d+))\s+([A-Za-z_][\w-]*)$/.exec(s)
      || /^()(?:([A-Za-z_][\w-]*))$/.exec(s);
    if (mul) {
      const factor = mul[1] === '' ? 1 : Number(mul[1]), clkName = mul[2];
      if (Object.hasOwn(clocks, clkName)) return factor * clocks[clkName].periodNs;
      if (Object.hasOwn(signals, clkName)) { err('bad-timing', `'${clkName}' is not a clock signal (has no freq/period)`, path); return null; }
      const tv = parseTimeVal(s, defUnit);
      if (tv !== null) return tv;
      err('unknown-signal', `unknown clock '${clkName}' in offset '${s}'`, path, hint(clkName, Object.keys(clocks)));
      return null;
    }
    const tv = parseTimeVal(s, defUnit);
    if (tv !== null) return tv;
    err('bad-timing', `invalid time offset '${s}'`, path);
    return null;
  }

  function resolveTimeExpr(expr, path, returnRef = false) {
    const ret = (t, sigName = null) => (returnRef ? (t === null ? null : { t, sigName }) : t);
    if (typeof expr === 'number' && Number.isFinite(expr)) return ret(tStart + expr * UNIT_NS[defUnit]);
    if (typeof expr !== 'string') { err('bad-timing', `expected a time expression, got ${JSON.stringify(expr)}`, path); return null; }
    // Split trailing + / - offset outside [...] (keep e+ / e- scientific notation intact)
    const split = /^\s*((?:[^[\]+-]|\[[^\]]*\])+?)\s*([+-])\s*([^+-]+?)\s*$/.exec(expr);
    let baseStr = expr.trim(), offSign = 0, offStr = null;
    if (split && !/[0-9.]e$/i.test(split[1])) {
      baseStr = split[1];
      offSign = split[2] === '+' ? 1 : -1;
      offStr = split[3];
    }

    let refSig = null;
    let baseNs = parseTimeVal(baseStr, defUnit);
    if (baseNs !== null) {
      baseNs += tStart;
    } else {
      const em = /^([A-Za-z_][\w-]*)\.(rise|fall|change)(?:\[(-?\d+)\])?$/i.exec(baseStr);
      if (!em) {
        err('bad-timing', `invalid time expression '${expr}' (use e.g. '100ns', 'clk.rise[2]', or 'clk.fall[0] + 20ns')`, path);
        return null;
      }
      const [, sigName, edgeKindRaw, idxStr] = em;
      const edgeKind = edgeKindRaw.toLowerCase();
      let idx = idxStr !== undefined ? Number(idxStr) : 0;
      if (!Object.hasOwn(signals, sigName)) {
        err('unknown-signal', `unknown signal '${sigName}' in '${expr}'`, path, hint(sigName, sigNames));
        return null;
      }
      refSig = sigName;
      if (Object.hasOwn(clocks, sigName)) {
        if (idx < 0) {
          err('bad-timing', `clock '${sigName}' edge index cannot be negative (${idx})`, path);
          return null;
        }
        if (edgeKind === 'change') {
          const c = clocks[sigName];
          const e0 = clockEdgeAt(c, 'rise', 0), e1 = clockEdgeAt(c, 'fall', 0);
          const first = e0 <= e1 ? 'rise' : 'fall', second = first === 'rise' ? 'fall' : 'rise';
          baseNs = clockEdgeAt(c, idx % 2 === 0 ? first : second, Math.floor(idx / 2));
        } else {
          baseNs = clockEdgeAt(clocks[sigName], edgeKind, idx);
        }
      } else {
        const evs = resolveSignal(sigName);
        const matching = evs.filter((e) => (
          edgeKind === 'change' ? e.changed
            : edgeKind === 'rise' ? (e.prev !== '1' && e.val.state === '1')
              : (e.prev !== '0' && e.val.state === '0')
        ));
        if (idx < 0) idx = matching.length + idx;
        if (idx < 0 || idx >= matching.length) {
          err('bad-timing', `'${sigName}.${edgeKind}[${idxStr ?? 0}]' does not exist (signal has ${matching.length} matching edge(s))`, path);
          return null;
        }
        baseNs = matching[idx].t;
      }
    }

    if (offStr !== null) {
      const d = parseOffset(offStr, path);
      if (d === null) return null;
      baseNs += offSign * d;
    }
    return ret(baseNs, refSig);
  }

  function resolveSignal(name) {
    if (resolvedEvents.has(name)) return resolvedEvents.get(name);
    const sig = signals[name];
    if (!sig || sig.kind === 'clock') return [];
    if (visiting.has(name)) {
      err('timing-cycle', `cyclic timing reference involving signal '${name}'`, ['signals', name]);
      return [];
    }
    visiting.add(name);
    const sp = ['signals', name], s0 = sig.raw;
    const events = [];

    // 1. Synchronous sequence: clock + edge + start + bits/seq + end
    let seqClk = null;
    if (s0.clock !== undefined) {
      if (typeof s0.clock === 'string' && Object.hasOwn(clocks, s0.clock)) seqClk = clocks[s0.clock];
      else err('unknown-signal', `signal '${name}': clock '${s0.clock}' is not a declared clock signal`, [...sp, 'clock'], hint(String(s0.clock), Object.keys(clocks)));
    }
    let seqEdge = 'rise';
    if (s0.edge !== undefined) {
      if (EDGES.includes(s0.edge)) seqEdge = s0.edge;
      else err('bad-timing', `signal '${name}': edge must be 'rise' or 'fall'`, [...sp, 'edge'], { valid: EDGES });
    }

    if (s0.bits !== undefined || s0.seq !== undefined) {
      if (!seqClk) err('bad-timing', `signal '${name}': bits/seq requires 'clock: <clockName>'`, sp);
      else {
        const t0 = s0.start !== undefined ? resolveTimeExpr(s0.start, [...sp, 'start']) : clockEdgeAt(seqClk, seqEdge, 0);
        if (t0 !== null) {
          const items = s0.bits !== undefined
            ? (typeof s0.bits === 'string' ? [...s0.bits.replace(/[_\s]/g, '')] : (err('bad-timing', `signal '${name}': bits must be a string like '1100x'`, [...sp, 'bits']), []))
            : (Array.isArray(s0.seq) ? s0.seq : (err('bad-timing', `signal '${name}': seq must be a list`, [...sp, 'seq']), []));
          items.forEach((item, i) => {
            const val = parseStateVal(item, `signal '${name}' step ${i}`, [...sp, s0.bits !== undefined ? 'bits' : 'seq'], err, okColour);
            events.push({ t: t0 + i * seqClk.periodNs, val, path: [...sp, s0.bits !== undefined ? 'bits' : 'seq'] });
          });
          if (s0.end !== undefined) {
            const endVal = parseStateVal(s0.end, `signal '${name}'.end`, [...sp, 'end'], err, okColour);
            events.push({ t: t0 + items.length * seqClk.periodNs, val: endVal, path: [...sp, 'end'] });
          }
        }
      }
    }

    // 2. Explicit `at:` events (list of "timeExpr: val", {at, val|bus, ...}, or mapping)
    if (s0.at !== undefined) {
      const addEv = (tExpr, valRaw, p) => {
        const t = resolveTimeExpr(tExpr, p);
        if (t === null) return;
        const val = parseStateVal(valRaw, `signal '${name}'.at`, p, err, okColour);
        if (val.state === 'pulse') {
          if (!seqClk) { err('bad-timing', `signal '${name}': 'pulse' requires 'clock: <clockName>' on the signal`, p); return; }
          events.push({ t, val: { state: '1' }, path: p, explicit: true });
          events.push({ t: t + seqClk.periodNs, val: { state: '0' }, path: p, explicit: true });
        } else {
          events.push({ t, val, path: p, explicit: true });
        }
      };
      if (Array.isArray(s0.at)) {
        s0.at.forEach((entry, i) => {
          const ep = [...sp, 'at', i];
          if (typeof entry === 'string') {
            const idx = entry.lastIndexOf(':');
            if (idx < 0) { err('bad-timing', `signal '${name}': at entry must look like 'clk.fall[0]: 1'`, ep); return; }
            addEv(entry.slice(0, idx).trim(), entry.slice(idx + 1).trim(), ep);
          } else if (isObj(entry)) {
            const ks = Object.keys(entry);
            if (entry.at !== undefined) addEv(entry.at, entry.bus !== undefined ? entry : (entry.val ?? entry.value ?? entry.state ?? '1'), ep);
            else if (ks.length === 1) addEv(ks[0], entry[ks[0]], ep);
            else err('bad-structure', `signal '${name}': invalid at entry`, ep);
          } else {
            err('bad-structure', `signal '${name}': at entry must be a string or mapping`, ep);
          }
        });
      } else if (isObj(s0.at)) {
        for (const [tExpr, valRaw] of Object.entries(s0.at)) addEv(tExpr, valRaw, [...sp, 'at', tExpr]);
      } else {
        err('bad-structure', `signal '${name}': at must be a list or mapping`, [...sp, 'at']);
      }
    }

    events.sort((a, b) => a.t - b.t);
    for (let i = 1; i < events.length; i++) {
      if (Math.abs(events[i].t - events[i - 1].t) <= EPS && events[i].explicit && events[i - 1].explicit) {
        warn('duplicate-event', `signal '${name}': multiple events at the same time (${Math.round(events[i].t * 100) / 100}ns)`, events[i].path);
      }
    }
    let cur = sig.init.state;
    const annotated = [];
    for (const ev of events) {
      const prev = cur;
      const changed = ev.val.state !== prev || ev.val.state === 'bus';
      cur = ev.val.state;
      annotated.push({ ...ev, prev, changed });
    }
    visiting.delete(name);
    resolvedEvents.set(name, annotated);
    return annotated;
  }

  for (const name of sigNames) resolveSignal(name);

  // Parse vertical markers
  const mdefs = section('markers', Array.isArray, 'a list of vertical marker objects {at, label, pos?, from?, to?, color?}', []);
  const markers = [];
  mdefs.forEach((m0, i) => {
    const mp = ['markers', i];
    if (!isObj(m0)) { err('bad-structure', `marker #${i + 1} must be a mapping`, mp); return; }
    for (const k of Object.keys(m0)) {
      if (!MARKER_KEYS.includes(k)) warn('unknown-key', `marker #${i + 1}: unknown key '${k}'`, [...mp, k], { valid: MARKER_KEYS, suggestion: closest(k, MARKER_KEYS) });
    }
    if (m0.at === undefined) { err('bad-timing', `marker #${i + 1}: missing 'at'`, mp); return; }
    const t = resolveTimeExpr(m0.at, [...mp, 'at']);
    const label = m0.label !== undefined ? nl(String(m0.label)) : '';
    const pos = m0.pos ?? 'top';
    if (!MARKER_POS.includes(pos)) err('bad-option', `marker #${i + 1}: pos must be 'top' or 'bottom'`, [...mp, 'pos'], { valid: MARKER_POS });
    for (const endKey of ['from', 'to']) {
      if (m0[endKey] !== undefined && !Object.hasOwn(signals, m0[endKey])) {
        err('unknown-signal', `marker #${i + 1}: unknown signal '${m0[endKey]}'`, [...mp, endKey], hint(String(m0[endKey]), sigNames));
      }
    }
    let color = '#e69f00';
    if (m0.color !== undefined) {
      if (okColour(m0.color)) color = m0.color;
      else err('bad-option', `marker #${i + 1}: invalid color`, [...mp, 'color']);
    }
    let dash = '4 3';
    if (m0.dash !== undefined) {
      if (okDash(m0.dash)) dash = String(m0.dash);
      else err('bad-option', `marker #${i + 1}: invalid dash`, [...mp, 'dash']);
    }
    if (t !== null) markers.push({ t, label, pos, from: m0.from ?? null, to: m0.to ?? null, color, dash, path: mp });
  });

  // Parse horizontal interval spans
  const spDefs = section('spans', Array.isArray, 'a list of horizontal interval objects {from, to, label?, pos?, color?}', []);
  const spans = [];
  spDefs.forEach((s0, i) => {
    const mp = ['spans', i];
    if (!isObj(s0)) { err('bad-structure', `span #${i + 1} must be a mapping`, mp); return; }
    for (const k of Object.keys(s0)) {
      if (!SPAN_KEYS.includes(k)) warn('unknown-key', `span #${i + 1}: unknown key '${k}'`, [...mp, k], { valid: SPAN_KEYS, suggestion: closest(k, SPAN_KEYS) });
    }
    if (s0.from === undefined || s0.to === undefined) { err('bad-timing', `span #${i + 1}: requires both 'from' and 'to'`, mp); return; }
    const t0 = resolveTimeExpr(s0.from, [...mp, 'from']);
    const t1 = resolveTimeExpr(s0.to, [...mp, 'to']);
    const label = s0.label !== undefined ? nl(String(s0.label)) : '';
    const pos = s0.pos ?? 'top';
    if (!MARKER_POS.includes(pos) && !Object.hasOwn(signals, pos)) {
      err('bad-option', `span #${i + 1}: pos must be 'top', 'bottom', or a signal name`, [...mp, 'pos'], hint(String(pos), [...MARKER_POS, ...sigNames]));
    }
    let color = '#2563eb';
    if (s0.color !== undefined) {
      if (okColour(s0.color)) color = s0.color;
      else err('bad-option', `span #${i + 1}: invalid color`, [...mp, 'color']);
    }
    if (t0 !== null && t1 !== null) {
      const a = Math.min(t0, t1), b = Math.max(t0, t1);
      if (b - a <= EPS) warn('bad-timing', `span #${i + 1}: zero-width interval`, mp);
      spans.push({ t0: a, t1: b, label, pos, color, path: mp });
    }
  });

  // Parse causal transition arrows
  const arDefs = section('arrows', Array.isArray, 'a list of transition arrows {from, to, label?, color?, dash?}', []);
  const arrows = [];
  arDefs.forEach((a0, i) => {
    const ap = ['arrows', i];
    if (!isObj(a0)) { err('bad-structure', `arrow #${i + 1} must be a mapping`, ap); return; }
    for (const k of Object.keys(a0)) {
      if (!ARROW_KEYS.includes(k)) warn('unknown-key', `arrow #${i + 1}: unknown key '${k}'`, [...ap, k], { valid: ARROW_KEYS, suggestion: closest(k, ARROW_KEYS) });
    }
    if (a0.from === undefined || a0.to === undefined) { err('bad-timing', `arrow #${i + 1}: requires both 'from' and 'to'`, ap); return; }
    const r0 = resolveTimeExpr(a0.from, [...ap, 'from'], true);
    const r1 = resolveTimeExpr(a0.to, [...ap, 'to'], true);
    if (r0 && !r0.sigName) err('bad-timing', `arrow #${i + 1}: 'from' must reference a signal edge like 'clk.rise[0]'`, [...ap, 'from']);
    if (r1 && !r1.sigName) err('bad-timing', `arrow #${i + 1}: 'to' must reference a signal edge like 'data.change[0]'`, [...ap, 'to']);
    const label = a0.label !== undefined ? nl(String(a0.label)) : '';
    let color = '#0284c7';
    if (a0.color !== undefined) {
      if (okColour(a0.color)) color = a0.color;
      else err('bad-option', `arrow #${i + 1}: invalid color`, [...ap, 'color']);
    }
    let dash = null;
    if (a0.dash !== undefined) {
      if (okDash(a0.dash)) dash = String(a0.dash);
      else err('bad-option', `arrow #${i + 1}: invalid dash`, [...ap, 'dash']);
    }
    if (r0?.sigName && r1?.sigName) arrows.push({ t0: r0.t, fromSig: r0.sigName, t1: r1.t, toSig: r1.sigName, label, color, dash, path: ap });
  });

  // Infer duration if omitted
  if (durationNs === null) {
    let maxT = tStart;
    for (const evs of resolvedEvents.values()) for (const ev of evs) if (ev.t > maxT) maxT = ev.t;
    for (const m of markers) if (m.t > maxT) maxT = m.t;
    for (const sp of spans) if (sp.t1 > maxT) maxT = sp.t1;
    for (const ar of arrows) maxT = Math.max(maxT, ar.t0, ar.t1);
    const step = gridNs ?? Object.values(clocks)[0]?.periodNs ?? 100;
    durationNs = maxT > tStart + EPS ? Math.ceil((maxT - tStart) / step + 1) * step : 10 * step;
  }
  const tEnd = tStart + durationNs;

  // Out-of-range warnings
  const outOfRange = (t) => t < tStart - EPS || t > tEnd + EPS;
  for (const m of markers) if (outOfRange(m.t)) warn('timing-out-of-range', `marker '${m.label || 'unnamed'}' falls outside [${tStart}, ${tEnd}]ns`, m.path);
  for (const sp of spans) if (outOfRange(sp.t0) || outOfRange(sp.t1)) warn('timing-out-of-range', `span '${sp.label || 'unnamed'}' extends outside [${tStart}, ${tEnd}]ns`, sp.path);
  for (const ar of arrows) if (outOfRange(ar.t0) || outOfRange(ar.t1)) warn('timing-out-of-range', `arrow '${ar.label || 'unnamed'}' falls outside [${tStart}, ${tEnd}]ns`, ar.path);

  // Materialize segments for every signal over [tStart, tEnd]
  const signalRows = sigNames.map((name) => {
    const sig = signals[name];
    if (!sig) return null;
    if (sig.kind === 'clock') {
      const cycles = durationNs / sig.periodNs;
      if (cycles > MAX_CLOCK_CYCLES) {
        warn('dense-clock', `signal '${name}' has ~${Math.round(cycles)} cycles in window (capped to envelope above ${MAX_CLOCK_CYCLES} cycles)`, ['signals', name]);
        return { ...sig, dense: true, segments: [{ t0: tStart, t1: tEnd, state: 'x' }] };
      }
      return { ...sig, segments: clockSegments(sig, tStart, tEnd) };
    }
    const allEvs = resolvedEvents.get(name) ?? [];
    for (const e of allEvs) {
      if (e.explicit && outOfRange(e.t)) warn('timing-out-of-range', `signal '${name}': event at ${Math.round(e.t * 100) / 100}ns falls outside [${tStart}, ${tEnd}]ns`, e.path);
    }
    const evs = allEvs.filter((e) => e.t >= tStart - EPS && e.t <= tEnd + EPS);
    const segments = [];
    let cur = sig.init, curT = tStart;
    for (const ev of evs) {
      const t = Math.max(tStart, Math.min(tEnd, ev.t));
      if (t - curT > EPS) segments.push({ t0: curT, t1: t, ...cur });
      cur = ev.val;
      curT = t;
    }
    if (tEnd - curT > EPS || !segments.length) segments.push({ t0: curT, t1: tEnd, ...cur });
    return { name: sig.name, label: sig.label, sub: sig.sub, kind: sig.kind, ...(sig.fill && { fill: sig.fill }), ...(sig.stroke && { stroke: sig.stroke }), segments };
  }).filter(Boolean);

  return {
    time: { unit: defUnit, startNs: tStart, endNs: tEnd, durationNs, gridNs, gridPhaseNs, bands, lines, ticks, width: traceWidth },
    signals: signalRows,
    markers: markers.map(({ path: _p, ...m }) => m),
    spans: spans.map(({ path: _p, ...s }) => s),
    arrows: arrows.map(({ path: _p, ...a }) => a),
  };
}

/** Deterministic geometry layout for timing diagrams (no ELK/Graphviz needed). */
export function layoutTiming(model) {
  const { time, signals, markers, spans } = model.timing;
  const fs = Number(model.theme?.fontSize ?? 11);
  const labelSz = fs + 0.5, subSz = Math.max(8, fs - 2);
  let maxLabelW = 40;
  for (const s of signals) {
    const w = measure(s.label, labelSz) + (s.sub ? 4 + measure(`(${s.sub})`, subSz) : 0);
    if (w > maxLabelW) maxLabelW = w;
  }

  let minPeriodNs = Infinity;
  for (const s of signals) if (s.kind === 'clock' && !s.dense && s.periodNs < minPeriodNs) minPeriodNs = s.periodNs;
  const minTraceW = Number.isFinite(minPeriodNs) ? Math.min(1800, Math.max(680, (time.durationNs / minPeriodNs) * 10)) : 680;
  const traceW = time.width ?? minTraceW;
  const traceX = maxLabelW + 18;
  const rowH = 18, rowPitch = 28;
  const hasTopMarker = markers.some((m) => m.pos === 'top' && m.label);
  const hasTopSpan = spans.some((s) => s.pos === 'top');
  const topY = (hasTopMarker ? 24 : 6) + (hasTopSpan ? 22 : 0);
  const rows = signals.map((s, i) => {
    const y = topY + i * rowPitch;
    return { id: s.name, signal: s, x: traceX, y, width: traceW, height: rowH, yTop: y, yMid: y + rowH / 2, yBot: y + rowH };
  });
  const botY = rows.length ? rows.at(-1).yBot : topY + rowH;
  const children = rows.map((r) => ({ id: r.id, x: 0, y: r.y, width: Math.max(0, traceX - 6), height: rowH }));
  return { id: 'root', mode: 'timing', children, groups: [], edges: [], rows, traceX, traceW, topY, botY, hasTopMarker, hasTopSpan, labelSz, subSz, warnings: [] };
}

function bandColour(t) {
  if (t.bg === '#1e1e1e') return '#282828';
  if (t.bg === '#15407a') return '#1c4d8d';
  return '#f0f0f0';
}

function unknownFill(t) {
  if (t.bg === '#1e1e1e') return '#444444';
  if (t.bg === '#15407a') return '#2a5fa3';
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
  const { rows, traceX, traceW, topY, botY, hasTopMarker, labelSz, subSz } = g;
  const xOf = (tNs) => traceX + ((tNs - time.startNs) / time.durationNs) * traceW;
  const rowByName = new Map(rows.map((r) => [r.id, r]));

  let body = '';

  // 1. Alternating background bands & vertical grid lines
  if (time.gridNs && rows.length && (time.bands || time.lines)) {
    const step = time.gridNs;
    const kMin = Math.floor((0 - time.gridPhaseNs / step) - 1);
    const kMax = Math.ceil((time.durationNs - time.gridPhaseNs) / step + 1);
    const fill = bandColour(t);
    let bandsSvg = '', linesSvg = '';
    for (let k = kMin; k <= kMax; k++) {
      const t0 = time.startNs + time.gridPhaseNs + k * step;
      const t1 = time.startNs + time.gridPhaseNs + (k + 1) * step;
      if (time.lines && t0 >= time.startNs - EPS && t0 <= time.endNs + EPS) {
        const lx = xOf(t0);
        linesSvg += S`<line x1="${lx}" y1="${topY - 6}" x2="${lx}" y2="${botY + 6}" stroke="${t.muted}" stroke-width="0.6" stroke-dasharray="2 3" opacity="0.5"/>`;
      }
      if (time.bands && Math.abs(k % 2) === 1) {
        const c0 = Math.max(time.startNs, t0), c1 = Math.min(time.endNs, t1);
        if (c1 - c0 > EPS) {
          const x0 = xOf(c0), w = xOf(c1) - x0;
          bandsSvg += S`<rect x="${x0}" y="${topY - 6}" width="${w}" height="${botY - topY + 12}" fill="${fill}"/>`;
        }
      }
    }
    if (bandsSvg) body += `<g class="rtldraw-timing-bands">${bandsSvg}</g>`;
    if (linesSvg) body += `<g class="rtldraw-timing-grid">${linesSvg}</g>`;
  }

  // Optional time ruler ticks (below botY)
  const hasTicks = Boolean(time.ticks && time.gridNs && rows.length);
  const tickClearY = hasTicks ? botY + 24 : botY + 6;
  if (hasTicks) {
    const step = time.gridNs;
    const kMin = Math.ceil((0 - time.gridPhaseNs / step) - 1e-9);
    const kMax = Math.floor((time.durationNs - time.gridPhaseNs) / step + 1e-9);
    let tickSvg = '';
    for (let k = kMin; k <= kMax; k++) {
      const tNs = time.startNs + time.gridPhaseNs + k * step;
      if (tNs < time.startNs - EPS || tNs > time.endNs + EPS) continue;
      const tx = xOf(tNs);
      const lbl = formatTick(tNs, time.unit);
      const lw = measure(lbl, subSz);
      const ty = botY + 20;
      tickSvg += S`<line x1="${tx}" y1="${botY + 6}" x2="${tx}" y2="${botY + 10}" stroke="${t.muted}" stroke-width="1"/>`;
      tickSvg += text(tx, ty, lbl, { a: 'middle', sz: subSz });
      info.labels.push({ x0: tx - lw / 2, x1: tx + lw / 2, y0: ty - subSz, y1: ty + subSz * 0.3 });
    }
    body += `<g class="rtldraw-timing-ticks">${tickSvg}</g>`;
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
      const lw = measure(sig.label, labelSz) + 4 + measure(subText, subSz);
      ext(labelX - lw, labelY - labelSz);
      lblSvg = S`<text x="${labelX}" y="${labelY}" font-size="${labelSz}" text-anchor="end" fill="${t.text}">${esc(sig.label)}`
        + S`<tspan dx="4" font-size="${subSz}" fill="${t.muted}">${esc(subText)}</tspan></text>`;
    } else {
      lblSvg = text(labelX, labelY, sig.label, { a: 'end', sz: labelSz });
    }

    let waveSvg = S`<line x1="${traceX}" y1="${row.yBot}" x2="${traceX + traceW}" y2="${row.yBot}" stroke="${t.muted}" stroke-width="0.7" stroke-dasharray="1 2.5" opacity="0.55"/>`;

    const segs = sig.segments;
    const stroke = sig.stroke ?? t.stroke;
    let dLine = '';
    const flushLine = () => { if (dLine) { waveSvg += `<path d="${dLine}" fill="none" stroke="${stroke}" stroke-width="${strokeW}"/>`; dLine = ''; } };
    const levelY = (st) => (st === '1' ? row.yTop : st === 'z' ? row.yMid : row.yBot);

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const x0 = xOf(seg.t0), x1 = xOf(seg.t1), w = x1 - x0;
      if (seg.t1 <= seg.t0 + EPS) continue;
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
        if (prev && (prev.state === '0' || prev.state === '1')) {
          waveSvg += S`<line x1="${x0}" y1="${levelY(prev.state)}" x2="${x0}" y2="${row.yMid}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
        } else if (prev?.state === 'x') {
          waveSvg += S`<line x1="${x0}" y1="${row.yTop}" x2="${x0}" y2="${row.yBot}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
        }
        waveSvg += S`<line x1="${x0}" y1="${row.yMid}" x2="${x1}" y2="${row.yMid}" stroke="${t.muted}" stroke-width="${strokeW}" stroke-dasharray="4 3"/>`;
      } else if (seg.state === 'bus') {
        flushLine();
        if (prev && (prev.state === '0' || prev.state === '1')) {
          waveSvg += S`<line x1="${x0}" y1="${levelY(prev.state)}" x2="${x0}" y2="${row.yMid}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
        } else if (prev?.state === 'x') {
          waveSvg += S`<line x1="${x0}" y1="${row.yTop}" x2="${x0}" y2="${row.yBot}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
        }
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
          }
        }
      }
    }
    flushLine();

    body += el('signal', sig.name, lblSvg + waveSvg, sig.sub ? `${sig.label} (${sig.sub})` : sig.label);
  }

  // 3. Vertical dashed markers (MSB / LSB / etc.)
  const hasBotMarker = markers.some((m) => m.pos === 'bottom' && m.label);
  const botMarkerY = tickClearY + 8;
  markers.forEach((m, i) => {
    if (m.t < time.startNs - EPS || m.t > time.endNs + EPS) return;
    const mx = xOf(m.t);
    const fromRow = m.from ? rowByName.get(m.from) : null;
    const toRow = m.to ? rowByName.get(m.to) : null;
    const isTop = m.pos === 'top';
    const y0 = fromRow ? fromRow.yTop - 4 : (isTop ? topY - 12 : topY - 4);
    const y1 = toRow ? toRow.yBot + 6 : (isTop ? botY + 6 : botMarkerY);
    ext(mx, y0); ext(mx, y1);
    let mSvg = S`<line x1="${mx}" y1="${y0}" x2="${mx}" y2="${y1}" stroke="${esc(m.color)}" stroke-width="1.2" stroke-dasharray="${esc(m.dash)}"/>`;
    if (m.label) {
      const msz = Math.max(9, labelSz - 0.5);
      const mw = measure(m.label, msz), mh = extraH(m.label, msz);
      const ly = isTop ? y0 - 5 - mh / 2 : y1 + msz + 3 + mh / 2;
      mSvg += text(mx, ly, m.label, { a: 'middle', sz: msz });
      info.labels.push({ x0: mx - mw / 2, x1: mx + mw / 2, y0: ly - msz - mh / 2, y1: ly + msz * 0.3 + mh / 2 });
    }
    body += `<g id="${idOf('marker', `${i}-${m.label || 'm'}`)}" class="rtldraw-marker">${mSvg}</g>`;
  });

  // 4. Horizontal interval spans (<--- label --->)
  spans.forEach((sp, i) => {
    if (sp.t1 < time.startNs - EPS || sp.t0 > time.endNs + EPS) return;
    const x0 = xOf(Math.max(time.startNs, sp.t0)), x1 = xOf(Math.min(time.endNs, sp.t1));
    if (x1 - x0 <= 2) return;
    const row = rowByName.get(sp.pos);
    const sy = row ? row.yTop - 5 : sp.pos === 'top' ? (hasTopMarker ? topY - 30 : topY - 14) : (hasBotMarker ? botMarkerY + 24 : tickClearY + 10);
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
    body += `<g id="${idOf('span', `${i}-${sp.label || 's'}`)}" class="rtldraw-span">${sSvg}</g>`;
  });

  // 5. Causal transition arrows between signal edges
  arrows.forEach((ar, i) => {
    const r0 = rowByName.get(ar.fromSig), r1 = rowByName.get(ar.toSig);
    if (!r0 || !r1) return;
    const x0 = xOf(ar.t0), y0 = r0.yMid;
    const x1 = xOf(ar.t1), y1 = r1.yMid;
    const col = esc(ar.color), mid = arrowMarker(col);
    const dx = x1 - x0, curve = Math.max(14, Math.min(36, Math.abs(dx) * 0.35));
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
    body += `<g id="${idOf('arrow', `${i}-${ar.label || 'a'}`)}" class="rtldraw-arrow">${aSvg}</g>`;
  });

  return cx.finish(body, g, opts, 'rtldraw timing diagram');
}
