// Timing diagram parser, time/freq helpers, clock segment expansion, and validation.
import { TIME_KEYS, SIGNAL_KEYS, MARKER_KEYS, SPAN_KEYS, ARROW_KEYS, TIME_UNITS, isObj, badName, BAD_NAME_HINT, closest } from './grammar.mjs';

export const UNIT_NS = { ps: 1e-3, ns: 1, us: 1e3, ms: 1e6, s: 1e9 };
const FREQ_HZ = { hz: 1, khz: 1e3, mhz: 1e6, ghz: 1e9 };
const FREQ_LABEL = { hz: 'Hz', khz: 'kHz', mhz: 'MHz', ghz: 'GHz' };
const MARKER_POS = ['top', 'bottom'];
const EDGES = ['rise', 'fall'];
export const MAX_CLOCK_CYCLES = 2000;
const MAX_TOTAL_CLOCK_SEGMENTS = 16000;
const CYCLE_TOL = 1e-9;
export const timeEps = (a, b = a) => Math.max(1e-15, 4 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)));
export const normPhase = (p) => { const m = ((p % 1) + 1) % 1; return m >= 1 - 1e-12 ? 0 : m; };

export function parseTimeVal(v, defaultUnit = 'ns') {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const out = v * UNIT_NS[defaultUnit];
    return Number.isFinite(out) ? out : null;
  }
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:\s*(ps|ns|us|ms|s))?$/i.exec(s);
  if (!m) return null;
  const num = Number(m[1]), u = (m[2] ?? defaultUnit).toLowerCase();
  if (!Number.isFinite(num) || !Object.hasOwn(UNIT_NS, u)) return null;
  const out = num * UNIT_NS[u];
  return Number.isFinite(out) ? out : null;
}

