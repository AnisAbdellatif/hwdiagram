// IEEE 1364 VCD (Value Change Dump) -> hwdiagram timing spec converter.
import { badName } from './grammar.mjs';
import { clockSegments, normPhase, timeEps, parseTimeVal, parseFreqVal } from './timing.mjs';

const SCALE_NS = { fs: 1e-6, ps: 1e-3, ns: 1, us: 1e3, ms: 1e6, s: 1e9 };
const SCALE_FS = {
  fs: 1n,
  ps: 1_000n,
  ns: 1_000_000n,
  us: 1_000_000_000n,
  ms: 1_000_000_000_000n,
  s: 1_000_000_000_000_000n,
};
const UNIT_ORDER = [
  { unit: 's', ns: 1e9 },
  { unit: 'ms', ns: 1e6 },
  { unit: 'us', ns: 1e3 },
  { unit: 'ns', ns: 1 },
  { unit: 'ps', ns: 1e-3 },
];
const MAX_VECTOR_WIDTH = 4096;
const MAX_DECODED_CHARS = 2_000_000;
const MAX_CLOCK_CYCLES = 2000;
const CYCLE_TOL = 1e-9;
const MAX_GLOB_LEN = 256;
const MAX_GLOB_STEPS = 5_000_000;

/** Parse a CLI/API time option into exact integer femtoseconds (BigInt) when possible. */
function parseTimeOptFs(v, defaultUnit = 'ns') {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const fs = Math.round(v * (SCALE_NS[defaultUnit] ?? 1) * 1e6);
    if (!Number.isFinite(fs)) throw new Error(`time value ${JSON.stringify(v)} is out of range`);
    return BigInt(fs);
  }
  if (typeof v !== 'string') throw new Error(`invalid time value ${JSON.stringify(v)}`);
  const s = v.trim();
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:\s*(fs|ps|ns|us|ms|s))?$/i.exec(s);
  if (!m) throw new Error(`invalid time value ${JSON.stringify(v)} (use e.g. '100ns' or '2us')`);
  const numStr = m[1], u = (m[2] ?? defaultUnit).toLowerCase();
  // Exact decimal -> BigInt femtoseconds when non-scientific
  const dm = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(numStr);
  if (dm) {
    const sign = dm[1] === '-' ? -1n : 1n;
    const scale = SCALE_FS[u];
    const intPart = BigInt(dm[2]) * scale;
    let fracPart = 0n;
    if (dm[3]) {
      const fracStr = dm[3];
      const scaleDigits = String(scale).length - 1;
      if (fracStr.length <= scaleDigits) {
        fracPart = BigInt(fracStr.padEnd(scaleDigits, '0'));
      } else {
        fracPart = BigInt(fracStr.slice(0, scaleDigits));
      }
    }
    return sign * (intPart + fracPart);
  }
  const ns = Number(numStr) * SCALE_NS[u];
  if (!Number.isFinite(ns)) throw new Error(`time value ${JSON.stringify(v)} is out of range`);
  const fs = Math.round(ns * 1e6);
  if (!Number.isFinite(fs)) throw new Error(`time value ${JSON.stringify(v)} is out of range`);
  return BigInt(fs);
}

function cleanSigName(raw) {
  const s = (String(raw).replace(/[^\w/-]/g, '_').replace(/^_+/, '') || 'sig').slice(0, 64);
  return badName(s) ? `${s}_` : s;
}

function pickUnit(spanNs) {
  for (const u of UNIT_ORDER) {
    if (spanNs >= u.ns && spanNs / u.ns <= 10000) return u;
  }
  return spanNs < 1 ? { unit: 'ps', ns: 1e-3 } : { unit: 'ns', ns: 1 };
}

function fmtNumber(val) {
  return String(Number(val.toPrecision(15)));
}

/** Format a time in nanoseconds with round-trip precision so distinct transitions never collapse. */
function fmtTime(tNs, u) {
  if (tNs === 0) return `0${u.unit}`;
  const val = tNs / u.ns;
  if (Math.abs(val) < 1e-6) {
    return `${fmtNumber(tNs / 1e-3)}ps`;
  }
  return `${fmtNumber(val)}${u.unit}`;
}

/** Format an exact femtosecond count in unit u with no floating-point rounding. */
function fmtFsExact(fs, u) {
  if (fs === 0n) return `0${u.unit}`;
  const div = SCALE_FS[u.unit === 'ps' ? 'ps' : u.unit];
  const ip = fs / div;
  const frac = (fs % div).toString().padStart(div.toString().length - 1, '0').replace(/0+$/, '');
  return `${ip}${frac ? '.' + frac : ''}${u.unit}`;
}

