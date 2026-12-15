// Reusable sub-circuits: validate `modules:` and flatten `expand: true` instances into plain blocks, nets and groups.
import { parse } from './spec.mjs';
import { MODULE_KEYS, COMMON_KEYS, LAYOUT, isObj, okWidth, badName, BAD_NAME_HINT, closest } from './grammar.mjs';
import { REGISTRY, SHAPES } from './registry.mjs';

export { MODULE_KEYS };
export const MAX_DEPTH = 8;
export const MAX_EXPANDED_BLOCKS = 2000;
export const MAX_EXPANDED_NETS = 8000;
export const MAX_EXPANDED_GROUPS = 2000;

const INSTANCE_KEYS = [...COMMON_KEYS, 'shape', 'expand'];
const NET_RE = /^\s*(\S*?)\s*->\s*((?:[^:[]|\[[^\]]*\])*?)\s*(?::\s*(.*))?$/s;
const SLICE_RE = /^\[(\d+)(?::(\d+))?\]$/;
const TAIL_WIDTH_RE = /^([-+]?\d*\.?\d+)(?=\s|$)\s*(.*)$/s;
const EMPTY_TAIL = Object.freeze({ width: null, widthRaw: null, label: '' });

const okColour = (v) => typeof v === 'string' && !!v.trim() && !/["'<>]/.test(v) && !/\burl\s*\(/i.test(v);
const okDash = (v) => (typeof v === 'number' ? v > 0 && Number.isFinite(v) : typeof v === 'string' && /^\d+(\.\d+)?([ ,]+\d+(\.\d+)?)*$/.test(v));
const okLayer = (v) => LAYOUT.layer.includes(v) || (Number.isSafeInteger(v) && v >= 0);

function makeSlice(hi, lo) {
  return { hi, lo, width: hi - lo + 1, text: hi === lo ? `[${hi}]` : `[${hi}:${lo}]` };
}

function parseSlice(sl) {
  if (!sl) return null;
  const m = SLICE_RE.exec(sl);
  if (!m) return { invalid: 'malformed', text: sl };
  const hi = Number(m[1]), lo = Number(m[2] ?? m[1]);
  if (!Number.isSafeInteger(hi) || !Number.isSafeInteger(lo)) return { invalid: 'malformed', text: sl };
  if (lo > hi) return { invalid: 'reversed', text: sl };
  return { hi, lo, width: hi - lo + 1, text: m[2] === undefined ? `[${hi}]` : `[${hi}:${lo}]` };
}

/** Compose an outer slice (or null for whole bus) with a sub-slice relative to bit 0 of the outer slice. */
function composeSlice(base, sub) {
  if (!sub) return base;
  if (!base) return sub;
  if (base.invalid) return base;
  if (sub.invalid) return sub;
  return makeSlice(base.lo + sub.hi, base.lo + sub.lo);
}

/** Effective bit range [hi:lo] of a port of width `portWidth` with optional valid slice `sl`. */
function portRange(sl, portWidth) {
  if (sl && !sl.invalid) return sl;
  return okWidth(portWidth) ? makeSlice(portWidth - 1, 0) : null;
}

function parseEndpoint(s) {
  const trimmed = s.trim();
  const idx = trimmed.search(/[[\]]/);
  if (idx === -1) return { ref: trimmed, sl: null };
  return { ref: trimmed.slice(0, idx), sl: parseSlice(trimmed.slice(idx)) };
}

function formatEndpoint(ep) {
  return ep.sl ? `${ep.ref}${ep.sl.text}` : ep.ref;
}

function parseTail(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return EMPTY_TAIL;
  const m = TAIL_WIDTH_RE.exec(trimmed);
  if (!m) return { width: null, widthRaw: null, label: trimmed };
  const w = Number(m[1]);
  return { width: okWidth(w) ? w : null, widthRaw: m[1], label: m[2].trim() };
}

function formatTail(tail) {
  const w = tail.width != null ? String(tail.width) : tail.widthRaw;
  if (w && tail.label) return `${w} ${tail.label}`;
  return w ?? tail.label ?? '';
}

function withWidth(tail, w) {
  if (!okWidth(w) || tail.widthRaw != null) return tail;
  return { width: w, widthRaw: String(w), label: tail.label };
}

// a slice at a module port changes the net width, so only the labels of the joined nets carry over
function joinTails(outerTail, innerTail, sliced) {
  const label = outerTail.label || innerTail.label;
  if (sliced) return label ? { width: null, widthRaw: null, label } : EMPTY_TAIL;
  const widthRaw = outerTail.widthRaw ?? innerTail.widthRaw;
  const width = outerTail.widthRaw != null ? outerTail.width : innerTail.width;
  if (widthRaw == null && !label) return EMPTY_TAIL;
  return { width, widthRaw, label };
}

function parseNet(line) {
  if (isObj(line)) {
    const e = Object.entries(line);
    if (e.length !== 1 || (e[0][1] !== null && typeof e[0][1] === 'object')) return null;
    line = `${e[0][0]}: ${e[0][1] ?? ''}`;
  }
  if (typeof line !== 'string') return null;
  let style = '';
  const stripped = line.replace(/\s*(\{[^{}]*\})\s*$/, (_, s) => { style = s; return ''; });
  const m = NET_RE.exec(stripped);
  if (!m) return null;
  const rawToList = m[2];
  const rawTos = rawToList.split(',').map((s) => s.trim());
  const hasEmptyTarget = rawTos.some((s) => !s);
  const tos = rawTos.filter(Boolean).map(parseEndpoint);
  return { from: parseEndpoint(m[1]), tos, tail: parseTail(m[3] ?? ''), style, rawToList, hasEmptyTarget };
}

function formatNet(n) {
  const tos = n.tos.map(formatEndpoint).join(', ');
  const tail = formatTail(n.tail);
  return `${formatEndpoint(n.from)} -> ${tos}${tail ? ` : ${tail}` : ''}${n.style ? ` ${n.style}` : ''}`;
}

function ioWidthMap(defs) {
  const map = new Map();
  if (!isObj(defs)) return map;
  for (const [k, v] of Object.entries(defs)) {
    const w = isObj(v) ? v.width : v;
    map.set(k, okWidth(w) ? w : null);
  }
  return map;
}

function unfmtPath(s) {
  return (s.match(/[^.[\]]+|\[\d+\]/g) ?? []).map((t) => (t[0] === '[' ? Number(t.slice(1, -1)) : t));
}

function mapPush(map, key, val) {
  let list = map.get(key);
  if (!list) { list = []; map.set(key, list); }
  list.push(val);
}

function copyIntoNullProto(src) {
  const dst = Object.create(null);
  if (isObj(src)) for (const [k, v] of Object.entries(src)) dst[k] = v;
  return dst;
}

function expandedModuleName(b, mods, bad) {
  return isObj(b) && b.expand === true && typeof b.type === 'string' && Object.hasOwn(mods, b.type) && !bad.has(b.type) ? b.type : null;
}

function prefixEp(u, ep) {
  return ep.ref.includes('.') ? { ...ep, ref: `${u}/${ep.ref}` } : ep;
}

function instancePrefixOf(ref) {
  const dot = ref.indexOf('.');
  return dot > 0 ? ref.slice(0, dot) : null;
}

function indexNetForInstances(net, slotIdx, expandedSet, byInst) {
  if (!net) return;
  const fp = instancePrefixOf(net.from.ref);
  if (fp !== null && expandedSet.has(fp)) mapPush(byInst, fp, slotIdx);
  for (const t of net.tos) {
    const tp = instancePrefixOf(t.ref);
    if (tp !== null && expandedSet.has(tp)) mapPush(byInst, tp, slotIdx);
  }
}

/** Resolve the effective `clk: <name>` string option on a clocked block (including inherited user types). */
function resolveBlockClk(v, mTypes, rootTypes) {
  if (!isObj(v) || typeof v.type !== 'string') return null;
  let cur = v.type;
  let effClk = v.clk;
  let effPorts = v.ports;
  const seen = new Set();
  while (!Object.hasOwn(REGISTRY, cur)) {
    if (seen.has(cur)) return null;
    seen.add(cur);
    const def = (isObj(mTypes) && Object.hasOwn(mTypes, cur) ? mTypes[cur] : null)
      ?? (Object.hasOwn(rootTypes, cur) ? rootTypes[cur] : null);
    if (!isObj(def)) return null;
    if (effClk === undefined && def.clk !== undefined) effClk = def.clk;
    if (effPorts === undefined && def.ports !== undefined) effPorts = def.ports;
    cur = typeof def.extends === 'string' ? def.extends : 'box';
  }
  if (!('clk' in REGISTRY[cur].options) || typeof effClk !== 'string') return null;
  if (effPorts !== undefined) {
    const hasClk = isObj(effPorts) && Object.values(effPorts).some(
      (list) => Array.isArray(list) && list.some((p) => {
        const name = isObj(p)
          ? (typeof p.name === 'string' ? p.name : Object.keys(p)[0])
          : typeof p === 'string' ? p.split(':')[0].trim() : null;
        return name === 'clk';
      }),
    );
    if (!hasClk) return null;
  }
  return effClk;
}

/** Validate options on an expanded module instance (which is removed before spec.mjs checks block fields). */
function validateInstanceOptions(u, b, report) {
  const who = `block '${u}'`;
  for (const [k, v] of Object.entries(b)) {
    const kp = ['blocks', u, k];
    if (!INSTANCE_KEYS.includes(k)) {
      report('unknown-key', `${who}: unknown key '${k}'`, kp, { severity: 'warning', valid: INSTANCE_KEYS, suggestion: closest(k, INSTANCE_KEYS) });
    } else if (k === 'label') {
      if (typeof v !== 'string') report('bad-option', `${who}: label must be a string`, kp);
    } else if (k === 'fill' || k === 'stroke') {
      if (!okColour(v)) report('bad-option', `${who}: ${k} must be a colour string like '#eef' (no quotes or angle brackets)`, kp);
    } else if (k === 'dash') {
      if (!okDash(v)) report('bad-option', `${who}: dash must be a positive number or a list like '4 2'`, kp);
    } else if (k === 'layer') {
      if (!okLayer(v)) report('bad-layout', `${who}: layer must be first, last or a non-negative integer`, kp, { valid: LAYOUT.layer, suggestion: closest(v, LAYOUT.layer) });
    } else if (k === 'shape') {
      if (!Object.hasOwn(SHAPES, v)) report('unknown-shape', `${who}: unknown shape ${JSON.stringify(v)}`, kp, { valid: Object.keys(SHAPES), suggestion: closest(v, Object.keys(SHAPES)) });
    } else if (k === 'size') {
      if (!(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0))) {
        report('bad-option', `${who}: size must be [width, height] with positive numbers`, kp);
      }
    } else if (k === 'ports') {
      if (!isObj(v)) report('bad-structure', `${who}: ports must be a mapping of side -> [names]`, kp);
    } else if (k === 'invert' || k === 'clocks' || k === 'nc') {
      if (!(Array.isArray(v) && v.every((p) => typeof p === 'string'))) {
        report('bad-option', `${who}: ${k} must be a list of port names`, kp);
      }
    }
  }
}

