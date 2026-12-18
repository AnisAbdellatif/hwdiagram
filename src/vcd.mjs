// IEEE 1364 VCD (Value Change Dump) -> hwdiagram timing spec converter.
import { badName } from './grammar.mjs';

const SCALE_NS = { fs: 1e-6, ps: 1e-3, ns: 1, us: 1e3, ms: 1e6, s: 1e9 };
const UNIT_ORDER = [
  { unit: 's', ns: 1e9 },
  { unit: 'ms', ns: 1e6 },
  { unit: 'us', ns: 1e3 },
  { unit: 'ns', ns: 1 },
  { unit: 'ps', ns: 1e-3 },
];

function parseTimeOpt(v, defaultUnit = 'ns') {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v * (SCALE_NS[defaultUnit] ?? 1);
  if (typeof v !== 'string') throw new Error(`invalid time value ${JSON.stringify(v)}`);
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(fs|ps|ns|us|ms|s)?\s*$/i.exec(v);
  if (!m) throw new Error(`invalid time value ${JSON.stringify(v)} (use e.g. '100ns' or '2us')`);
  const num = Number(m[1]), u = (m[2] ?? defaultUnit).toLowerCase();
  return num * SCALE_NS[u];
}

function cleanSigName(raw) {
  const s = String(raw).replace(/[^\w/-]/g, '_').replace(/^_+/, '') || 'sig';
  return badName(s) ? `${s}_` : s;
}

function pickUnit(spanNs) {
  for (const u of UNIT_ORDER) {
    if (spanNs >= u.ns && spanNs / u.ns <= 10000) return u;
  }
  return spanNs < 1 ? { unit: 'ps', ns: 1e-3 } : { unit: 'ns', ns: 1 };
}

function fmtTime(tNs, u) {
  const v = Math.round((tNs / u.ns) * 1000) / 1000;
  return `${v}${u.unit}`;
}

function fmtFreq(periodNs) {
  const hz = 1e9 / periodNs;
  for (const [div, suffix] of [[1e9, 'GHz'], [1e6, 'MHz'], [1e3, 'kHz'], [1, 'Hz']]) {
    if (hz >= div * 0.999) {
      const val = hz / div;
      const rounded = Math.round(val * 1000) / 1000;
      if (Math.abs(val - rounded) / val < 1e-3) return `${rounded}${suffix}`;
    }
  }
  return null;
}

function formatVector(bits, width, radix) {
  const norm = bits.toLowerCase().replace(/_/g, '');
  if (!norm) return 'x';
  if (/^x+$/.test(norm)) return 'x';
  if (/^z+$/.test(norm)) return 'z';
  if (width === 1) {
    const ch = norm.at(-1);
    return ch === '0' || ch === '1' || ch === 'x' || ch === 'z' ? ch : 'x';
  }
  if (/[xz]/.test(norm)) return `=${norm.padStart(width, norm[0] === '1' ? '0' : norm[0])}`;
  const padded = norm.padStart(width, '0');
  const val = BigInt(`0b${padded}`);
  if (radix === 'bin') return `=0b${padded}`;
  if (radix === 'dec') return `=${val.toString(10)}`;
  if (radix === 'hex' || width >= 4) {
    const hexDigits = Math.ceil(width / 4);
    return `=0x${val.toString(16).toUpperCase().padStart(hexDigits, '0')}`;
  }
  return `=0b${padded}`;
}