/** Return a clean frequency string only when its rounded period introduces negligible drift over the window. */
function fmtFreq(periodNs, durationNs) {
  const hz = 1e9 / periodNs;
  const cycles = Math.max(1, durationNs / periodNs);
  for (const [div, suffix] of [[1e9, 'GHz'], [1e6, 'MHz'], [1e3, 'kHz'], [1, 'Hz']]) {
    if (hz >= div * 0.999) {
      const val = hz / div;
      const rounded = Math.round(val * 1000) / 1000;
      if (!(rounded > 0)) continue;
      const effPeriodNs = 1e9 / (rounded * div);
      const totalDrift = Math.abs(effPeriodNs - periodNs) * cycles;
      return totalDrift <= Math.max(1e-6, periodNs * 1e-4) ? `${rounded}${suffix}` : null;
    }
  }
  return null;
}

function formatVector(bits, width, radix) {
  if (width > MAX_VECTOR_WIDTH) {
    throw new Error(`VCD vector width ${width} exceeds maximum ${MAX_VECTOR_WIDTH}`);
  }
  if (bits.length > MAX_VECTOR_WIDTH * 2) {
    throw new Error(`VCD vector literal length ${bits.length} exceeds maximum ${MAX_VECTOR_WIDTH * 2}`);
  }
  const norm = bits.toLowerCase().replace(/_/g, '');
  if (!norm) return 'x';
  if (/^x+$/.test(norm)) return 'x';
  if (/^z+$/.test(norm)) return 'z';
  if (width === 1) {
    const ch = norm.at(-1);
    return ch === '0' || ch === '1' || ch === 'x' || ch === 'z' ? ch : 'x';
  }
  if (/[xz]/.test(norm)) {
    const padCh = norm[0] === '1' ? '0' : norm[0];
    return `=${norm.padStart(width, padCh)}`;
  }
  const padded = norm.length > width ? norm.slice(-width) : norm.padStart(width, '0');
  const val = BigInt(`0b${padded}`);
  if (radix === 'bin') return `=0b${padded}`;
  if (radix === 'dec') return `=${val.toString(10)}`;
  if (radix === 'hex' || width >= 4) {
    const hexDigits = Math.ceil(width / 4);
    return `=0x${val.toString(16).toUpperCase().padStart(hexDigits, '0')}`;
  }
  return `=0b${padded}`;
}

/** Thompson NFA glob matcher: pure forward state transition so shared scope prefixes are scanned at most once. */
function globInitState(pattern) {
  const st = new Uint8Array(pattern.length + 1);
  st[0] = 1;
  for (let i = 0; i < pattern.length; i++) {
    if (st[i] && pattern[i] === '*') st[i + 1] = 1;
  }
  return st;
}

function globStateAlive(st) {
  for (let i = 0; i < st.length; i++) if (st[i]) return true;
  return false;
}

function globStepStr(pattern, inState, str, budget) {
  const m = pattern.length;
  if (!globStateAlive(inState)) return inState;
  let cur = inState.slice();
  let next = new Uint8Array(m + 1);
  for (let si = 0; si < str.length; si++) {
    if (--budget.rem < 0) throw new Error('VCD signal glob matching exceeded safe work budget');
    const ch = str[si];
    next.fill(0);
    let any = false;
    for (let i = 0; i < m; i++) {
      if (!cur[i]) continue;
      const pc = pattern[i];
      if (pc === '*') {
        next[i] = 1; any = true;
      } else if (pc === '?' || pc === ch) {
        next[i + 1] = 1; any = true;
      }
    }
    if (!any) { cur.fill(0); return cur; }
    for (let i = 0; i < m; i++) {
      if (next[i] && pattern[i] === '*') next[i + 1] = 1;
    }
    const tmp = cur; cur = next; next = tmp;
  }
  return cur;
}