/** Build the group entry representing an expanded module instance `u`, forwarding valid label/style/layer. */
function makeInstanceGroup(u, mn, b, members) {
  return {
    label: typeof b.label === 'string' ? b.label : `${u}: ${mn}`,
    members,
    ...(b.fill !== undefined && okColour(b.fill) && { fill: b.fill }),
    ...(b.stroke !== undefined && okColour(b.stroke) && { stroke: b.stroke }),
    ...(b.dash !== undefined && okDash(b.dash) && { dash: b.dash }),
    ...(okLayer(b.layer) && { layer: b.layer }),
  };
}

/** Merge authored `groups:` from a module definition into its flattened groups (dropping vanished I/O members). */
function mergeAuthoredGroups(mGroups, blocks, expandedGroups) {
  const groups = copyIntoNullProto(expandedGroups);
  if (!isObj(mGroups)) return groups;

  const candidates = new Map();
  for (const [gn, g] of Object.entries(mGroups)) {
    if (!isObj(g) || Object.hasOwn(groups, gn) || Object.hasOwn(blocks, gn)) continue;
    const rawMembers = [];
    const seen = new Set();
    for (const k of ['members', 'groups']) {
      if (!Array.isArray(g[k])) continue;
      for (const m of g[k]) {
        if (typeof m === 'string' && !seen.has(m)) { seen.add(m); rawMembers.push(m); }
      }
    }
    candidates.set(gn, { g, rawMembers });
  }

  // Keep only members that resolve to a block, expanded sub-group, or surviving authored group; prune empty authored groups
  const alive = new Set(candidates.keys());
  const resolved = new Map();
  for (let changed = true; changed;) {
    changed = false;
    for (const gn of [...alive]) {
      const { rawMembers } = candidates.get(gn);
      const members = rawMembers.filter((m) => m !== gn && (Object.hasOwn(blocks, m) || Object.hasOwn(groups, m) || alive.has(m)));
      if (!members.length) { alive.delete(gn); resolved.delete(gn); changed = true; }
      else resolved.set(gn, members);
    }
  }

  for (const gn of alive) {
    const { g } = candidates.get(gn);
    groups[gn] = {
      label: typeof g.label === 'string' ? g.label : gn,
      members: resolved.get(gn),
      ...(g.fill !== undefined && okColour(g.fill) && { fill: g.fill }),
      ...(g.stroke !== undefined && okColour(g.stroke) && { stroke: g.stroke }),
      ...(g.dash !== undefined && okDash(g.dash) && { dash: g.dash }),
      ...(okLayer(g.layer) && { layer: g.layer }),
    };
  }
  return groups;
}