function globToRe(pattern) {
  const esc = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`);
}

function detectPeriodicClock(initVal, events, startNs, endNs) {
  if (initVal !== '0' && initVal !== '1') return null;
  const edges = [];
  let prev = initVal;
  for (const ev of events) {
    if (ev.v !== '0' && ev.v !== '1') return null;
    if (ev.v === prev) continue;
    edges.push({ t: ev.t, to: ev.v });
    prev = ev.v;
  }
  if (edges.length < 4) return null;
  const rises = edges.filter((e) => e.to === '1').map((e) => e.t);
  const falls = edges.filter((e) => e.to === '0').map((e) => e.t);
  if (rises.length < 2 || falls.length < 2) return null;

  const period = rises[1] - rises[0];
  if (!(period > 0)) return null;
  const tol = period * 0.015 + 1e-6;

  for (let i = 1; i < rises.length; i++) {
    if (Math.abs((rises[i] - rises[i - 1]) - period) > tol) return null;
  }
  for (let i = 1; i < falls.length; i++) {
    if (Math.abs((falls[i] - falls[i - 1]) - period) > tol) return null;
  }
  // Check duty cycle: time from a rise to the immediately following fall
  const firstRise = rises[0];
  const nextFall = falls.find((f) => f > firstRise + 1e-9);
  const prevFall = falls.find((f) => f < firstRise - 1e-9);
  const hiDur = nextFall !== undefined ? nextFall - firstRise : (period - (firstRise - prevFall));
  const duty = hiDur / period;
  if (!(duty > 0.05 && duty < 0.95)) return null;

  // Ensure the clock didn't stop early (last edge within ~1.2 periods of endNs)
  const lastEdge = edges.at(-1).t;
  if (endNs - lastEdge > period * 1.25 + tol) return null;
  // Ensure the clock didn't start late (first edge within ~1.2 periods of startNs)
  if (edges[0].t - startNs > period * 1.25 + tol) return null;

  // Phase: rise occurs at startNs + (k + phase) * period -> phase in (-0.5, 0.5]
  let phase = ((firstRise - startNs) / period) % 1;
  if (phase < 0) phase += 1;
  if (phase > 0.5) phase -= 1;
  phase = Math.round(phase * 10000) / 10000;
  const cleanDuty = Math.round(duty * 1000) / 1000;
  return { periodNs: period, phase: Math.abs(phase) < 1e-4 ? 0 : phase, duty: cleanDuty };
}

/**
 * Parse a VCD (Value Change Dump) string and return `{ spec, warnings }`,
 * where `spec` is a valid `hwdiagram` timing diagram specification object.
 */
export function fromVcd(vcdText, opts = {}) {
  if (typeof vcdText !== 'string' || !vcdText.trim()) throw new Error('VCD input must be a non-empty string');
  const warnings = [];
  const radix = opts.radix ?? 'auto';
  if (!['auto', 'hex', 'bin', 'dec'].includes(radix)) {
    throw new Error(`radix must be 'auto', 'hex', 'bin', or 'dec' (got ${JSON.stringify(radix)})`);
  }
  const maxSignals = opts.maxSignals ?? 32;
  const maxEvents = opts.maxEvents ?? 5000;
  const detectClocks = opts.detectClocks !== false;

  // 1. Parse header declarations up to $enddefinitions
  const headerEnd = vcdText.indexOf('$enddefinitions');
  if (headerEnd < 0) throw new Error('invalid VCD: missing $enddefinitions');
  const endMarker = vcdText.indexOf('$end', headerEnd);
  if (endMarker < 0) throw new Error('invalid VCD: missing $end after $enddefinitions');
  const header = vcdText.slice(0, headerEnd);
  const body = vcdText.slice(endMarker + 4);

  let tickNs = 1;
  let timescaleUnit = 'ns';
  const scopeStack = [];
  const vars = []; // { id, width, leaf, fullPath }

  // Tokenize header directives ($cmd ... $end)
  const dirRe = /\$(timescale|scope|upscope|var|date|version|comment)\b([\s\S]*?)\$end/g;
  let m;
  while ((m = dirRe.exec(header)) !== null) {
    const [, cmd, content] = m;
    const trimmed = content.trim();
    if (cmd === 'timescale') {
      const tm = /^(\d+)\s*(fs|ps|ns|us|ms|s)$/i.exec(trimmed);
      if (tm) {
        const mult = Number(tm[1]), u = tm[2].toLowerCase();
        tickNs = mult * SCALE_NS[u];
        timescaleUnit = u === 'fs' ? 'ps' : u;
      } else {
        warnings.push(`unrecognized $timescale '${trimmed}'; defaulting to 1ns`);
      }
    } else if (cmd === 'scope') {
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 2) scopeStack.push(parts[1]);
    } else if (cmd === 'upscope') {
      scopeStack.pop();
    } else if (cmd === 'var') {
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 4) {
        const width = Number(parts[1]);
        const id = parts[2];
        const rawRef = parts[3];
        const extraBit = parts[4] ?? '';
        if (!Number.isInteger(width) || width < 1) continue;
        // Preserve single-bit index on 1-bit unpacked elements (e.g. `bus[0]` or `bus [0]`); strip vector ranges like `[7:0]`
        let leaf;
        const singleInline = width === 1 ? /^(.*)\[(\d+)\]$/.exec(rawRef) : null;
        const singleSeparate = width === 1 && !singleInline ? /^\[(\d+)\]$/.exec(extraBit) : null;
        if (singleInline) leaf = `${singleInline[1]}_${singleInline[2]}`;
        else if (singleSeparate) leaf = `${rawRef}_${singleSeparate[1]}`;
        else leaf = rawRef.replace(/\[[^\]]*\]$/, '');
        const fullPath = scopeStack.length ? `${scopeStack.join('.')}.${leaf}` : leaf;
        vars.push({ id, width, leaf, fullPath });
      }
    }
  }

  if (!vars.length) throw new Error('VCD contains no $var signal declarations');

  // 2. Select signals
  let selected = [];
  if (opts.signals) {
    const reqs = Array.isArray(opts.signals)
      ? opts.signals.map((s) => String(s).trim()).filter(Boolean)
      : String(opts.signals).split(',').map((s) => s.trim()).filter(Boolean);
    const seenPath = new Set();
    for (const req of reqs) {
      const hasWild = req.includes('*') || req.includes('?');
      const re = hasWild ? globToRe(req) : null;
      const matches = vars.filter((v) => (
        re ? (re.test(v.fullPath) || re.test(v.leaf))
          : (v.fullPath === req || v.leaf === req)
      ));
      if (!matches.length) { warnings.push(`signal '${req}' not found in VCD`); continue; }
      for (const v of matches) {
        if (!seenPath.has(v.fullPath)) { seenPath.add(v.fullPath); selected.push(v); }
      }
    }
    if (!selected.length) throw new Error('none of the requested signals were found in VCD');
  } else {
    // Deduplicate identical aliases only when they have the exact same fullPath; preserve declaration order
    const seen = new Set();
    for (const v of vars) {
      if (seen.has(v.fullPath)) continue;
      seen.add(v.fullPath);
      selected.push(v);
    }
    if (selected.length > maxSignals) {
      warnings.push(`VCD has ${selected.length} signals; keeping first ${maxSignals} (pass --signals to pick specific ones)`);
      selected = selected.slice(0, maxSignals);
    }
  }

  // Assign unique, readable hwdiagram signal names (leaf when unique, else scope_leaf)
  const leafCounts = new Map();
  for (const v of selected) leafCounts.set(v.leaf, (leafCounts.get(v.leaf) ?? 0) + 1);
  const usedNames = new Set();
  const sigInfos = selected.map((v) => {
    let base = leafCounts.get(v.leaf) > 1 ? cleanSigName(v.fullPath.replace(/\./g, '_')) : cleanSigName(v.leaf);
    let name = base, k = 2;
    while (usedNames.has(name)) name = `${base}_${k++}`;
    usedNames.add(name);
    return { ...v, name };
  });

  const byId = new Map();
  for (const s of sigInfos) {
    let list = byId.get(s.id);
    if (!list) byId.set(s.id, list = []);
    list.push(s);
  }

  // 3. Parse value-change body
  const fromOpt = parseTimeOpt(opts.from, timescaleUnit);
  const toOpt = parseTimeOpt(opts.to, timescaleUnit);
  if (fromOpt !== null && toOpt !== null && toOpt <= fromOpt) {
    throw new Error(`'to' time must be greater than 'from' time`);
  }

  let curT = 0;
  let firstT = null, lastT = 0;
  let totalEvents = 0, truncatedEvents = false;
  const rawChanges = new Map(sigInfos.map((s) => [s.name, []]));

  // Strip comments and dump-section keywords so inline `$dumpvars 0! 1" $end` and multi-token lines parse cleanly
  const cleanBody = body
    .replace(/\$comment\b[\s\S]*?\$end/g, ' ')
    .replace(/\$(?:dumpvars|dumpall|dumpoff|dumpon|end)\b/g, ' ');
  const tokens = cleanBody.split(/\s+/).filter(Boolean);
  for (let ti = 0; ti < tokens.length; ti++) {
    const tok = tokens[ti];
    if (tok.startsWith('$')) continue;
    if (tok[0] === '#') {
      const ts = Number(tok.slice(1));
      if (Number.isFinite(ts)) {
        curT = ts * tickNs;
        if (firstT === null) firstT = curT;
        if (curT > lastT) lastT = curT;
      }
      continue;
    }
    const ch = tok[0];
    if (ch === 'b' || ch === 'B') {
      const id = tokens[++ti];
      if (!id) break;
      const bits = tok.slice(1);
      const targets = byId.get(id);
      if (!targets) continue;
      for (const s of targets) {
        if (totalEvents >= maxEvents) { truncatedEvents = true; continue; }
        rawChanges.get(s.name).push({ t: curT, v: formatVector(bits, s.width, radix) });
        totalEvents++;
      }
    } else if (ch === 'r' || ch === 'R') {
      const id = tokens[++ti];
      if (!id) break;
      const val = tok.slice(1);
      const targets = byId.get(id);
      if (!targets) continue;
      for (const s of targets) {
        if (totalEvents >= maxEvents) { truncatedEvents = true; continue; }
        rawChanges.get(s.name).push({ t: curT, v: `=${val}` });
        totalEvents++;
      }
    } else if (ch === '0' || ch === '1' || ch === 'x' || ch === 'X' || ch === 'z' || ch === 'Z') {
      const id = tok.slice(1);
      if (!id) continue;
      const targets = byId.get(id);
      if (!targets) continue;
      const val = ch.toLowerCase();
      for (const s of targets) {
        if (totalEvents >= maxEvents) { truncatedEvents = true; continue; }
        rawChanges.get(s.name).push({ t: curT, v: s.width > 1 ? formatVector(val.repeat(s.width), s.width, radix) : val });
        totalEvents++;
      }
    }
  }
  if (truncatedEvents) warnings.push(`VCD exceeded ${maxEvents} events; waveform was truncated (narrow the window with --from/--to or --signals)`);

  // 4. Determine window [startNs, endNs]
  const startNs = fromOpt ?? (firstT ?? 0);
  let endNs = toOpt ?? lastT;
  if (!(endNs > startNs)) endNs = startNs + Math.max(tickNs * 10, 100);
  const durationNs = endNs - startNs;
  const unitInfo = pickUnit(durationNs);

  // 5. Build timing spec signals
  const signals = {};
  let firstClockName = null;
  for (const s of sigInfos) {
    const chgs = rawChanges.get(s.name);
    let init = 'x';
    const inWin = [];
    for (const c of chgs) {
      if (c.t <= startNs + 1e-9) {
        init = c.v;
      } else if (c.t <= endNs + 1e-9) {
        // Collapse consecutive identical values
        const prevVal = inWin.length ? inWin.at(-1).v : init;
        if (c.v !== prevVal) inWin.push(c);
      }
    }

    if (detectClocks && s.width === 1) {
      const clk = detectPeriodicClock(init, inWin, startNs, endNs);
      if (clk) {
        const entry = {};
        const freq = fmtFreq(clk.periodNs);
        if (freq) entry.freq = freq;
        else entry.period = fmtTime(clk.periodNs, unitInfo);
        if (clk.phase !== 0) entry.phase = clk.phase;
        if (Math.abs(clk.duty - 0.5) > 0.01) entry.duty = clk.duty;
        signals[s.name] = entry;
        if (!firstClockName) firstClockName = s.name;
        continue;
      }
    }

    const entry = { init: init === '0' ? 0 : init === '1' ? 1 : init };
    if (s.width > 1) entry.sub = `${s.width}b`;
    if (inWin.length) {
      entry.at = inWin.map((c) => `${fmtTime(c.t - startNs, unitInfo)}: ${c.v}`);
    }
    signals[s.name] = entry;
  }

  const time = {
    unit: unitInfo.unit,
    ...(startNs > 0 && { start: fmtTime(startNs, unitInfo) }),
    duration: fmtTime(durationNs, unitInfo),
    ...(firstClockName && { grid: firstClockName }),
    bands: true,
    ticks: true,
  };

  const spec = {
    ...(opts.title && { title: opts.title }),
    mode: 'timing',
    time,
    signals,
  };
  return { spec, warnings };
}