function detectPeriodicClock(initVal, events, startNs, endNs, unitInfo, effDurationNs) {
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
  if (!(period > 0) || !Number.isFinite(period)) return null;
  const durationNs = effDurationNs;
  const cycles = Math.max(1, durationNs / period);
  if (!Number.isFinite(cycles) || cycles > MAX_CLOCK_CYCLES + CYCLE_TOL || cycles > edges.length + 4) return null;

  // Build exact observed segments using the same local timeEps semantics as timing.mjs
  const obsSegs = [];
  let curState = initVal, curT = startNs;
  for (const ev of edges) {
    if (ev.t < startNs - timeEps(startNs, ev.t)) { curState = ev.to; continue; }
    if (ev.t > durationNs + timeEps(durationNs, ev.t)) break;
    const t = Math.max(startNs, Math.min(durationNs, ev.t));
    if (t - curT > timeEps(curT, t)) obsSegs.push({ t0: curT, t1: t, state: curState });
    curState = ev.to;
    curT = t;
  }
  if (durationNs - curT > timeEps(curT, durationNs) || !obsSegs.length) obsSegs.push({ t0: curT, t1: durationNs, state: curState });

  // Check duty cycle: time from first rise to immediately following fall
  const firstRise = rises[0];
  const nextFall = falls.find((f) => f > firstRise + timeEps(firstRise, f));
  const prevFall = falls.find((f) => f < firstRise - timeEps(firstRise, f));
  const hiDur = nextFall !== undefined ? nextFall - firstRise : (period - (firstRise - prevFall));
  const duty = hiDur / period;
  if (!(duty > 0.05 && duty < 0.95)) return null;

  // Validate serialized candidate using timing.mjs's EXACT MAX_CLOCK_CYCLES arithmetic and clockSegments() renderer
  const matchesCandidate = (effPeriod, effPhase, effDuty) => {
    if (!(effPeriod > 0) || !(durationNs / effPeriod <= MAX_CLOCK_CYCLES + CYCLE_TOL)) return false;
    const synth = clockSegments(
      { startNs: 0, periodNs: effPeriod, phase: normPhase(effPhase), duty: effDuty, invert: false },
      0,
      durationNs,
    );
    if (synth.length !== obsSegs.length) return false;
    for (let i = 0; i < synth.length; i++) {
      if (synth[i].state !== obsSegs[i].state) return false;
      const edgeTol = Math.max(1e-12, 4 * Number.EPSILON * Math.max(Math.abs(synth[i].t1), Math.abs(obsSegs[i].t1), durationNs));
      if (i < synth.length - 1 && Math.abs(synth[i].t1 - obsSegs[i].t1) > edgeTol) return false;
    }
    return true;
  };

  let phase = ((firstRise - startNs) / period) % 1;
  if (phase < 0) phase += 1;
  if (phase > 0.5) phase -= 1;

  const cleanPhaseRaw = Math.round(phase * 1e6) / 1e6;
  const cleanPhase = Math.abs(cleanPhaseRaw) < 1e-12 ? 0 : cleanPhaseRaw;
  const cleanDutyRaw = Math.round(duty * 1e6) / 1e6;
  const cleanDuty = Math.abs(cleanDutyRaw - 0.5) < 1e-12 ? 0.5 : cleanDutyRaw;

  const freq = fmtFreq(period, durationNs);
  if (freq) {
    const parsedFreq = parseFreqVal(freq);
    if (parsedFreq && matchesCandidate(parsedFreq.periodNs, cleanPhase, cleanDuty)) {
      return { periodNs: period, freq, phase: cleanPhase, duty: cleanDuty };
    }
  }
  for (const u of [unitInfo, { unit: 'ns', ns: 1 }, { unit: 'ps', ns: 1e-3 }]) {
    const periodStr = fmtTime(period, u);
    const parsedPeriodNs = parseTimeVal(periodStr, unitInfo.unit);
    if (parsedPeriodNs && matchesCandidate(parsedPeriodNs, cleanPhase, cleanDuty)) {
      return { periodNs: period, periodStr, freq: null, phase: cleanPhase, duty: cleanDuty };
    }
  }
  return null;
}

/**
 * Parse a VCD (Value Change Dump) string and return `{ spec, warnings }`,
 * where `spec` is a valid `hwdiagram` timing diagram specification object.
 */