function validateModules(mods, root, defaults, report) {
  const bad = new Set();
  const rootTypes = copyIntoNullProto(defaults.types);
  if (isObj(root.types)) for (const [k, v] of Object.entries(root.types)) rootTypes[k] = v;

  // Build lightweight interface summaries once (CI-42) so standalone validation never materializes descendants (C-12)
  const summaries = Object.create(null);
  for (const [mn, m] of Object.entries(mods)) {
    const mp = ['modules', mn];
    if (badName(mn)) report('bad-name', `'${mn}' is not a valid module name (${BAD_NAME_HINT})`, mp);
    if (Object.hasOwn(REGISTRY, mn) || Object.hasOwn(rootTypes, mn)) bad.add(mn);   // the clash is reported by parse
    if (!isObj(m)) { report('bad-structure', `module '${mn}' must be a mapping with inputs, outputs, blocks, nets`, mp); bad.add(mn); continue; }
    summaries[mn] = { inputs: m.inputs, outputs: m.outputs };
    for (const k of Object.keys(m)) {
      if (!MODULE_KEYS.includes(k)) {
        report('bad-module', `module '${mn}': '${k}' is not allowed in a module`, [...mp, k], { valid: MODULE_KEYS });
        bad.add(mn);
      }
    }
  }

  // instance references (collapsed or expanded) must form a DAG no deeper than MAX_DEPTH (iterative DFS avoids stack overflow)
  const directDeps = new Map();
  const depsOf = (mn) => {
    let list = directDeps.get(mn);
    if (!list) {
      const blks = isObj(mods[mn]?.blocks) ? mods[mn].blocks : {};
      list = [...new Set(Object.values(blks).map((b) => (isObj(b) ? b.type : null)).filter((t) => typeof t === 'string' && Object.hasOwn(mods, t)))];
      directDeps.set(mn, list);
    }
    return list;
  };
  const depth = new Map();
  const visitState = new Map();   // 1 = active on stack, 2 = done
  const stack = [];
  const stackPos = new Map();
  for (const start of Object.keys(mods)) {
    if (!isObj(mods[start]) || visitState.get(start) === 2) continue;
    const frames = [{ mn: start, deps: depsOf(start), idx: 0, maxChild: 0 }];
    visitState.set(start, 1);
    stackPos.set(start, stack.length);
    stack.push(start);
    while (frames.length) {
      const top = frames[frames.length - 1];
      if (top.idx < top.deps.length) {
        const child = top.deps[top.idx++];
        if (!isObj(mods[child])) continue;
        const st = visitState.get(child) ?? 0;
        if (st === 1) {
          const cyc = [...stack.slice(stackPos.get(child)), child];
          report('module-cycle', `module '${child}' instantiates itself: ${cyc.join(' -> ')}`, ['modules', child]);
          for (const x of cyc) bad.add(x);
          top.maxChild = Infinity;
        } else if (st === 2) {
          top.maxChild = Math.max(top.maxChild, depth.get(child));
        } else {
          visitState.set(child, 1);
          stackPos.set(child, stack.length);
          stack.push(child);
          frames.push({ mn: child, deps: depsOf(child), idx: 0, maxChild: 0 });
        }
      } else {
        frames.pop();
        stack.pop();
        stackPos.delete(top.mn);
        visitState.set(top.mn, 2);
        const d = 1 + top.maxChild;
        if (d > MAX_DEPTH && d !== Infinity) {
          report('module-depth', `module '${top.mn}': modules nest ${d} levels deep (max ${MAX_DEPTH})`, ['modules', top.mn]);
          bad.add(top.mn);
        }
        depth.set(top.mn, d);
        if (frames.length) frames[frames.length - 1].maxChild = Math.max(frames[frames.length - 1].maxChild, d);
      }
    }
  }

  // Share one _skip Set across all sub-parses so spec.mjs's IFACES WeakMap reuses computed interface summaries (CI-42)
  const skipAll = new Set(Object.keys(summaries));

  // validate each module once against interface summaries only (no recursive flattening of collapsed hierarchies)
  for (const [mn] of [...depth].sort((a, b) => a[1] - b[1])) {
    if (bad.has(mn)) continue;
    const { inputs, outputs, blocks, nets, types: mt, groups: mg } = mods[mn];
    const usedMods = depsOf(mn);
    // only include all summaries when a block has an unknown type, so typo suggestions still find module names
    const hasUnknownType = isObj(blocks) && Object.values(blocks).some((b) => {
      const t = isObj(b) ? b.type : null;
      return typeof t === 'string' && !Object.hasOwn(REGISTRY, t) && !Object.hasOwn(rootTypes, t)
        && !(isObj(mt) && Object.hasOwn(mt, t)) && !Object.hasOwn(mods, t);
    });
    const refMods = Object.create(null);
    if (hasUnknownType) {
      for (const k of Object.keys(summaries)) refMods[k] = summaries[k];
    } else {
      for (const d of usedMods) if (Object.hasOwn(summaries, d)) refMods[d] = summaries[d];
    }
    const refKeys = Object.keys(refMods);
    const specObj = {
      inputs, outputs, blocks, nets,
      ...(mt !== undefined && { types: mt }),
      ...(mg !== undefined && { groups: mg }),
      ...(refKeys.length > 0 && { modules: refMods }),
    };
    const r = parse(specObj, { defaults: { types: rootTypes }, _skip: skipAll, _nested: true });
    for (const d of r.errors) {
      report(d.code, `module '${mn}': ${d.message}`, ['modules', mn, ...unfmtPath(d.path)], { valid: d.valid, suggestion: d.suggestion, driver: d.driver });
    }
    for (const d of r.warnings) {
      if (d.code === 'unknown-key' || d.code === 'empty-group') {
        report(d.code, `module '${mn}': ${d.message}`, ['modules', mn, ...unfmtPath(d.path)], { severity: 'warning', valid: d.valid, suggestion: d.suggestion });
      }
    }
    if (r.errors.length) bad.add(mn);
  }
  return { bad, summaries, skipAll };
}

