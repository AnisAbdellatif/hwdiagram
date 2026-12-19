// Timing diagram parser, timeline resolver, layout, and SVG renderer.
import { TIME_KEYS, SIGNAL_KEYS, MARKER_KEYS, SPAN_KEYS, ARROW_KEYS, TIME_UNITS, isObj, badName, BAD_NAME_HINT, closest } from './grammar.mjs';
import { measure, extraH } from './measure.mjs';
import { svgContext, idOf, labelText } from './svg.mjs';

const UNIT_NS = { ps: 1e-3, ns: 1, us: 1e3, ms: 1e6, s: 1e9 };
const FREQ_HZ = { hz: 1, khz: 1e3, mhz: 1e6, ghz: 1e9 };
const FREQ_LABEL = { hz: 'Hz', khz: 'kHz', mhz: 'MHz', ghz: 'GHz' };
const MARKER_POS = ['top', 'bottom'];
const EDGES = ['rise', 'fall'];
const MAX_CLOCK_CYCLES = 2000;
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

/** Greedy horizontal lane packing so adjacent labels/spans never overlap. */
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

/** Parse and validate `mode: timing` specs. Returns a normalized timing model. */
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
    const laneW = estSpanH >= lw + 4 ? Math.max(22, gsz + 14) : lw + 16;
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
        gInner += text(bx - 5, gyMid + gsz * 0.35, grp.label, { a: 'middle', sz: gsz, bold: true, rotate: -90 });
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
      const lw = measure(sig.label, labelSz) + 4 + measure(subText, subSz);
      ext(labelX - lw, labelY - labelSz);
      lblSvg = S`<text x="${labelX}" y="${labelY}" font-size="${labelSz}" text-anchor="end" fill="${t.text}">${labelText(sig.label)}`
        + S`<tspan dx="4" font-size="${subSz}" fill="${t.muted}">${labelText(subText)}</tspan></text>`;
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