export function fromVcd(vcdText, opts = {}) {
  if (typeof vcdText !== 'string' || !vcdText.trim()) throw new Error('VCD input must be a non-empty string');
  if (vcdText.charCodeAt(0) === 0xfeff) vcdText = vcdText.slice(1);
  const warnings = [];
  const radix = opts.radix ?? 'auto';
  if (!['auto', 'hex', 'bin', 'dec'].includes(radix)) {
    throw new Error(`radix must be 'auto', 'hex', 'bin', or 'dec' (got ${JSON.stringify(radix)})`);
  }
  const maxSignals = opts.maxSignals ?? 32;
  const maxEvents = opts.maxEvents ?? 5000;
  const detectClocks = opts.detectClocks !== false;

  // 1. Parse header declarations up to $enddefinitions $end (no body tokens allowed inside $enddefinitions)
  const endDef = /\$enddefinitions\s+\$end\b/.exec(vcdText);
  if (!endDef) throw new Error('invalid VCD: missing $enddefinitions $end');
  const bodyStart = endDef.index + endDef[0].length;

  let tickNs = 1;
  let tickFs = 1_000_000n;
  let timescaleUnit = 'ns';
  // Store scopes in a compact parent-pointer table so long scope names are never duplicated per $var
  const scopeNodes = [{ parent: -1, name: '' }];
  let curScopeId = 0;
  const vars = []; // { id, width, leaf, scopeId, rawRef, extraBit }

  // Linear single-pass header directive scanner (immune to unterminated-directive regex backtracking)
  const hdrEnd = endDef.index;
  let hPos = 0;
  const nextHdrTok = () => {
    while (hPos < hdrEnd && vcdText.charCodeAt(hPos) <= 32) hPos++;
    if (hPos >= hdrEnd) return null;
    const start = hPos;
    while (hPos < hdrEnd && vcdText.charCodeAt(hPos) > 32) hPos++;
    return vcdText.slice(start, hPos);
  };
  let hTok;
  while ((hTok = nextHdrTok()) !== null) {
    if (!hTok.startsWith('$') || hTok === '$end') continue;
    const cmd = hTok.slice(1);
    const parts = [];
    let closed = false;
    while ((hTok = nextHdrTok()) !== null) {
      if (hTok === '$end') { closed = true; break; }
      parts.push(hTok);
    }
    if (!closed) break;
    if (cmd === 'timescale') {
      const trimmed = parts.join(' ').trim();
      const tm = /^(\d+)\s*(fs|ps|ns|us|ms|s)$/i.exec(trimmed);
      if (tm) {
        if (!/^(?:1|10|100)$/.test(tm[1])) throw new Error(`unsupported VCD $timescale '${trimmed.slice(0, 64)}': multiplier must be 1, 10 or 100`);
        const mult = Number(tm[1]), u = tm[2].toLowerCase();
        tickNs = mult * SCALE_NS[u];
        tickFs = BigInt(tm[1]) * SCALE_FS[u];
        timescaleUnit = u === 'fs' ? 'ps' : u;
      } else {
        warnings.push(`unrecognized $timescale '${trimmed}'; defaulting to 1ns`);
      }
    } else if (cmd === 'scope') {
      if (parts.length >= 2) {
        scopeNodes.push({ parent: curScopeId, name: parts[1] });
        curScopeId = scopeNodes.length - 1;
      }
    } else if (cmd === 'upscope') {
      if (curScopeId > 0) curScopeId = scopeNodes[curScopeId].parent;
    } else if (cmd === 'var') {
      if (parts.length >= 4) {
        const width = Number(parts[1]);
        const id = parts[2];
        const rawRef = parts[3];
        const extraBit = parts[4] ?? '';
        if (!Number.isInteger(width) || width < 1) continue;
        if (width > MAX_VECTOR_WIDTH) {
          throw new Error(`VCD signal '${rawRef}' width ${width} exceeds maximum ${MAX_VECTOR_WIDTH}`);
        }
        // Preserve single-bit index on 1-bit unpacked elements (`bus[0]` / `bus [0]`); strip trailing `[...]` without backtracking regex
        let leaf = rawRef;
        const rb = rawRef.endsWith(']') ? rawRef.lastIndexOf('[') : -1;
        if (width === 1 && rb >= 0 && /^\d+$/.test(rawRef.slice(rb + 1, -1))) {
          leaf = `${rawRef.slice(0, rb)}_${rawRef.slice(rb + 1, -1)}`;
        } else if (width === 1 && extraBit.startsWith('[') && extraBit.endsWith(']') && /^\d+$/.test(extraBit.slice(1, -1))) {
          leaf = `${rawRef}_${extraBit.slice(1, -1)}`;
        } else if (rb >= 0) {
          leaf = rawRef.slice(0, rb);
        }
        vars.push({ id, width, leaf, scopeId: curScopeId, rawRef, extraBit });
      }
    }
  }

  if (!vars.length) throw new Error('VCD contains no $var signal declarations');

  const buildScopedName = (v) => {
    const segs = [];
    for (let id = v.scopeId; id > 0; id = scopeNodes[id].parent) segs.push(scopeNodes[id].name);
    segs.reverse();
    segs.push(v.leaf);
    let out = '';
    for (let i = 0; i < segs.length && out.length < 64; i++) {
      if (i > 0) out += '_';
      out += segs[i].slice(0, 64 - out.length);
    }
    return cleanSigName(out);
  };
  const rawKeyOf = (v) => `${v.scopeId}\0${v.rawRef}\0${v.extraBit}`;

  // 2. Select signals via O(1) leaf index for exact selectors and memoized Thompson NFA for wildcards
  let selected = [];
  let matchedCount = 0;
  if (opts.signals) {
    const reqs = [...new Set(
      (Array.isArray(opts.signals)
        ? opts.signals.map((s) => String(s).trim())
        : String(opts.signals).split(',').map((s) => s.trim())
      ).filter(Boolean),
    )];
    const varsByLeaf = new Map();
    const varsByScopeLeaf = new Map(); // scopeId -> Map<leaf, var[]>
    for (const v of vars) {
      let list = varsByLeaf.get(v.leaf);
      if (!list) varsByLeaf.set(v.leaf, list = []);
      list.push(v);
      let sMap = varsByScopeLeaf.get(v.scopeId);
      if (!sMap) varsByScopeLeaf.set(v.scopeId, sMap = new Map());
      let sl = sMap.get(v.leaf);
      if (!sl) sMap.set(v.leaf, sl = []);
      sl.push(v);
    }
    const scopeChildren = new Map(); // parentScopeId -> Map<childName, scopeId[]>
    let hasDottedScope = false;
    for (let id = 1; id < scopeNodes.length; id++) {
      const node = scopeNodes[id];
      if (node.name.includes('.')) hasDottedScope = true;
      let cMap = scopeChildren.get(node.parent);
      if (!cMap) scopeChildren.set(node.parent, cMap = new Map());
      let cl = cMap.get(node.name);
      if (!cl) cMap.set(node.name, cl = []);
      cl.push(id);
    }
    const seenKey = new Set();
    const globBudget = { rem: MAX_GLOB_STEPS };
    const charge = () => {
      if (--globBudget.rem < 0) throw new Error('VCD signal glob matching exceeded safe work budget');
    };
    const addMatch = (v) => {
      const rk = rawKeyOf(v);
      if (seenKey.has(rk)) return;
      seenKey.add(rk);
      matchedCount++;
      if (selected.length < maxSignals) selected.push(v);
    };
    // Exact scoped lookup via scopeChildren + varsByScopeLeaf trie (supports literal dots in both escaped scopes and escaped leaves)
    const lookupExactScoped = (req) => {
      if (!hasDottedScope) {
        let curScopes = [0];
        let pos = 0;
        let hit = false;
        while (curScopes.length) {
          if (pos > 0) {
            const rest = req.slice(pos);
            for (const sid of curScopes) {
              charge();
              const hits = varsByScopeLeaf.get(sid)?.get(rest);
              if (hits) {
                hit = true;
                for (const v of hits) { charge(); addMatch(v); }
              }
            }
          }
          const dot = req.indexOf('.', pos);
          if (dot < 0) break;
          const seg = req.slice(pos, dot);
          const nextScopes = [];
          for (const sid of curScopes) {
            charge();
            const kids = scopeChildren.get(sid)?.get(seg);
            if (kids) for (const kid of kids) { charge(); nextScopes.push(kid); }
          }
          curScopes = nextScopes;
          pos = dot + 1;
        }
        return hit;
      }
      // Dotted escaped scope fallback: BFS over (scopeId, pos) trying each dot boundary
      let hit = false;
      const visited = new Set(['0:0']);
      const queue = [[0, 0]];
      for (let qi = 0; qi < queue.length; qi++) {
        const [sid, pos] = queue[qi];
        charge();
        if (pos > 0) {
          const hits = varsByScopeLeaf.get(sid)?.get(req.slice(pos));
          if (hits) {
            hit = true;
            for (const v of hits) { charge(); addMatch(v); }
          }
        }
        const cMap = scopeChildren.get(sid);
        if (!cMap) continue;
        for (let dot = req.indexOf('.', pos); dot >= 0; dot = req.indexOf('.', dot + 1)) {
          charge();
          const kids = cMap.get(req.slice(pos, dot));
          if (!kids) continue;
          const nextPos = dot + 1;
          for (const kid of kids) {
            charge();
            const key = `${kid}:${nextPos}`;
            if (!visited.has(key)) { visited.add(key); queue.push([kid, nextPos]); }
          }
        }
      }
      return hit;
    };
    for (const req of reqs) {
      if (req.length > MAX_GLOB_LEN) throw new Error(`VCD signal selector '${req.slice(0, 32)}...' exceeds maximum length ${MAX_GLOB_LEN}`);
      charge();
      const hasWild = req.includes('*') || req.includes('?');
      const dotIdx = req.lastIndexOf('.');
      let foundAny = false;

      if (!hasWild) {
        const exactLeaf = varsByLeaf.get(req);
        if (exactLeaf) {
          foundAny = true;
          for (const v of exactLeaf) { charge(); addMatch(v); }
        }
        if (dotIdx >= 0 && lookupExactScoped(req)) foundAny = true;
      } else {
        const initSt = globInitState(req);
        const scopeStates = new Map([[0, initSt]]);
        const getScopeState = (scopeId) => {
          const existing = scopeStates.get(scopeId);
          if (existing !== undefined) return existing;
          const stack = [];
          for (let id = scopeId; !scopeStates.has(id); id = scopeNodes[id].parent) {
            charge();
            stack.push(id);
          }
          for (let k = stack.length - 1; k >= 0; k--) {
            const id = stack[k];
            const node = scopeNodes[id];
            const pState = scopeStates.get(node.parent);
            if (!globStateAlive(pState)) {
              scopeStates.set(id, pState);
            } else {
              const afterName = globStepStr(req, pState, node.name, globBudget);
              scopeStates.set(id, globStepStr(req, afterName, '.', globBudget));
            }
          }
          return scopeStates.get(scopeId);
        };
        for (const v of vars) {
          charge();
          const hit = globStepStr(req, initSt, v.leaf, globBudget)[req.length] === 1
            || (v.scopeId > 0 && globStateAlive(getScopeState(v.scopeId)) && globStepStr(req, getScopeState(v.scopeId), v.leaf, globBudget)[req.length] === 1);
          if (hit) {
            foundAny = true;
            addMatch(v);
          }
        }
      }
      if (!foundAny) warnings.push(`signal '${req}' not found in VCD`);
    }
    if (!selected.length) throw new Error('none of the requested signals were found in VCD');
  } else {
    const seenKey = new Set();
    for (const v of vars) {
      const rk = rawKeyOf(v);
      if (seenKey.has(rk)) continue;
      seenKey.add(rk);
      matchedCount++;
      if (selected.length < maxSignals) selected.push(v);
    }
  }
  if (matchedCount > maxSignals) {
    warnings.push(`VCD matched ${matchedCount} signals; keeping first ${maxSignals} (narrow --signals to pick specific ones)`);
  }

  // Assign unique, readable hwdiagram signal names (leaf when unique, else scope_leaf)
  const leafCounts = new Map();
  for (const v of selected) leafCounts.set(v.leaf, (leafCounts.get(v.leaf) ?? 0) + 1);
  const usedNames = new Set();
  const sigInfos = selected.map((v) => {
    const base = leafCounts.get(v.leaf) > 1 ? buildScopedName(v) : cleanSigName(v.leaf);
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

  // 3. Stream value-change body using exact BigInt femtosecond timestamps (zero precision loss at late windows)
  const fromFs = parseTimeOptFs(opts.from, timescaleUnit);
  const toFs = parseTimeOptFs(opts.to, timescaleUnit);
  if (fromFs !== null && toFs !== null && toFs <= fromFs) {
    throw new Error("'to' time must be greater than 'from' time");
  }

  let curFs = 0n;
  let firstFs = null, lastFs = null;
  let totalEvents = 0, decodedChars = 0, truncatedEvents = false;
  const preInit = new Map(sigInfos.map((s) => [s.name, 'x']));
  const preInitRaw = new Map(); // defer decoding pre-window vectors so repeated pre-window updates stay O(1)
  const rawChanges = new Map(sigInfos.map((s) => [s.name, []]));
  const noteTime = (fs) => {
    if (firstFs === null || fs < firstFs) firstFs = fs;
    if (lastFs === null || fs > lastFs) lastFs = fs;
  };
  const resolvePreInit = (s) => {
    const raw = preInitRaw.get(s.name);
    if (raw === undefined) return preInit.get(s.name);
    preInitRaw.delete(s.name);
    const val = raw.kind === 'b' ? formatVector(raw.bits, s.width, radix)
      : raw.kind === 's' ? (s.width > 1 ? formatVector(raw.val.repeat(s.width), s.width, radix) : raw.val)
        : raw.val;
    preInit.set(s.name, val);
    return val;
  };

  const record = (s, val) => {
    noteTime(curFs);
    if (fromFs !== null && curFs <= fromFs) {
      preInitRaw.delete(s.name);
      preInit.set(s.name, val);
      return;
    }
    if (truncatedEvents) return;
    const list = rawChanges.get(s.name);
    const prevVal = list.length ? list.at(-1).v : resolvePreInit(s);
    if (fromFs !== null && val === prevVal) return;
    if (totalEvents >= maxEvents || decodedChars + val.length > MAX_DECODED_CHARS) {
      truncatedEvents = true;
      return;
    }
    list.push({ fs: curFs, v: val });
    totalEvents++;
    decodedChars += val.length;
  };

  let pos = bodyStart;
  const len = vcdText.length;
  const nextTok = () => {
    while (pos < len && vcdText.charCodeAt(pos) <= 32) pos++;
    if (pos >= len) return null;
    const start = pos;
    while (pos < len && vcdText.charCodeAt(pos) > 32) pos++;
    return vcdText.slice(start, pos);
  };

  let tok;
  while ((tok = nextTok()) !== null) {
    if (tok === '$comment') {
      while ((tok = nextTok()) !== null && tok !== '$end') { /* skip comment */ }
      continue;
    }
    if (tok === '$dumpvars' || tok === '$dumpall' || tok === '$dumpon' || tok === '$dumpoff') {
      noteTime(curFs);
      continue;
    }
    if (tok.startsWith('$')) continue; // $end or other simulation directives
    if (tok[0] === '#') {
      const rawTs = tok.slice(1);
      if (rawTs.length > 40) throw new Error(`VCD timestamp exceeds supported range (${rawTs.length} characters)`);
      if (/^\d+$/.test(rawTs)) {
        curFs = BigInt(rawTs) * tickFs;
        noteTime(curFs);
        if (toFs !== null && curFs > toFs) break;
      } else {
        const ts = Number(rawTs);
        if (Number.isFinite(ts)) {
          const fsF = Math.round(ts * tickNs * 1e6);
          if (!Number.isFinite(fsF)) throw new Error('VCD timestamp exceeds supported range');
          curFs = BigInt(fsF);
          noteTime(curFs);
          if (toFs !== null && curFs > toFs) break;
        }
      }
      continue;
    }
    const ch = tok[0];
    const inPre = fromFs !== null && curFs <= fromFs;
    if (ch === 'b' || ch === 'B') {
      const id = nextTok();
      if (!id) break;
      noteTime(curFs);
      const targets = byId.get(id);
      if (!targets) continue;
      if (!inPre && truncatedEvents) continue;
      const bits = tok.slice(1);
      if (bits.length > MAX_VECTOR_WIDTH * 2) {
        throw new Error(`VCD vector literal length ${bits.length} exceeds maximum ${MAX_VECTOR_WIDTH * 2}`);
      }
      if (inPre) {
        for (const s of targets) preInitRaw.set(s.name, { kind: 'b', bits });
      } else {
        // Cache decoded vector per width across aliased targets sharing the same VCD identifier
        let cachedW = -1, cachedVal = '';
        let cacheMap = null;
        for (const s of targets) {
          if (truncatedEvents) break;
          let val;
          if (s.width === cachedW) val = cachedVal;
          else if (cacheMap && cacheMap.has(s.width)) val = cacheMap.get(s.width);
          else {
            val = formatVector(bits, s.width, radix);
            if (cachedW === -1) { cachedW = s.width; cachedVal = val; }
            else {
              if (!cacheMap) cacheMap = new Map([[cachedW, cachedVal]]);
              cacheMap.set(s.width, val);
            }
          }
          record(s, val);
        }
      }
    } else if (ch === 'r' || ch === 'R') {
      const id = nextTok();
      if (!id) break;
      noteTime(curFs);
      const targets = byId.get(id);
      if (!targets) continue;
      if (!inPre && truncatedEvents) continue;
      const rawVal = tok.slice(1);
      if (rawVal.length > 64) throw new Error(`VCD real value '${rawVal.slice(0, 20)}...' exceeds safe length`);
      const val = `=${rawVal}`;
      for (const s of targets) {
        if (!inPre && truncatedEvents) break;
        record(s, val);
      }
    } else if (ch === '0' || ch === '1' || ch === 'x' || ch === 'X' || ch === 'z' || ch === 'Z') {
      const id = tok.slice(1);
      if (!id) continue;
      noteTime(curFs);
      const targets = byId.get(id);
      if (!targets) continue;
      if (!inPre && truncatedEvents) continue;
      const val = ch.toLowerCase();
      if (inPre) {
        for (const s of targets) preInitRaw.set(s.name, { kind: 's', val });
      } else {
        let cachedW = -1, cachedVal = '';
        for (const s of targets) {
          if (truncatedEvents) break;
          let dec;
          if (s.width === 1) dec = val;
          else if (s.width === cachedW) dec = cachedVal;
          else {
            dec = formatVector(val.repeat(s.width), s.width, radix);
            cachedW = s.width; cachedVal = dec;
          }
          record(s, dec);
        }
      }
    }
  }
  for (const s of sigInfos) resolvePreInit(s);
  if (truncatedEvents) warnings.push(`VCD exceeded event or decoded-size budget; waveform was truncated (narrow the window with --from/--to or --signals)`);

  // 4. Determine window [startFs, endFs] in exact integer femtoseconds
  const traceMinFs = firstFs ?? 0n;
  const traceMaxFs = lastFs ?? traceMinFs;
  const startFs = fromFs ?? traceMinFs;
  let endFs = toFs ?? traceMaxFs;
  if (fromFs !== null || toFs !== null) {
    if (!(endFs > startFs) || (firstFs !== null && toFs !== null && toFs <= traceMinFs) || (lastFs !== null && fromFs !== null && fromFs >= traceMaxFs)) {
      throw new Error(`VCD window does not overlap trace range [${Number(traceMinFs) * 1e-6}ns, ${Number(traceMaxFs) * 1e-6}ns]`);
    }
  } else if (!(endFs > startFs)) {
    const padFs = tickFs * 10n > 100_000_000n ? tickFs * 10n : 100_000_000n;
    endFs = startFs + padFs;
  }
  const startNs = Number(startFs) * 1e-6;
  const durationNs = Number(endFs - startFs) * 1e-6;
  const unitInfo = pickUnit(durationNs);
  const durationStr = fmtTime(durationNs, unitInfo);
  const effDurationNs = parseTimeVal(durationStr, unitInfo.unit) ?? durationNs;

  // 5. Build timing spec signals using exact window-relative offsets (c.fs - startFs)
  const signals = {};
  let firstClockName = null;
  for (const s of sigInfos) {
    const chgs = rawChanges.get(s.name);
    let init = preInit.get(s.name);
    const inWin = [];
    for (const c of chgs) {
      if (c.fs <= startFs) {
        init = c.v;
      } else if (c.fs <= endFs) {
        const prevVal = inWin.length ? inWin.at(-1).v : init;
        if (c.v !== prevVal) inWin.push({ t: Number(c.fs - startFs) * 1e-6, rel: c.fs - startFs, v: c.v });
      }
    }

    if (detectClocks && s.width === 1) {
      const clk = detectPeriodicClock(init, inWin, 0, durationNs, unitInfo, effDurationNs);
      if (clk) {
        const entry = {};
        if (clk.freq) entry.freq = clk.freq;
        else entry.period = clk.periodStr ?? fmtTime(clk.periodNs, unitInfo);
        if (clk.phase !== 0) entry.phase = clk.phase;
        if (clk.duty !== 0.5) entry.duty = clk.duty;
        signals[s.name] = entry;
        if (!firstClockName) firstClockName = s.name;
        continue;
      }
    }

    const entry = { init: init === '0' ? 0 : init === '1' ? 1 : init };
    if (s.width > 1) entry.sub = `${s.width}b`;
    if (inWin.length) {
      entry.at = inWin.map((c) => `${fmtFsExact(c.rel, unitInfo)}: ${c.v}`);
    }
    signals[s.name] = entry;
  }

  const startUnit = startFs > 0n ? pickUnit(startNs) : unitInfo;
  const time = {
    unit: unitInfo.unit,
    ...(startFs > 0n && { start: fmtTime(startNs, startUnit) }),
    duration: durationStr,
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