/** Bottom-up DP size estimate for expanding a module (without allocating any blocks/nets/groups). */
function computeModuleSize(mn, mods, bad, cache) {
  if (cache.has(mn)) return cache.get(mn);
  const M = mods[mn];
  let blocks = 0;
  let nets = Array.isArray(M.nets) ? M.nets.length : 0;
  let groups = isObj(M.groups) ? Object.keys(M.groups).length : 0;
  if (isObj(M.blocks)) {
    for (const b of Object.values(M.blocks)) {
      const sub = expandedModuleName(b, mods, bad);
      if (sub) {
        const s = computeModuleSize(sub, mods, bad, cache);
        blocks += s.blocks;
        nets += s.nets;
        groups += 1 + s.groups;
      } else {
        blocks += 1;
      }
    }
  }
  const size = { blocks, nets, groups };
  cache.set(mn, size);
  return size;
}

/** Partition a module's inner nets into unprefixed internal nets, input fan-out, and output drivers. */
function indexInnerNets(innerNets, ins, outs) {
  const fan = new Map(), drv = new Map(), internal = [];
  for (const entry of innerNets) {
    const n = entry.n;
    if (!n) continue;
    const isIn = ins.has(n.from.ref);
    const tos = [];
    for (const t of n.tos) {
      if (outs.has(t.ref)) mapPush(drv, t.ref, { src: n.from, isIn, ws: t.sl, tail: n.tail, style: n.style });
      else tos.push(t);
    }
    if (!tos.length) continue;
    if (isIn) mapPush(fan, n.from.ref, { fromSl: n.from.sl, tos, tail: n.tail, style: n.style });
    else internal.push({ raw: null, n: { ...n, tos }, i: null, touched: true });
  }
  return { fan, drv, internal };
}

function validatePortSlice(ep, portWidth, num, path, quiet, report) {
  const sl = ep.sl;
  if (!sl) return true;
  if (sl.invalid === 'reversed') {
    if (!quiet) report('bad-slice', `net #${num}: slice '${formatEndpoint(ep)}' must be [hi:lo] with hi >= lo`, path);
    return false;
  }
  if (sl.invalid === 'malformed') {
    if (!quiet) report('bad-slice', `net #${num}: '${formatEndpoint(ep)}' has a malformed slice; use name[7:0] or name[3]`, path);
    return false;
  }
  if (okWidth(portWidth) && sl.hi >= portWidth) {
    if (!quiet) report('bad-slice', `net #${num}: '${formatEndpoint(ep)}' is out of range; '${ep.ref}' is ${portWidth} bits wide`, path);
    return false;
  }
  return true;
}

/** Collect all outer drivers of `u.<in>`, validating input slices and detecting bit-overlapping multi-drivers (C-54). */
function collectOuterDrivers(slotIndices, slots, portAt, ins, quiet, report) {
  const outerDrv = new Map();
  const drivenRanges = new Map();
  const badTargets = new Set();

  for (const slotIdx of slotIndices) {
    for (const entry of slots[slotIdx]) {
      const n = entry.n;
      if (!n) continue;
      const path = ['nets', entry.i];
      const num = entry.i + 1;
      for (const t of n.tos) {
        const a = portAt(t);
        if (a === null || !ins.has(a)) continue;
        const wIn = ins.get(a);
        if (!validatePortSlice(t, wIn, num, path, quiet, report)) {
          badTargets.add(t);
          continue;
        }
        const rng = portRange(t.sl, wIn);
        const existing = drivenRanges.get(a) ?? [];
        const overlaps = rng && existing.some((r) => r.lo <= rng.hi && rng.lo <= r.hi);
        if (overlaps) {
          if (!quiet) report('multi-driver', `net #${num}: '${formatEndpoint(t)}' is driven by more than one net`, path);
          badTargets.add(t);
          continue;
        }
        if (rng) mapPush(drivenRanges, a, rng);
        mapPush(outerDrv, a, { from: n.from, ts: t.sl, range: rng, tail: n.tail, style: n.style, i: entry.i });
      }
    }
  }
  return { outerDrv, badTargets };
}