export function parseFreqVal(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = /^(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?\s*(hz|khz|mhz|ghz)$/i.exec(s);
  if (!m) return null;
  const num = Number(m[1] + (m[2] ? `e${m[2]}` : '')), u = m[3].toLowerCase();
  const hz = num * FREQ_HZ[u];
  if (!(hz > 0) || !Number.isFinite(hz)) return null;
  const periodNs = 1e9 / hz;
  if (!(periodNs > 0) || !Number.isFinite(periodNs)) return null;
  return { periodNs, label: `${m[1]}${m[2] ? `e${m[2]}` : ''} ${FREQ_LABEL[u]}` };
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

export function clockSegments(clk, startNs, endNs, maxSegs = Infinity) {
  const segs = [], edges = [];
  const kMin = Math.floor((startNs - clk.startNs) / clk.periodNs - clk.phase) - 1;
  const kMax = Math.ceil((endNs - clk.startNs) / clk.periodNs - clk.phase) + 1;
  const maxIter = MAX_CLOCK_CYCLES + 4;
  for (let k = kMin, iter = 0; k <= kMax && iter <= maxIter; k++, iter++) {
    const tr = clk.startNs + (k + clk.phase) * clk.periodNs;
    const tf = clk.startNs + (k + clk.phase + clk.duty) * clk.periodNs;
    if (tr > startNs + timeEps(startNs, tr) && tr < endNs - timeEps(endNs, tr)) edges.push(tr);
    if (tf > startNs + timeEps(startNs, tf) && tf < endNs - timeEps(endNs, tf)) edges.push(tf);
  }
  edges.sort((a, b) => a - b);
  let prev = startNs;
  let state = clockStateAt(clk, startNs + Math.min(timeEps(startNs, endNs), (endNs - startNs) * 0.01));
  for (const t of edges) {
    if (t - prev > timeEps(prev, t)) {
      if (segs.length >= maxSegs) return null;
      segs.push({ t0: prev, t1: t, state });
    }
    state = state === '1' ? '0' : '1';
    prev = t;
  }
  if (endNs - prev > timeEps(prev, endNs) || !segs.length) {
    if (segs.length >= maxSegs) return null;
    segs.push({ t0: prev, t1: Math.max(prev, endNs), state });
  }
  return segs;
}


export function parseTiming(root, { section, err, warn, hint, okColour, okDash, nl }) {
  const optColour = (v, dflt, who, path) => (v === undefined ? dflt : okColour(v) ? v : (err('bad-option', `${who}: invalid colour`, path), dflt));
  const optDash = (v, dflt, who, path) => (v === undefined ? dflt : okDash(v) ? String(v) : (err('bad-option', `${who}: invalid dash`, path), dflt));
  const checkKeys = (obj, valid, who, basePath) => {
    for (const k of Object.keys(obj)) {
      if (!valid.includes(k)) warn('unknown-key', `${who}: unknown key '${k}'`, [...basePath, k], { valid, suggestion: closest(k, valid) });
    }
  };

  const timeIn = section('time', isObj, 'a mapping like {unit: ns, duration: 1800ns, grid: 100ns}', {});
  checkKeys(timeIn, TIME_KEYS, 'time', ['time']);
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
  const boolOpt = (k, dflt) => {
    if (timeIn[k] === undefined) return dflt;
    if (typeof timeIn[k] === 'boolean') return timeIn[k];
    err('bad-timing', `time.${k} must be true or false`, ['time', k]);
    return dflt;
  };
  const bands = boolOpt('bands', true), lines = boolOpt('lines', false);
  let ticks = false;
  if (timeIn.ticks !== undefined) {
    if (typeof timeIn.ticks === 'boolean' || timeIn.ticks === 'cycles') ticks = timeIn.ticks;
    else err('bad-timing', "time.ticks must be true, false, or 'cycles'", ['time', 'ticks'], { valid: [true, false, 'cycles'] });
  }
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
      signals[name] = { name, label: name, sub: null, kind: 'data', init: { state: '0' }, raw: {} };
      continue;
    }
    if (!isObj(s0)) { err('bad-structure', `signal '${name}' must be a mapping`, sp); continue; }
    checkKeys(s0, SIGNAL_KEYS, `signal '${name}'`, sp);
    const label = s0.label !== undefined ? (typeof s0.label === 'string' ? nl(s0.label) : (err('bad-option', `signal '${name}': label must be a string`, [...sp, 'label']), name)) : name;
    const isClock = s0.freq !== undefined || s0.period !== undefined;
    let sub = null;
    if (s0.sub !== undefined && s0.sub !== false) {
      if (typeof s0.sub === 'string' || typeof s0.sub === 'number') sub = String(s0.sub);
      else err('bad-option', `signal '${name}': sub must be a string, number, or false`, [...sp, 'sub']);
    }

    const fill = optColour(s0.fill, undefined, `signal '${name}'`, [...sp, 'fill']);
    const stroke = optColour(s0.stroke, undefined, `signal '${name}'`, [...sp, 'stroke']);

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
        else warn('ignored-option', `signal '${name}': both freq and period specified; using freq`, [...sp, 'period']);
      }
      let duty = 0.5;
      if (s0.duty !== undefined) {
        if (typeof s0.duty === 'number' && Number.isFinite(s0.duty) && s0.duty > 0 && s0.duty < 1) duty = s0.duty;
        else err('bad-timing', `signal '${name}': duty must be between 0 and 1`, [...sp, 'duty']);
      }
      let phase = 0;
      if (s0.phase !== undefined) {
        if (typeof s0.phase === 'number' && Number.isFinite(s0.phase)) phase = normPhase(s0.phase);
        else {
          const pNs = parseTimeVal(s0.phase, defUnit);
          if (pNs !== null && periodNs && Number.isFinite(pNs / periodNs)) phase = normPhase(pNs / periodNs);
          else err('bad-timing', `signal '${name}': phase must be a cycle fraction (e.g. -0.25) or time (e.g. -20ns)`, [...sp, 'phase']);
        }
      }
      const invert = s0.invert === true;
      if (s0.invert !== undefined && typeof s0.invert !== 'boolean') err('bad-option', `signal '${name}': invert must be true or false`, [...sp, 'invert']);
      if (sub === null && s0.sub !== false && autoSub) sub = autoSub;
      const clk = { name, label, sub, kind: 'clock', periodNs: periodNs ?? 100, phase, duty, invert, startNs: 0, ...(fill && { fill }), ...(stroke && { stroke }) };
      signals[name] = clk;
      clocks[name] = clk;
    } else {
      const init = s0.init !== undefined ? parseStateVal(s0.init, `signal '${name}'.init`, [...sp, 'init'], err, okColour) : { state: '0' };
      signals[name] = { name, label, sub, kind: 'data', init, ...(fill && { fill }), ...(stroke && { stroke }), raw: s0 };
    }
  }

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

  const resolvedEvents = new Map();
  const visiting = new Set();

  function parseOffset(term, path) {
    const s = term.trim();
    const tvFirst = parseTimeVal(s, defUnit);
    if (tvFirst !== null) return tvFirst;
    const mul = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*\*\s*([^\s.,:[\]\\]+)$/i.exec(s)
      || /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s+([^\s.,:[\]\\]+)$/i.exec(s)
      || /^()([^\s.,:[\]\\]+)$/.exec(s);
    if (mul) {
      const factor = mul[1] === '' ? 1 : Number(mul[1]), clkName = mul[2];
      if (Object.hasOwn(clocks, clkName)) return factor * clocks[clkName].periodNs;
      if (Object.hasOwn(signals, clkName)) { err('bad-timing', `'${clkName}' is not a clock signal (has no freq/period)`, path); return null; }
      err('unknown-signal', `unknown clock '${clkName}' in offset '${s}'`, path, hint(clkName, Object.keys(clocks)));
      return null;
    }
    err('bad-timing', `invalid time offset '${s}'`, path);
    return null;
  }

  function resolveTimeExpr(expr, path, returnRef = false) {
    const ret = (t, sigName = null, exact = false) => (returnRef ? (t === null ? null : { t, sigName, exact }) : t);
    if (typeof expr === 'number' && Number.isFinite(expr)) return ret(expr * UNIT_NS[defUnit], null, true);
    if (typeof expr !== 'string') { err('bad-timing', `expected a time expression, got ${JSON.stringify(expr)}`, path); return null; }
    const trimmed = expr.trim();
    if (/[\r\n]/.test(trimmed)) {
      err('bad-timing', `invalid time expression '${expr}' (use e.g. '100ns', 'clk.rise[2]', or 'clk.fall[0] + 20ns')`, path);
      return null;
    }
    let refSig = null, baseNs = null, offSign = 0, offStr = null, exact = false;

    // Match signal-edge base first so hyphenated ('cs-n') and negated ('/CS') names stay intact.
    const em = /^([^\s.,:[\]\\]+)\.(rise|fall|change)(?:\[(-?\d+)\])?(?:\s*([+-])\s*(\S.*))?$/i.exec(trimmed);
    if (em) {
      const [, sigName, edgeKindRaw, idxStr, sign, rest] = em;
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
      if (sign) { offSign = sign === '+' ? 1 : -1; offStr = rest; }
    } else {
      const tm = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:\s*(?:ps|ns|us|ms|s))?)(?:\s*([+-])\s*(\S.*))?$/i.exec(trimmed);
      if (tm) {
        const tv = parseTimeVal(tm[1], defUnit);
        if (tv !== null) {
          baseNs = tv;
          if (tm[2]) { offSign = tm[2] === '+' ? 1 : -1; offStr = tm[3]; }
          else exact = true;
        }
      }
      if (baseNs === null) {
        err('bad-timing', `invalid time expression '${expr}' (use e.g. '100ns', 'clk.rise[2]', or 'clk.fall[0] + 20ns')`, path);
        return null;
      }
    }

    if (offStr !== null) {
      const d = parseOffset(offStr, path);
      if (d === null) return null;
      baseNs += offSign * d;
    }
    return ret(baseNs, refSig, exact);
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

    if (s0.at !== undefined) {
      const addEv = (tExpr, valRaw, p) => {
        const res = resolveTimeExpr(tExpr, p, true);
        if (!res) return;
        const { t, exact } = res;
        const val = parseStateVal(valRaw, `signal '${name}'.at`, p, err, okColour);
        if (val.state === 'pulse') {
          if (!seqClk) { err('bad-timing', `signal '${name}': 'pulse' requires 'clock: <clockName>' on the signal`, p); return; }
          const active = sig.init.state === '1' ? '0' : '1', idle = sig.init.state === '1' ? '1' : '0';
          events.push({ t, val: { state: active }, path: p, explicit: true, exact });
          events.push({ t: t + seqClk.periodNs, val: { state: idle }, path: p, explicit: true, exact: false });
        } else {
          events.push({ t, val, path: p, explicit: true, exact });
        }
      };
      if (Array.isArray(s0.at)) {
        s0.at.forEach((entry, i) => {
          const ep = [...sp, 'at', i];
          if (typeof entry === 'string') {
            const idx = entry.indexOf(':');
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
      const dupTol = events[i].exact && events[i - 1].exact ? 0 : timeEps(events[i].t, events[i - 1].t);
      if (Math.abs(events[i].t - events[i - 1].t) <= dupTol && events[i].explicit && events[i - 1].explicit) {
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

  const mdefs = section('markers', Array.isArray, 'a list of vertical marker objects {at, label, pos?, from?, to?, color?}', []);
  const markers = [];
  mdefs.forEach((m0, i) => {
    const mp = ['markers', i];
    if (!isObj(m0)) { err('bad-structure', `marker #${i + 1} must be a mapping`, mp); return; }
    checkKeys(m0, MARKER_KEYS, `marker #${i + 1}`, mp);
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
    const color = optColour(m0.color, '#e69f00', `marker #${i + 1}`, [...mp, 'color']);
    const dash = optDash(m0.dash, '4 3', `marker #${i + 1}`, [...mp, 'dash']);
    if (t !== null) markers.push({ t, label, pos, from: m0.from ?? null, to: m0.to ?? null, color, dash, path: mp });
  });

  const spDefs = section('spans', Array.isArray, 'a list of horizontal interval objects {from, to, label?, pos?, color?}', []);
  const spans = [];
  spDefs.forEach((s0, i) => {
    const mp = ['spans', i];
    if (!isObj(s0)) { err('bad-structure', `span #${i + 1} must be a mapping`, mp); return; }
    checkKeys(s0, SPAN_KEYS, `span #${i + 1}`, mp);
    if (s0.from === undefined || s0.to === undefined) { err('bad-timing', `span #${i + 1}: requires both 'from' and 'to'`, mp); return; }
    const t0 = resolveTimeExpr(s0.from, [...mp, 'from']);
    const t1 = resolveTimeExpr(s0.to, [...mp, 'to']);
    const label = s0.label !== undefined ? nl(String(s0.label)) : '';
    const pos = s0.pos ?? 'top';
    if (!MARKER_POS.includes(pos) && !Object.hasOwn(signals, pos)) {
      err('bad-option', `span #${i + 1}: pos must be 'top', 'bottom', or a signal name`, [...mp, 'pos'], hint(String(pos), [...MARKER_POS, ...sigNames]));
    }
    const color = optColour(s0.color, '#2563eb', `span #${i + 1}`, [...mp, 'color']);
    const fill = optColour(s0.fill, null, `span #${i + 1}`, [...mp, 'fill']);
    if (t0 !== null && t1 !== null) {
      const a = Math.min(t0, t1), b = Math.max(t0, t1);
      if (b - a <= timeEps(a, b)) warn('bad-timing', `span #${i + 1}: zero-width interval`, mp);
      spans.push({ t0: a, t1: b, label, pos, color, ...(fill && { fill }), path: mp });
    }
  });

  const arDefs = section('arrows', Array.isArray, 'a list of transition arrows {from, to, label?, color?, dash?}', []);
  const arrows = [];
  arDefs.forEach((a0, i) => {
    const ap = ['arrows', i];
    if (!isObj(a0)) { err('bad-structure', `arrow #${i + 1} must be a mapping`, ap); return; }
    checkKeys(a0, ARROW_KEYS, `arrow #${i + 1}`, ap);
    if (a0.from === undefined || a0.to === undefined) { err('bad-timing', `arrow #${i + 1}: requires both 'from' and 'to'`, ap); return; }
    const r0 = resolveTimeExpr(a0.from, [...ap, 'from'], true);
    const r1 = resolveTimeExpr(a0.to, [...ap, 'to'], true);
    if (r0 && !r0.sigName) err('bad-timing', `arrow #${i + 1}: 'from' must reference a signal edge like 'clk.rise[0]'`, [...ap, 'from']);
    if (r1 && !r1.sigName) err('bad-timing', `arrow #${i + 1}: 'to' must reference a signal edge like 'data.change[0]'`, [...ap, 'to']);
    const label = a0.label !== undefined ? nl(String(a0.label)) : '';
    const color = optColour(a0.color, '#0284c7', `arrow #${i + 1}`, [...ap, 'color']);
    const dash = optDash(a0.dash, null, `arrow #${i + 1}`, [...ap, 'dash']);
    if (r0?.sigName && r1?.sigName) arrows.push({ t0: r0.t, fromSig: r0.sigName, t1: r1.t, toSig: r1.sigName, label, color, dash, path: ap });
  });

  if (durationNs === null) {
    let maxT = 0;
    for (const evs of resolvedEvents.values()) for (const ev of evs) if (ev.t > maxT) maxT = ev.t;
    for (const m of markers) if (m.t > maxT) maxT = m.t;
    for (const sp of spans) if (sp.t1 > maxT) maxT = sp.t1;
    for (const ar of arrows) maxT = Math.max(maxT, ar.t0, ar.t1);
    const step = gridNs ?? Object.values(clocks)[0]?.periodNs ?? 100;
    durationNs = maxT > timeEps(0, maxT) ? Math.ceil(maxT / step + 1) * step : 10 * step;
  }
  let tEnd = tStart + durationNs;
  if (!Number.isFinite(durationNs) || !Number.isFinite(tEnd)) {
    err('bad-timing', 'time window overflows finite range', ['time']);
    durationNs = 1000;
    tEnd = tStart + durationNs;
  }
  if (gridNs !== null && !(durationNs / gridNs <= MAX_CLOCK_CYCLES + CYCLE_TOL)) {
    warn('dense-grid', `time.grid has ~${Math.round(durationNs / gridNs)} steps in window (omitted above ${MAX_CLOCK_CYCLES})`, ['time', 'grid']);
    gridNs = null;
  }

  const outOfRange = (t) => t < -timeEps(0, t) || t > durationNs + timeEps(durationNs, t);
  for (const m of markers) if (outOfRange(m.t)) warn('timing-out-of-range', `marker '${m.label || 'unnamed'}' falls outside [${tStart}, ${tEnd}]ns`, m.path);
  for (const sp of spans) if (outOfRange(sp.t0) || outOfRange(sp.t1)) warn('timing-out-of-range', `span '${sp.label || 'unnamed'}' extends outside [${tStart}, ${tEnd}]ns`, sp.path);
  for (const ar of arrows) if (outOfRange(ar.t0) || outOfRange(ar.t1)) warn('timing-out-of-range', `arrow '${ar.label || 'unnamed'}' falls outside [${tStart}, ${tEnd}]ns`, ar.path);

  let totalClockSegs = 0;
  let clockBudgetWarned = false;
  const signalRows = sigNames.map((name) => {
    const sig = signals[name];
    if (!sig) return null;
    if (sig.kind === 'clock') {
      const cycles = durationNs / sig.periodNs;
      if (!(cycles <= MAX_CLOCK_CYCLES + CYCLE_TOL)) {
        warn('dense-clock', `signal '${name}' has ~${Math.round(cycles)} cycles in window (capped to envelope above ${MAX_CLOCK_CYCLES} cycles)`, ['signals', name]);
        return { ...sig, dense: true, segments: [{ t0: tStart, t1: tEnd, r0: 0, r1: durationNs, state: 'x' }] };
      }
      const remaining = MAX_TOTAL_CLOCK_SEGMENTS - totalClockSegs;
      const minSegs = Math.max(1, Math.floor(cycles) * 2 - 1);
      const rawSegs = remaining < minSegs ? null : clockSegments(sig, 0, durationNs, remaining);
      if (!rawSegs) {
        if (!clockBudgetWarned) {
          clockBudgetWarned = true;
          warn('dense-clock', `diagram exceeds ${MAX_TOTAL_CLOCK_SEGMENTS} clock segments; remaining dense clocks collapsed to envelope`, ['signals', name]);
        }
        return { ...sig, dense: true, segments: [{ t0: tStart, t1: tEnd, r0: 0, r1: durationNs, state: 'x' }] };
      }
      const segs = rawSegs.map((s) => ({ ...s, r0: s.t0, r1: s.t1, t0: tStart + s.t0, t1: tStart + s.t1 }));
      totalClockSegs += segs.length;
      return { ...sig, segments: segs };
    }
    const allEvs = resolvedEvents.get(name) ?? [];
    for (const e of allEvs) {
      if (e.explicit && outOfRange(e.t)) warn('timing-out-of-range', `signal '${name}': event at ${Math.round((tStart + e.t) * 100) / 100}ns falls outside [${tStart}, ${tEnd}]ns`, e.path);
    }
    const segments = [];
    let cur = sig.init, curT = 0, curExact = true;
    for (const ev of allEvs) {
      if (ev.t < -timeEps(0, ev.t)) { cur = ev.val; continue; }
      if (ev.t > durationNs + timeEps(durationNs, ev.t)) break;
      const t = Math.max(0, Math.min(durationNs, ev.t));
      const segTol = ev.exact && curExact ? 0 : timeEps(curT, t);
      if (t - curT > segTol) segments.push({ t0: tStart + curT, t1: tStart + t, r0: curT, r1: t, ...cur });
      cur = ev.val;
      curT = t;
      curExact = !!ev.exact;
    }
    const endTol = curExact ? 0 : timeEps(curT, durationNs);
    if (durationNs - curT > endTol || !segments.length) {
      segments.push({ t0: tStart + curT, t1: tEnd, r0: curT, r1: durationNs, ...cur });
    }
    return { name: sig.name, label: sig.label, sub: sig.sub, kind: sig.kind, ...(sig.fill && { fill: sig.fill }), ...(sig.stroke && { stroke: sig.stroke }), segments };
  }).filter(Boolean);

  return {
    time: { unit: defUnit, startNs: tStart, endNs: tEnd, durationNs, gridNs, gridPhaseNs, bands, lines, ticks, width: traceWidth },
    signals: signalRows,
    markers: markers.map(({ path: _p, t: r, ...m }) => ({ ...m, r, t: tStart + r })),
    spans: spans.map(({ path: _p, t0: r0, t1: r1, ...s }) => ({ ...s, r0, r1, t0: tStart + r0, t1: tStart + r1 })),
    arrows: arrows.map(({ path: _p, t0: r0, t1: r1, ...a }) => ({ ...a, r0, r1, t0: tStart + r0, t1: tStart + r1 })),
  };
}