/** Resolve all drivers of output port `y` (with optional read slice), recursing through chained pass-throughs (C-52, CI-28). */
function resolveOutputDrivers(y, readSlice, visiting, ctx, meta) {
  const { u, ins, outs, drv, outerDrv, portAt, quiet, report, cycleReported } = ctx;
  const wOut = outs.get(y);
  const S = portRange(readSlice, wOut);
  const out = [];

  for (const d of drv.get(y) ?? []) {
    const T = portRange(d.ws, wOut);
    if (!T || !S) continue;
    const ovLo = Math.max(T.lo, S.lo);
    const ovHi = Math.min(T.hi, S.hi);
    if (ovLo > ovHi) continue;

    const drvSub = ovLo === T.lo && ovHi === T.hi ? null : makeSlice(ovHi - T.lo, ovLo - T.lo);
    const reqSub = ovLo === S.lo && ovHi === S.hi ? null : makeSlice(ovHi - S.lo, ovLo - S.lo);
    const outSliced = Boolean(d.ws || readSlice);

    if (d.isIn) {
      const a = d.src.ref;
      const wIn = ins.get(a);
      const aReadSl = composeSlice(d.src.sl, drvSub);
      const Sa = portRange(aReadSl, wIn);
      if (!Sa) continue;

      for (const o of outerDrv.get(a) ?? []) {
        const Ta = o.range;
        if (!Ta) continue;
        const ovALo = Math.max(Ta.lo, Sa.lo);
        const ovAHi = Math.min(Ta.hi, Sa.hi);
        if (ovALo > ovAHi) continue;

        const oSrcSub = ovALo === Ta.lo && ovAHi === Ta.hi ? null : makeSlice(ovAHi - Ta.lo, ovALo - Ta.lo);
        const oDstSub = ovALo === Sa.lo && ovAHi === Sa.hi ? null : makeSlice(ovAHi - Sa.lo, ovALo - Sa.lo);
        const targetSub = composeSlice(reqSub, oDstSub);
        const ptSliced = outSliced || Boolean(o.ts || aReadSl);
        const prevY = portAt(o.from);

        if (prevY !== null) {
          if (!outs.has(prevY)) continue;
          if (visiting.has(prevY)) {
            if (!quiet && !cycleReported.has(prevY)) {
              cycleReported.add(prevY);
              report('module-cycle', `net #${meta.num}: combinational pass-through cycle through '${u}.${prevY}'`, meta.path);
            }
            continue;
          }
          const prevReadSl = o.from.sl?.invalid ? o.from.sl : composeSlice(o.from.sl, oSrcSub);
          if (prevReadSl?.invalid) continue;
          const nextVisiting = new Set(visiting);
          nextVisiting.add(prevY);
          for (const up of resolveOutputDrivers(prevY, prevReadSl, nextVisiting, ctx, meta)) {
            const upSliced = up.sliced || ptSliced;
            const combinedTsl = composeSlice(targetSub, up.tsl);
            const combinedTail = joinTails(o.tail, joinTails(d.tail, up.tail, upSliced), upSliced);
            const portWidth = !upSliced && !combinedTsl && !up.from.sl ? (up.portWidth ?? wOut) : null;
            out.push({ from: up.from, tsl: combinedTsl, tail: combinedTail, style: o.style || d.style || up.style, portWidth, sliced: upSliced });
          }
        } else {
          const fromSl = o.from.sl?.invalid ? o.from.sl : composeSlice(o.from.sl, oSrcSub);
          const portWidth = !ptSliced && !targetSub && !fromSl ? wOut : null;
          out.push({
            from: { ref: o.from.ref, sl: fromSl },
            tsl: targetSub,
            tail: joinTails(o.tail, d.tail, ptSliced),
            style: o.style || d.style,
            portWidth,
            sliced: ptSliced,
          });
        }
      }
      continue;
    }

    const fromSl = composeSlice(d.src.sl, drvSub);
    const srcEp = prefixEp(u, d.src);
    const portWidth = !outSliced && !fromSl && !reqSub ? wOut : null;
    out.push({ from: { ref: srcEp.ref, sl: fromSl }, tsl: reqSub, tail: d.tail, style: d.style, portWidth, sliced: outSliced });
  }
  return out;
}

function rewriteNetForInstance(entry, ctx) {
  const { u, mn, ins, outs, fan, badTargets, portAt, parentInputs, parentOutputs, quiet, report } = ctx;
  const n = entry.n;
  if (!n || (portAt(n.from) === null && !n.tos.some((t) => portAt(t) !== null))) return [entry];

  const path = ['nets', entry.i];
  const num = entry.i + 1;
  if (!quiet) {
    if (n.hasEmptyTarget) report('bad-ref', `net #${num}: empty target in '${n.rawToList}'`, path);
    if (!n.from.ref) {
      report('bad-ref', `net #${num}: '' is not 'name' or 'block.port'`, path);
      return [];
    }
  } else if (!n.from.ref) {
    return [];
  }

  const unknown = (p, dir, list) => {
    if (!quiet) report('unknown-port', `net #${num}: module instance '${u}' (${mn}) has no ${dir} port '${p}'`, path, { valid: list, suggestion: closest(p, list) });
  };

  const y = portAt(n.from);
  let srcs;
  let fromExplicitMismatch = false;
  let knownSrcW = null;

  if (y === null) {
    srcs = [{ from: n.from, tsl: null, tail: n.tail, style: n.style, portWidth: null, sliced: false }];
    if (n.from.sl && !n.from.sl.invalid) knownSrcW = n.from.sl.width;
    else if (!quiet && !n.from.ref.includes('.') && parentInputs.has(n.from.ref)) knownSrcW = parentInputs.get(n.from.ref);
  } else if (!outs.has(y)) {
    unknown(y, 'output', [...outs.keys()]);
    return [];
  } else {
    const wOut = outs.get(y);
    if (!validatePortSlice(n.from, wOut, num, path, quiet, report)) return [];
    const effOutW = n.from.sl ? n.from.sl.width : wOut;
    knownSrcW = effOutW;
    if (n.tail.width != null && okWidth(effOutW) && n.tail.width !== effOutW) {
      if (!quiet) report('width-mismatch', `net #${num}: '${formatEndpoint(n.from)}' is ${effOutW} bits wide but the net says ${n.tail.width}`, path);
      fromExplicitMismatch = true;
    }
    const resolved = resolveOutputDrivers(y, n.from.sl, new Set([y]), ctx, { num, path });
    srcs = resolved.map((s) => {
      const sliced = s.sliced || Boolean(n.from.sl || s.tsl);
      let tail = joinTails(n.tail, s.tail, sliced);
      if (!sliced && !fromExplicitMismatch && okWidth(s.portWidth)) tail = withWidth(tail, s.portWidth);
      return { from: s.from, tsl: s.tsl, tail, style: n.style || s.style };
    });
    // If output has no internal driver, still check declared width against known outer targets
    if (!srcs.length && !quiet && !fromExplicitMismatch && n.tail.width == null && okWidth(effOutW)) {
      for (const t of n.tos) {
        if (portAt(t) !== null) continue;
        const dstW = t.sl && !t.sl.invalid ? t.sl.width : !t.ref.includes('.') && parentOutputs.has(t.ref) ? parentOutputs.get(t.ref) : null;
        if (okWidth(dstW) && dstW !== effOutW) {
          report('width-mismatch', `net #${num}: '${formatEndpoint(n.from)}' is ${effOutW} bits wide but '${formatEndpoint(t)}' is ${dstW}`, path);
        }
      }
    }
  }

  // Pre-validate module-input targets once per net (avoiding duplicate errors when srcs has multiple drivers)
  const targetMeta = new Map();
  for (const t of n.tos) {
    const a = portAt(t);
    if (a === null) continue;
    if (!ins.has(a)) {
      unknown(a, 'input', [...ins.keys()]);
      targetMeta.set(t, { skip: true });
      continue;
    }
    if (badTargets.has(t)) {
      targetMeta.set(t, { skip: true });
      continue;
    }
    const wIn = ins.get(a);
    const effInW = t.sl ? t.sl.width : wIn;
    let explicitMismatch = fromExplicitMismatch;
    if (n.tail.width != null && okWidth(effInW) && n.tail.width !== effInW) {
      if (!quiet && !explicitMismatch) {
        report('width-mismatch', `net #${num}: '${formatEndpoint(t)}' is ${effInW} bits wide but the net says ${n.tail.width}`, path);
      }
      explicitMismatch = true;
    }
    const fanList = fan.get(a) ?? [];
    const checkedByEmittedWidth = !t.sl && srcs.some((s) => !s.tsl && fanList.some((f) => !f.fromSl));
    if (!quiet && !explicitMismatch && n.tail.width == null && !checkedByEmittedWidth && okWidth(knownSrcW) && okWidth(effInW) && knownSrcW !== effInW) {
      report('width-mismatch', `net #${num}: '${formatEndpoint(n.from)}' is ${knownSrcW} bits wide but '${formatEndpoint(t)}' is ${effInW}`, path);
    }
    targetMeta.set(t, { skip: false, a, wIn, fanList, explicitMismatch });
  }

  const out = [];
  for (const s of srcs) {
    const base = { from: s.from, tos: [], tail: s.tail, style: s.style, rawToList: '', hasEmptyTarget: false };
    let baseWidth = base.tail.width;
    for (const t of n.tos) {
      const a = portAt(t);
      if (a === null) {
        const sl = t.sl?.invalid ? t.sl : composeSlice(t.sl, s.tsl);
        base.tos.push({ ref: t.ref, sl });
        continue;
      }
      const meta = targetMeta.get(t);
      if (!meta || meta.skip) continue;

      const TaBase = portRange(t.sl, meta.wIn);
      const Ta = composeSlice(TaBase, s.tsl);
      if (!Ta) continue;

      for (const f of meta.fanList) {
        const Sa = portRange(f.fromSl, meta.wIn);
        if (!Sa) continue;
        const ovLo = Math.max(Ta.lo, Sa.lo);
        const ovHi = Math.min(Ta.hi, Sa.hi);
        if (ovLo > ovHi) continue;

        const srcSub = ovLo === Ta.lo && ovHi === Ta.hi ? null : makeSlice(ovHi - Ta.lo, ovLo - Ta.lo);
        const dstSub = ovLo === Sa.lo && ovHi === Sa.hi ? null : makeSlice(ovHi - Sa.lo, ovLo - Sa.lo);
        const fsl = s.from.sl?.invalid ? s.from.sl : composeSlice(s.from.sl, srcSub);
        const tos = f.tos.map((it) => ({ ref: prefixEp(u, it).ref, sl: composeSlice(it.sl, dstSub) }));

        const sliced = Boolean(f.fromSl || t.sl || s.tsl);
        const joinedTail = joinTails(s.tail, f.tail, sliced);
        const attachW = !sliced && !meta.explicitMismatch && okWidth(meta.wIn) ? meta.wIn : null;
        const finalTail = attachW != null ? withWidth(joinedTail, attachW) : joinedTail;
        const finalStyle = s.style || f.style;

        const canMergeIntoBase = !srcSub && !f.style && !f.tail.label && f.tail.widthRaw == null
          && (attachW == null || baseWidth == null || baseWidth === attachW);
        if (canMergeIntoBase) {
          if (attachW != null && base.tail.widthRaw == null) {
            base.tail = withWidth(base.tail, attachW);
            baseWidth = attachW;
          }
          base.tos.push(...tos);
        } else {
          out.push({ from: { ref: s.from.ref, sl: fsl }, tos, tail: finalTail, style: finalStyle, rawToList: '', hasEmptyTarget: false });
        }
      }
    }
    if (base.tos.length) out.unshift(base);
  }
  return out.map((rewritten) => ({ raw: null, n: rewritten, i: entry.i, touched: true }));
}

/** expandModules(root, report, {defaults, skip}): returns a new root where every `expand: true` instance is inlined.
 *  Validates the modules first unless `skip` (the set of broken modules, passed by the standalone sub-parse) is given. */
export function expandModules(root, report, { defaults = {}, skip } = {}) {
  const mods = root.modules;
  if (!isObj(mods)) {
    if (!skip) report('bad-structure', "'modules' must be a mapping of name: {inputs, outputs, blocks, nets}", ['modules']);
    return root;
  }
  const validated = skip ? { bad: skip, summaries: null, skipAll: skip } : validateModules(mods, root, defaults, report);
  const { bad } = validated;
  // short-circuit when every declared module is skipped (e.g., standalone interface-summary validation)
  if (skip && Object.keys(mods).every((k) => bad.has(k))) return root;
  if (!isObj(root.blocks) || (root.nets !== undefined && !Array.isArray(root.nets))) return root;   // parse reports the bad structure

  const rootTypes = copyIntoNullProto(defaults.types);
  if (isObj(root.types)) for (const [k, v] of Object.entries(root.types)) rootTypes[k] = v;

  // Per-module scoped types: lazily initialized even when root.types is absent (C-13) and scoped per module (CI-22)
  let mergedTypes = isObj(root.types) ? copyIntoNullProto(root.types) : root.types;
  const reservedTypes = new Set([
    ...Object.keys(REGISTRY),
    ...Object.keys(mods),
    ...(isObj(defaults.types) ? Object.keys(defaults.types) : []),
    ...(isObj(root.types) ? Object.keys(root.types) : []),
  ]);
  const registerModuleTypes = (mn, mTypes) => {
    const localMap = new Map();
    if (!isObj(mTypes)) return localMap;
    const entries = Object.entries(mTypes);
    if (!entries.length) return localMap;
    // If root.types was absent, create a null-prototype types map; if root.types was malformed (non-object), preserve it for spec.mjs
    if (mergedTypes === undefined) mergedTypes = Object.create(null);
    for (const [k] of entries) {
      let scoped = `${mn}/${k}`;
      for (let n = 2; reservedTypes.has(scoped); n++) scoped = `${mn}/${k}_${n}`;
      reservedTypes.add(scoped);
      localMap.set(k, scoped);
    }
    if (isObj(mergedTypes)) {
      for (const [k, def] of entries) {
        const scoped = localMap.get(k);
        mergedTypes[scoped] = isObj(def) && typeof def.extends === 'string' && localMap.has(def.extends)
          ? { ...def, extends: localMap.get(def.extends) }
          : def;
      }
    }
    return localMap;
  };

  const sizeCache = new Map();
  const flatCache = new Map();

  const flattenModule = (mn) => {
    if (flatCache.has(mn)) return flatCache.get(mn);
    const M = mods[mn];
    const ins = ioWidthMap(M.inputs);
    const outs = ioWidthMap(M.outputs);
    const localTypes = registerModuleTypes(mn, M.types);

    const rawBlocks = isObj(M.blocks) ? M.blocks : {};
    const rawNets = Array.isArray(M.nets) ? M.nets : [];
    const explicitTargets = new Set();
    for (const line of rawNets) {
      const parsed = parseNet(line);
      if (parsed) for (const t of parsed.tos) explicitTargets.add(t.ref);
    }

    // Rewrite direct block type references to scoped type names and synthesize clk: <module_input> nets (C-15)
    const scopedBlocks = Object.create(null);
    const modNets = [...rawNets];
    for (const [k, v] of Object.entries(rawBlocks)) {
      if (expandedModuleName(v, mods, bad) || !isObj(v)) {
        scopedBlocks[k] = v;
        continue;
      }
      let copy = v;
      if (typeof v.type === 'string' && localTypes.has(v.type)) {
        copy = { ...copy, type: localTypes.get(v.type) };
      }
      const effClk = resolveBlockClk(v, M.types, rootTypes);
      if (effClk !== null && ins.has(effClk)) {
        copy = { ...copy, clk: true };
        if (!explicitTargets.has(`${k}.clk`)) modNets.push(`${effClk} -> ${k}.clk`);
      }
      scopedBlocks[k] = copy;
    }

    const inner = flattenScope(scopedBlocks, modNets, true, null, ins, outs);
    const groups = mergeAuthoredGroups(M.groups, inner.blocks, inner.groups);
    const childMembers = new Set();
    for (const d of Object.values(groups)) for (const m of d.members) childMembers.add(m);
    const topMembers = [...Object.keys(inner.blocks), ...Object.keys(groups)].filter((m) => !childMembers.has(m));
    const { fan, drv, internal } = indexInnerNets(inner.nets, ins, outs);
    const cached = { blocks: inner.blocks, groups, topMembers, ins, outs, fan, drv, internal };
    flatCache.set(mn, cached);
    return cached;
  };

  const flattenScope = (blocks0, nets0, quiet, budget, parentInputs, parentOutputs) => {
    const blocks = Object.create(null);
    const groups = Object.create(null);
    const extra = [];
    const expanded = [];
    const expandedSet = new Set();

    for (const [u, b] of Object.entries(blocks0)) {
      const mn = expandedModuleName(b, mods, bad);
      if (!mn) { blocks[u] = b; continue; }
      if (!quiet) validateInstanceOptions(u, b, report);
      if (budget) {
        const sz = computeModuleSize(mn, mods, bad, sizeCache);
        if (budget.blocks + sz.blocks > MAX_EXPANDED_BLOCKS
          || budget.nets + sz.nets > MAX_EXPANDED_NETS
          || budget.groups + 1 + sz.groups > MAX_EXPANDED_GROUPS) {
          report(
            'module-size',
            `expanding instance '${u}' (${mn}) exceeds the expansion limit (max ${MAX_EXPANDED_BLOCKS} blocks, ${MAX_EXPANDED_NETS} nets, ${MAX_EXPANDED_GROUPS} groups)`,
            ['blocks', u],
          );
          blocks[u] = b;
          continue;
        }
        budget.blocks += sz.blocks;
        budget.nets += sz.nets;
        budget.groups += 1 + sz.groups;
      }
      expanded.push([u, mn, b]);
      expandedSet.add(u);
    }

    // parse outer nets once and index slots by expanded instance name
    const slots = nets0.map((line, i) => [{ raw: line, n: parseNet(line), i, touched: false }]);
    const byInst = new Map();
    if (expanded.length) {
      for (let idx = 0; idx < slots.length; idx++) {
        indexNetForInstances(slots[idx][0].n, idx, expandedSet, byInst);
      }
    }

    let liveNets = slots.length;
    const remainingExpanded = new Set(expandedSet);
    for (const [u, mn, instDef] of expanded) {
      remainingExpanded.delete(u);
      const mod = flattenModule(mn);
      const rename = (r) => `${u}/${r}`;

      for (const [k, v] of Object.entries(mod.blocks)) {
        if (!quiet && Object.hasOwn(blocks0, rename(k))) {
          report('duplicate', `block '${rename(k)}' clashes with a block of expanded instance '${u}'`, ['blocks', rename(k)]);
        }
        blocks[rename(k)] = v;
      }
      for (const [g, d] of Object.entries(mod.groups)) {
        groups[rename(g)] = { ...d, members: d.members.map(rename) };
      }
      groups[u] = makeInstanceGroup(u, mn, instDef, mod.topMembers.map(rename));

      for (const entry of mod.internal) {
        const n = entry.n;
        extra.push({ raw: null, n: { ...n, from: prefixEp(u, n.from), tos: n.tos.map((t) => prefixEp(u, t)) }, i: null, touched: true });
      }
      liveNets += mod.internal.length;

      const touchedSlots = [...new Set(byInst.get(u) ?? [])].sort((a, b) => a - b);
      if (!touchedSlots.length) continue;

      const portAt = (e) => (e.ref.startsWith(`${u}.`) ? e.ref.slice(u.length + 1) : null);
      const { outerDrv, badTargets } = collectOuterDrivers(touchedSlots, slots, portAt, mod.ins, quiet, report);
      const ctx = {
        u, mn, ins: mod.ins, outs: mod.outs, fan: mod.fan, drv: mod.drv,
        outerDrv, badTargets, portAt, parentInputs, parentOutputs, quiet, report,
        cycleReported: new Set(),
      };

      let hitNetLimit = false;
      for (const slotIdx of touchedSlots) {
        const prevLen = slots[slotIdx].length;
        const nextSlot = [];
        for (const entry of slots[slotIdx]) {
          const rewritten = rewriteNetForInstance(entry, ctx);
          for (const item of rewritten) {
            if (budget && liveNets - prevLen + nextSlot.length + 1 > MAX_EXPANDED_NETS) {
              if (!hitNetLimit) {
                hitNetLimit = true;
                report('module-size', `expanding instance '${u}' (${mn}) exceeds the expansion net limit (max ${MAX_EXPANDED_NETS} nets)`, ['blocks', u]);
              }
              break;
            }
            nextSlot.push(item);
            if (item.touched && remainingExpanded.size) {
              indexNetForInstances(item.n, slotIdx, remainingExpanded, byInst);
            }
          }
          if (hitNetLimit) break;
        }
        liveNets += nextSlot.length - prevLen;
        slots[slotIdx] = nextSlot;
        if (hitNetLimit) break;
      }
    }

    const flatNets = [];
    for (const slot of slots) for (const entry of slot) flatNets.push(entry);
    for (const entry of extra) flatNets.push(entry);
    return { blocks, nets: flatNets, groups };
  };

  let baseBlocks = 0;
  for (const b of Object.values(root.blocks)) if (!expandedModuleName(b, mods, bad)) baseBlocks++;
  const initialBudget = {
    blocks: baseBlocks,
    nets: (root.nets ?? []).length,
    groups: isObj(root.groups) ? Object.keys(root.groups).length : 0,
  };
  const rootInputs = ioWidthMap(root.inputs);
  const rootOutputs = ioWidthMap(root.outputs);
  const res = flattenScope(root.blocks, root.nets ?? [], false, initialBudget, rootInputs, rootOutputs);
  let groups = root.groups;
  if (Object.keys(res.groups).length && (groups === undefined || isObj(groups))) {
    groups = copyIntoNullProto(root.groups);
    for (const [g, d] of Object.entries(res.groups)) {
      if (Object.hasOwn(groups, g)) report('duplicate', `group '${g}' has the same name as an expanded module instance`, ['groups', g]);
      else groups[g] = d;
    }
  }
  const outNets = res.nets.map((x) => (x.touched ? formatNet(x.n) : x.raw));
  const netOrigins = res.nets.map((x) => x.i);
  return {
    ...root,
    blocks: res.blocks,
    nets: outNets,
    netOrigins,
    ...(groups !== undefined && { groups }),
    ...(mergedTypes !== undefined && { types: mergedTypes }),
  };
}
