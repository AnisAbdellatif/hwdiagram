// Reusable sub-circuits: validate `modules:` and flatten `expand: true` instances into plain blocks, nets and groups.
//
// Diagnostics have one owner each: module validation owns a definition, the collapsed pre-pass (the authored root parsed
// with every instance as a box) owns the authored root, and parse()'s pass over the expanded spec reports only what maps
// to neither, at the definition path (see expandedOwner). Expansion runs only when the pre-pass found no error.
import { parse } from './spec.mjs';
import { MODULE_KEYS, COMMON_KEYS, okLayer, isObj, okWidth, badName, BAD_NAME_HINT, splitTopLevelCommas } from './grammar.mjs';
import { REGISTRY } from './registry.mjs';

export { MODULE_KEYS };
export const MAX_DEPTH = 8;
export const MAX_EXPANDED_BLOCKS = 2000;
export const MAX_EXPANDED_NETS = 8000;
export const MAX_EXPANDED_GROUPS = 2000;
const LIMIT = { blocks: MAX_EXPANDED_BLOCKS, nets: MAX_EXPANDED_NETS, groups: MAX_EXPANDED_GROUPS };
// temporary work (memoised module copies, pass-through pieces, scans); generous, independent of the output limits
const MAX_STEPS = 200_000;
/** Expansion metadata handed to parse(): Symbol-keyed so an authored spec can never forge it. */
export const EXPANSION = Symbol('hwdiagram.expansion');
// root sections whose diagnostics the collapsed pre-pass owns
const PRE_OWNED = new Set(['inputs', 'outputs', 'blocks', 'nets', 'types', 'clock', 'groups']);
const OVERFLOW = Symbol('overflow');

const STYLE_WORDS = ['dashed', 'bidir', 'thick'];
const NET_RE = /^\s*(\S*?)\s*->\s*((?:[^:[]|\[[^\]]*\])*?)\s*(?::\s*(.*))?$/s;
const SLICE_RE = /^\[(\d+)(?::(\d+))?\]$/;
const TAIL_WIDTH_RE = /^([-+]?\d*\.?\d+)(?=\s|$)\s*(.*)$/s;
const EMPTY_TAIL = Object.freeze({ width: null, widthRaw: null, label: '' });

function makeSlice(hi, lo) {
  return { hi, lo, width: hi - lo + 1, text: hi === lo ? `[${hi}]` : `[${hi}:${lo}]` };
}

function parseSlice(sl) {
  if (!sl) return null;
  const m = SLICE_RE.exec(sl);
  if (!m) return { invalid: 'malformed', text: sl };
  const hi = Number(m[1]), lo = Number(m[2] ?? m[1]);
  if (!Number.isSafeInteger(hi) || !Number.isSafeInteger(lo) || lo > hi) return { invalid: 'bad', text: sl };
  return makeSlice(hi, lo);
}

/** Compose an outer slice (or null for whole bus) with a sub-slice relative to bit 0 of the outer slice. */
function composeSlice(base, sub) {
  if (!sub) return base;
  if (!base) return sub;
  return makeSlice(base.lo + sub.hi, base.lo + sub.lo);
}

/** Effective bit range [hi:lo] of a port of width `portWidth` with optional slice `sl`. */
function portRange(sl, portWidth) {
  if (sl) return sl;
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

/** Prepend effective width when a label starts with a numeric token so spec.mjs does not reparse it as a width. */
function ensureUnambiguousTail(tail, effWidth) {
  if (tail.widthRaw == null && tail.label && TAIL_WIDTH_RE.test(tail.label) && okWidth(effWidth)) {
    return withWidth(tail, effWidth);
  }
  return tail;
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

// Pass-through piece metadata: the nearest line to the sink wins label, width and style; any slice drops widths.
const meta = (tail, style, sliced) => ({ label: tail.label, widthRaw: tail.widthRaw, width: tail.width, style, sliced });
const joinMeta = (a, b, sliced = false) => ({
  label: a.label || b.label,
  widthRaw: a.widthRaw ?? b.widthRaw,
  width: a.widthRaw != null ? a.width : b.width,
  style: a.style || b.style,
  sliced: a.sliced || b.sliced || sliced,
});
const tailOf = (m) => joinTails(m, EMPTY_TAIL, m.sliced);

function parseNet(line) {
  if (isObj(line)) {
    const e = Object.entries(line);
    if (e.length !== 1 || (e[0][1] !== null && typeof e[0][1] === 'object')) return null;
    line = `${e[0][0]}: ${e[0][1] ?? ''}`;
  }
  if (typeof line !== 'string') return null;
  let style = '';
  const stripped = line.replace(/\s*(\{([^{}]*)\})\s*$/, (all, full, body, off, whole) => {
    const items = splitTopLevelCommas(body).map((x) => x.trim()).filter(Boolean);
    // match spec.mjs: after ': label', braces without style words are label text (e.g. Verilog {hdr, data})
    if (whole.slice(0, off).replace(/\[[^\]]*\]/g, '').includes(':')
      && !items.some((it) => STYLE_WORDS.includes(it) || /^colou?r\s*=/.test(it))) return all;
    style = full;
    return '';
  });
  const m = NET_RE.exec(stripped);
  if (!m) return null;
  const tos = m[2].split(',').map((s) => s.trim()).filter(Boolean).map(parseEndpoint);
  return { from: parseEndpoint(m[1]), tos, tail: parseTail(m[3] ?? ''), style };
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

const keyOf = (code, path) => `${code}\0${path.join('\0')}`;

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

/** One `ports:` list entry as spec.mjs reads it: 'name', 'name:8', {name, width} or {name: width}. */
function portEntry(p) {
  if (isObj(p)) return typeof p.name === 'string' ? { name: p.name, width: p.width } : Object.keys(p).length === 1 ? { name: Object.keys(p)[0], width: Object.values(p)[0] } : { name: null };
  if (typeof p !== 'string') return { name: null };
  const i = p.indexOf(':');
  return i === -1 ? { name: p.trim(), width: undefined } : { name: p.slice(0, i).trim(), width: Number(p.slice(i + 1).trim() || NaN) };
}

/** Inline a module-local type definition directly onto a block so private types never enter root.types. */
function inlineLocalType(v, mTypes, rootTypes) {
  if (!isObj(v) || typeof v.type !== 'string' || !isObj(mTypes) || !Object.hasOwn(mTypes, v.type)) {
    return { block: v, origType: null };
  }
  const origType = v.type;
  const chain = [];
  const seen = new Set();
  let cur = origType;
  while (!Object.hasOwn(REGISTRY, cur)) {
    if (seen.has(cur)) return { block: v, origType: null };
    seen.add(cur);
    const def = (Object.hasOwn(mTypes, cur) ? mTypes[cur] : null)
      ?? (Object.hasOwn(rootTypes, cur) ? rootTypes[cur] : null);
    if (!isObj(def)) return { block: v, origType: null };
    chain.push(def);
    cur = typeof def.extends === 'string' ? def.extends : 'box';
  }
  const base = cur;
  const allowed = new Set([...COMMON_KEYS, ...Object.keys(REGISTRY[base].options)]);
  const merged = {};
  for (const def of chain.reverse()) {
    for (const [k, val] of Object.entries(def)) {
      if (k !== 'extends' && allowed.has(k)) merged[k] = val;
    }
  }
  return { block: { ...merged, ...v, type: base }, origType };
}

/** Merge root groups with expanded module groups, pruning references to omitted empty pass-through wrappers. */
function mergeRootGroups(rootGroups, res, authoredBlocks, report) {
  const hasNew = Object.keys(res.groups).length > 0;
  if (!hasNew && !res.omitted.size) return rootGroups;
  if (rootGroups !== undefined && !isObj(rootGroups)) return rootGroups;

  const groups = copyIntoNullProto(rootGroups);
  for (const g of Object.keys(groups)) {
    if (Object.hasOwn(res.blocks, g) && !Object.hasOwn(authoredBlocks, g)) report('duplicate', `group '${g}' has the same name as a block of an expanded module instance`, ['groups', g]);
  }
  if (res.omitted.size) {
    const pruned = new Set(res.omitted);
    const hadMembers = new Set();
    for (const [gn, g] of Object.entries(groups)) {
      if (isObj(g) && (g.members?.length || g.groups?.length)) hadMembers.add(gn);
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const [gn, g] of Object.entries(groups)) {
        if (!isObj(g)) continue;
        let next = g;
        for (const k of ['members', 'groups']) {
          if (!Array.isArray(g[k])) continue;
          const filtered = g[k].filter((m) => typeof m !== 'string' || !pruned.has(m));
          if (filtered.length !== g[k].length) {
            if (next === g) next = { ...g };
            next[k] = filtered;
          }
        }
        if (next === g) continue;
        groups[gn] = next;
        // a group emptied only by removing generated wrappers vanishes too, without an empty-group warning
        if (!(next.members?.length || next.groups?.length) && hadMembers.has(gn)) {
          delete groups[gn];
          pruned.add(gn);
          changed = true;
        }
      }
    }
  }

  for (const [g, d] of Object.entries(res.groups)) {
    if (Object.hasOwn(groups, g)) report('duplicate', `group '${g}' has the same name as an expanded module instance`, ['groups', g]);
    else groups[g] = d;
  }
  return Object.keys(groups).length || rootGroups !== undefined ? groups : undefined;
}

/** The effective `clk: <name>` of a clocked block (including inherited user types) and whether its ports are custom. */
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
  if (effPorts === undefined) return { name: effClk, custom: false };
  const hasClk = isObj(effPorts) && Object.values(effPorts).some((list) => Array.isArray(list) && list.some((p) => portEntry(p).name === 'clk'));
  return hasClk ? { name: effClk, custom: true } : null;
}

/** An expanded instance's `ports:` may only rearrange its module's ports (same names, same widths). */
function checkPortOverrides(blocks, mods, bad, prefix, report) {
  let errors = 0;
  for (const [u, b] of Object.entries(blocks)) {
    const mn = expandedModuleName(b, mods, bad);
    if (!mn || !isObj(b.ports)) continue;
    const io = new Map([...ioWidthMap(mods[mn].inputs), ...ioWidthMap(mods[mn].outputs)]);
    for (const [side, list] of Object.entries(b.ports)) {
      if (!Array.isArray(list)) continue;
      for (const p of list) {
        const { name, width } = portEntry(p);
        if (name === null) continue;
        const path = [...prefix, 'blocks', u, 'ports', side];
        if (!io.has(name)) {
          report('unknown-port', `block '${u}': '${name}' is not a port of module '${mn}'; an expanded instance can only rearrange its module's ports`, path, { valid: [...io.keys()] });
          errors++;
        } else if (width !== undefined && width !== io.get(name)) {
          report('width-mismatch', `block '${u}': port '${name}' is ${io.get(name)} bits wide in module '${mn}', not ${JSON.stringify(width)}`, path);
          errors++;
        }
      }
    }
  }
  return errors > 0;
}

/** Build the group entry representing an expanded module instance `u` (its options were validated by then). */
function makeInstanceGroup(u, mn, b, members) {
  return {
    label: typeof b.label === 'string' ? b.label : `${u}: ${mn}`,
    members,
    ...(b.fill !== undefined && { fill: b.fill }),
    ...(b.stroke !== undefined && { stroke: b.stroke }),
    ...(b.dash !== undefined && { dash: b.dash }),
    ...(okLayer(b.layer) && { layer: b.layer }),
  };
}

/** Merge authored `groups:` from a module definition into its flattened groups (dropping vanished I/O members). */
function mergeAuthoredGroups(mn, mGroups, inner, report) {
  const { blocks, groupOwner } = inner;
  const groups = copyIntoNullProto(inner.groups);
  if (!isObj(mGroups)) return groups;

  const candidates = new Map();
  for (const [gn, g] of Object.entries(mGroups)) {
    if (!isObj(g)) continue;
    // module validation already rejects clashes with authored names, so a clash here is with a generated name
    if (Object.hasOwn(groups, gn) || Object.hasOwn(blocks, gn)) {
      report('duplicate', `module '${mn}': group '${gn}' has the same name as a block or group of an expanded instance`, ['modules', mn, 'groups', gn]);
      continue;
    }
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
      const members = candidates.get(gn).rawMembers.filter((m) => m !== gn && (Object.hasOwn(blocks, m) || Object.hasOwn(groups, m) || alive.has(m)));
      if (!members.length) { alive.delete(gn); resolved.delete(gn); changed = true; }
      else resolved.set(gn, members);
    }
  }

  for (const gn of alive) {
    const { g } = candidates.get(gn);
    groups[gn] = {
      label: typeof g.label === 'string' ? g.label : gn,
      members: resolved.get(gn),
      ...(g.fill !== undefined && { fill: g.fill }),
      ...(g.stroke !== undefined && { stroke: g.stroke }),
      ...(g.dash !== undefined && { dash: g.dash }),
      ...(okLayer(g.layer) && { layer: g.layer }),
    };
    groupOwner.set(gn, ['modules', mn, 'groups', gn]);
  }
  return groups;
}

function validateModules(mods, rootTypes, report) {
  const bad = new Set();

  // Build lightweight interface summaries once so standalone validation never materializes descendants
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

  // Share one _skip Set across all sub-parses so spec.mjs's IFACES WeakMap reuses computed interface summaries
  const skipAll = new Set(Object.keys(summaries));

  // validate each module once against interface summaries only (no recursive flattening of collapsed hierarchies)
  for (const [mn] of [...depth].sort((a, b) => a[1] - b[1])) {
    if (bad.has(mn)) continue;
    const { inputs, outputs, blocks, nets, types: mt, groups: mg } = mods[mn];
    // only include all summaries when a block has an unknown type, so typo suggestions still find module names
    const hasUnknownType = isObj(blocks) && Object.values(blocks).some((b) => {
      const t = isObj(b) ? b.type : null;
      return typeof t === 'string' && !Object.hasOwn(REGISTRY, t) && !Object.hasOwn(rootTypes, t)
        && !(isObj(mt) && Object.hasOwn(mt, t)) && !Object.hasOwn(mods, t);
    });
    const refMods = Object.create(null);
    for (const k of hasUnknownType ? Object.keys(summaries) : depsOf(mn)) if (Object.hasOwn(summaries, k)) refMods[k] = summaries[k];
    const specObj = {
      inputs, outputs, blocks, nets,
      ...(mt !== undefined && { types: mt }),
      ...(mg !== undefined && { groups: mg }),
      ...(Object.keys(refMods).length > 0 && { modules: refMods }),
    };
    const r = parse(specObj, { defaults: { types: rootTypes }, _skip: skipAll, _nested: true });
    for (const d of r.errors) {
      report(d.code, `module '${mn}': ${d.message}`, ['modules', mn, ...(d._p ?? [])], { valid: d.valid, suggestion: d.suggestion, driver: d.driver });
    }
    for (const d of r.warnings) {
      if (d.code === 'unknown-key' || d.code === 'empty-group') {
        report(d.code, `module '${mn}': ${d.message}`, ['modules', mn, ...d._p], { severity: 'warning', valid: d.valid, suggestion: d.suggestion });
      }
    }
    if (r.errors.length || (isObj(blocks) && checkPortOverrides(blocks, mods, bad, ['modules', mn], report))) bad.add(mn);
  }
  return { bad, summaries, skipAll };
}

/** Parse the authored root with every module instance collapsed to a box and report its diagnostics in the sections
 *  the pre-pass owns. Returns true when it found an error (then nothing is expanded). */
function prePass(root, defaults, summaries, skipAll, report) {
  const specObj = { modules: summaries };
  for (const k of PRE_OWNED) if (root[k] !== undefined) specObj[k] = root[k];
  const r = parse(specObj, { defaults, _skip: skipAll, _nested: true });
  for (const d of [...r.errors, ...r.warnings]) {
    const p = d._p ?? [];
    if (p.length && !PRE_OWNED.has(p[0])) continue;
    report(d.code, d.message, p, { severity: d.severity, valid: d.valid, suggestion: d.suggestion, driver: d.driver });
  }
  return r.errors.length > 0;
}

/** Partition a module's inner nets into internal nets, input fan-out, and output drivers. */
function indexInnerNets(innerNets, ins, outs) {
  const fan = new Map(), drv = new Map(), internal = [];
  let internalNets = 0;
  for (const e of innerNets) {
    const n = e.n;
    if (!n) continue;
    const isIn = ins.has(n.from.ref);
    const tos = [];
    for (const t of n.tos) {
      if (outs.has(t.ref)) mapPush(drv, t.ref, { src: n.from, isIn, ws: t.sl, tail: n.tail, style: n.style });
      else tos.push(t);
    }
    if (!tos.length) continue;
    if (isIn) mapPush(fan, n.from.ref, { fromSl: n.from.sl, tos, tail: n.tail, style: n.style });
    else { internal.push({ n: { ...n, tos }, o: e.o }); internalNets += tos.length; }
  }
  return { fan, drv, internal, internalNets };
}

/** Resolve every expanded output that a line of this scope reads into real-source pieces. A worklist over bit ranges
 *  (no recursion per chain link) substitutes a pending range once every bit it reads is resolved, so long sibling
 *  chains cost linear work and a pass-through reading its own independent bits is no cycle. Ranges still pending at
 *  the fixpoint form true combinational cycles and are reported once per cycle. */
function resolvePorts(parsed, expandedMap, outer, step, reportCycle) {
  const outInst = (ref) => {
    const u = instancePrefixOf(ref);
    return u !== null && expandedMap.has(u) && expandedMap.get(u).mod.outs.has(ref.slice(u.length + 1)) ? u : null;
  };
  const ports = new Map();
  const order = [];
  const need = (key) => { if (!ports.has(key)) { ports.set(key, null); order.push(key); } };
  for (const e of parsed) if (e.n && outInst(e.n.from.ref)) need(e.n.from.ref);

  // initial pieces: real sources, or pending reads of another expanded output (`dep`, bits dlo..dhi)
  for (let i = 0; i < order.length; i++) {
    const key = order[i];
    const u = outInst(key), y = key.slice(u.length + 1), { mod } = expandedMap.get(u), wOut = mod.outs.get(y);
    const segs = [];
    for (const d of mod.drv.get(y) ?? []) {
      step(1);
      const T = portRange(d.ws, wOut);
      const dm = meta(d.tail, d.style, Boolean(d.ws || d.src.sl));
      if (!d.isIn) { segs.push({ lo: T.lo, hi: T.hi, ref: prefixEp(u, d.src).ref, sl: d.src.sl, m: dm }); continue; }
      const Sa = portRange(d.src.sl, mod.ins.get(d.src.ref));
      for (const od of outer.get(`${u}.${d.src.ref}`) ?? []) {
        step(1);
        const lo = Math.max(od.range.lo, Sa.lo), hi = Math.min(od.range.hi, Sa.hi);
        if (lo > hi) continue;
        const srcPartial = lo !== od.range.lo || hi !== od.range.hi;
        const base = (od.from.sl?.lo ?? 0) - od.range.lo;   // source bit = input bit + base
        const m = joinMeta(meta(od.tail, od.style, Boolean(od.ts || od.from.sl)), dm, srcPartial || lo !== Sa.lo || hi !== Sa.hi);
        const seg = { lo: T.lo + lo - Sa.lo, hi: T.lo + hi - Sa.lo, m, o: od.o };
        if (outInst(od.from.ref)) {
          need(od.from.ref);
          Object.assign(seg, { dep: od.from.ref, dlo: lo + base, dhi: hi + base });
        } else {
          Object.assign(seg, { ref: od.from.ref, sl: od.from.sl || srcPartial ? makeSlice(hi + base, lo + base) : null });
        }
        segs.push(seg);
      }
    }
    ports.set(key, segs);
  }

  const blocker = (s) => ports.get(s.dep).find((x) => x.dep && x.lo <= s.dhi && s.dlo <= x.hi);
  const waiters = new Map();
  const queue = [...order];
  while (queue.length) {
    const key = queue.pop();
    const segs = ports.get(key);
    let changed = false, selfBlocked = false;
    const next = [];
    for (const s of segs) {
      if (!s.dep) { next.push(s); continue; }
      const q = ports.get(s.dep);
      step(q.length);
      if (blocker(s)) {
        next.push(s);
        if (s.dep === key) selfBlocked = true;
        else (waiters.get(s.dep) ?? waiters.set(s.dep, new Set()).get(s.dep)).add(key);
        continue;
      }
      changed = true;
      for (const x of q) {
        const lo = Math.max(x.lo, s.dlo), hi = Math.min(x.hi, s.dhi);
        if (lo > hi) continue;
        step(1);
        const srcPartial = lo !== x.lo || hi !== x.hi;
        const xb = (x.sl?.lo ?? 0) - x.lo;
        next.push({
          lo: s.lo + lo - s.dlo, hi: s.lo + hi - s.dlo, ref: x.ref,
          sl: x.sl || srcPartial ? makeSlice(hi + xb, lo + xb) : null,
          m: joinMeta(s.m, x.m, srcPartial || lo !== s.dlo || hi !== s.dhi),
        });
      }
    }
    if (!changed) continue;
    ports.set(key, next);
    if (selfBlocked) queue.push(key);
    for (const w of waiters.get(key) ?? []) queue.push(w);
    waiters.delete(key);
  }

  // follow blockers from each pending range; the first range a walk revisits lies on a cycle not yet reported
  const walkOf = new Map();
  let walk = 0;
  for (const segs of ports.values()) {
    for (const s0 of segs) {
      if (!s0.dep || walkOf.has(s0)) continue;
      walk++;
      let s = s0;
      while (s && !walkOf.has(s)) { walkOf.set(s, walk); step(1); s = blocker(s); }
      if (s && walkOf.get(s) === walk) reportCycle(s.dep, s.o);
    }
  }
  return { ports, outInst };
}

/** expandModules(root, report, {defaults, skip}): returns a new root where every `expand: true` instance is inlined,
 *  with metadata for parse() under the EXPANSION symbol. Nested validations (`skip`) never expand. */
export function expandModules(root, report, { defaults = {}, skip } = {}) {
  const mods = root.modules;
  if (!isObj(mods)) {
    if (!skip) report('bad-structure', "'modules' must be a mapping of name: {inputs, outputs, blocks, nets}", ['modules']);
    return root;
  }
  if (skip) return root;
  const seen = new Set();
  const rep = (code, message, path, extra) => { seen.add(keyOf(code, path)); report(code, message, path, extra); };
  const rootTypes = copyIntoNullProto(defaults.types);
  if (isObj(root.types)) for (const [k, v] of Object.entries(root.types)) rootTypes[k] = v;

  const { bad, summaries, skipAll } = validateModules(mods, rootTypes, rep);
  if (!isObj(root.blocks) || (root.nets !== undefined && !Array.isArray(root.nets))) return root;   // parse reports the bad structure
  if (!Object.values(root.blocks).some((b) => expandedModuleName(b, mods, bad))) return root;

  const meta0 = { netOrigins: null, utypes: new Map(), blockOwner: new Map(), groupOwner: new Map(), seen };
  const collapsed = { ...root, [EXPANSION]: meta0 };
  if (prePass(root, defaults, summaries, skipAll, rep) | checkPortOverrides(root.blocks, mods, bad, [], rep)) return collapsed;

  const implicitClock = root.clock === 'implicit';
  const flatCache = new Map();
  // exact emitted block count per module (memoised), so an exponential hierarchy is rejected before it is flattened
  const blockCount = new Map();
  const blocksOf = (mn) => {
    if (!blockCount.has(mn)) {
      let k = 0;
      for (const b of Object.values(isObj(mods[mn].blocks) ? mods[mn].blocks : {})) {
        const sub = expandedModuleName(b, mods, bad);
        k += sub ? blocksOf(sub) : 1;   // depth <= MAX_DEPTH, so the recursion is shallow
      }
      blockCount.set(mn, k);
    }
    return blockCount.get(mn);
  };
  const budget = { blocks: 0, nets: 0, groups: 0, steps: 0, blame: null };
  const step = (n) => { budget.steps += n; if (budget.steps > MAX_STEPS) throw OVERFLOW; };

  const flattenModule = (mn) => {
    if (flatCache.has(mn)) return flatCache.get(mn);
    const M = mods[mn];
    const own = ['modules', mn];
    const ins = ioWidthMap(M.inputs);
    const outs = ioWidthMap(M.outputs);
    const entries = (Array.isArray(M.nets) ? M.nets : []).map((raw, i) => ({ raw, o: [...own, 'nets', i] }));
    const explicitTargets = new Set();
    for (const e of entries) for (const t of parseNet(e.raw)?.tos ?? []) explicitTargets.add(t.ref);

    // Inline module-local types onto blocks and wire `clk: <module input>` wherever the effective ports keep a clk
    const scoped = Object.create(null);
    const directTypes = new Map();
    for (const [k, v] of Object.entries(isObj(M.blocks) ? M.blocks : {})) {
      if (!isObj(v) || expandedModuleName(v, mods, bad)) { scoped[k] = v; continue; }
      const ck = resolveBlockClk(v, M.types, rootTypes);
      const { block, origType } = inlineLocalType(v, M.types, rootTypes);
      scoped[k] = block;
      if (origType !== null) directTypes.set(k, origType);
      if (ck && ins.has(ck.name)) {
        scoped[k] = { ...block, clk: true };
        if ((ck.custom || !implicitClock) && !explicitTargets.has(`${k}.clk`)) entries.push({ raw: `${ck.name} -> ${k}.clk`, o: [...own, 'blocks', k, 'clk'] });
      }
    }

    const inner = flattenScope(scoped, entries, own);
    for (const [k, t] of directTypes) inner.userTypes.set(k, t);
    const groups = mergeAuthoredGroups(mn, M.groups, inner, rep);
    const childMembers = new Set();
    for (const d of Object.values(groups)) for (const m of d.members) childMembers.add(m);
    const topMembers = [...Object.keys(inner.blocks), ...Object.keys(groups)].filter((m) => !childMembers.has(m));
    const flat = { ...inner, groups, topMembers, ins, outs, ...indexInnerNets(inner.nets, ins, outs) };
    flatCache.set(mn, flat);
    return flat;
  };

  // own: null at the root, ['modules', mn] inside a module definition
  const flattenScope = (blocks0, entries, own) => {
    const isRoot = own === null;
    const where = isRoot ? [] : own;
    const charge = (kind, n) => {
      if (!isRoot) return step(n);
      budget[kind] += n;
      if (budget[kind] > LIMIT[kind]) throw OVERFLOW;
    };
    const blocks = Object.create(null);
    const groups = Object.create(null);
    const userTypes = new Map(), blockOwner = new Map(), groupOwner = new Map(), omitted = new Set();
    const expanded = [];
    for (const [u, b] of Object.entries(blocks0)) {
      const mn = expandedModuleName(b, mods, bad);
      if (mn) expanded.push([u, mn, b]);
      else {
        blocks[u] = b;
        if (!isRoot) blockOwner.set(u, [...own, 'blocks', u]);
      }
    }
    const parsed = entries.map((e) => ({ ...e, n: parseNet(e.raw) }));
    const scope = { blocks, groups, nets: parsed, userTypes, blockOwner, groupOwner, omitted };
    if (!expanded.length) return scope;

    // Materialize each instance from its memoised flat module, charging the whole batch before copying it
    const expandedMap = new Map();
    const internal = [];
    for (const [u, mn, b] of expanded) {
      if (isRoot) {
        budget.blame = [u, mn];
        if (budget.blocks + blocksOf(mn) > MAX_EXPANDED_BLOCKS) throw OVERFLOW;
      }
      const mod = flattenModule(mn);
      expandedMap.set(u, { mn, mod });
      const rename = (r) => `${u}/${r}`;
      const blockKeys = Object.keys(mod.blocks), groupKeys = Object.keys(mod.groups), wrapper = mod.topMembers.length > 0;
      charge('blocks', blockKeys.length);
      charge('groups', groupKeys.length + (wrapper ? 1 : 0));
      charge('nets', mod.internalNets);
      for (const k of blockKeys) {
        const rk = rename(k);
        if (Object.hasOwn(blocks, rk)) {
          rep('duplicate', `${isRoot ? '' : `module '${own[1]}': `}block '${rk}' clashes with a block of expanded instance '${u}'`, [...where, 'blocks', rk]);
          continue;
        }
        blocks[rk] = mod.blocks[k];
        blockOwner.set(rk, mod.blockOwner.get(k));
        if (mod.userTypes.has(k)) userTypes.set(rk, mod.userTypes.get(k));
      }
      for (const g of groupKeys) {
        const rg = rename(g);
        if (Object.hasOwn(groups, rg) || Object.hasOwn(blocks, rg)) {
          rep('duplicate', `${isRoot ? '' : `module '${own[1]}': `}group '${rg}' clashes with an expanded member of instance '${u}'`, [...where, 'groups', rg]);
          continue;
        }
        groups[rg] = { ...mod.groups[g], members: mod.groups[g].members.map(rename) };
        groupOwner.set(rg, mod.groupOwner.get(g));
      }
      // a pure pass-through module has no blocks or groups: omit its empty wrapper
      if (!wrapper) omitted.add(u);
      else if (Object.hasOwn(groups, u) || Object.hasOwn(blocks, u)) {
        rep('duplicate', `${isRoot ? '' : `module '${own[1]}': `}group '${u}' clashes with an existing block or group`, [...where, 'blocks', u]);
      } else {
        groups[u] = makeInstanceGroup(u, mn, b, mod.topMembers.map(rename));
        groupOwner.set(u, [...where, 'blocks', u]);
      }
      for (const e of mod.internal) internal.push({ n: { ...e.n, from: prefixEp(u, e.n.from), tos: e.n.tos.map((t) => prefixEp(u, t)) }, o: e.o, gen: true });
    }

    const inInst = (ref) => { const u = instancePrefixOf(ref); return u !== null && expandedMap.has(u) ? u : null; };
    // outer drivers of each expanded input, from this scope's lines
    const outer = new Map();
    for (const e of parsed) {
      if (!e.n) continue;
      for (const t of e.n.tos) {
        const u = inInst(t.ref);
        if (!u) continue;
        const wIn = expandedMap.get(u).mod.ins.get(t.ref.slice(u.length + 1));
        mapPush(outer, t.ref, { from: e.n.from, ts: t.sl, range: portRange(t.sl, wIn), tail: e.n.tail, style: e.n.style, o: e.o });
      }
    }
    const reportCycle = (key, o) => rep('module-cycle', `${isRoot ? '' : `module '${own[1]}': `}combinational pass-through cycle through '${key}'`, o);
    const { ports, outInst } = resolvePorts(parsed, expandedMap, outer, step, reportCycle);
    const fans = (t) => { const u = inInst(t.ref); return !u || expandedMap.get(u).mod.fan.has(t.ref.slice(u.length + 1)); };

    const nets = [];
    for (const e of parsed) {
      const n = e.n;
      const fu = n && outInst(n.from.ref);
      if (!n || (!fu && !n.tos.some((t) => inInst(t.ref)))) { nets.push(e); continue; }
      if (!n.tos.some(fans)) continue;   // feeds only pass-throughs, which their readers resolve
      if (isRoot) { const u = fu ?? n.tos.map((t) => inInst(t.ref)).find(Boolean); budget.blame = [u, expandedMap.get(u).mn]; }

      let srcs;
      if (fu) {
        const S = portRange(n.from.sl, expandedMap.get(fu).mod.outs.get(n.from.ref.slice(fu.length + 1)));
        srcs = [];
        for (const x of ports.get(n.from.ref)) {
          if (x.dep) continue;   // on a reported cycle
          const lo = Math.max(x.lo, S.lo), hi = Math.min(x.hi, S.hi);
          if (lo > hi) continue;
          step(1);
          const srcPartial = lo !== x.lo || hi !== x.hi;
          const xb = (x.sl?.lo ?? 0) - x.lo;
          const tsl = lo === S.lo && hi === S.hi ? null : makeSlice(hi - S.lo, lo - S.lo);
          const m = joinMeta(meta(n.tail, n.style, Boolean(n.from.sl || tsl)), x.m, srcPartial);
          const w = hi - lo + 1;
          srcs.push({
            from: { ref: x.ref, sl: x.sl || srcPartial ? makeSlice(hi + xb, lo + xb) : null },
            tsl, tail: m.sliced ? ensureUnambiguousTail(tailOf(m), w) : withWidth(tailOf(m), w), style: m.style,
          });
        }
      } else {
        srcs = [{ from: n.from, tsl: null, tail: n.tail, style: n.style }];
      }

      const out = [];
      for (const s of srcs) {
        const base = { from: s.from, tos: [], tail: s.tail, style: s.style };
        let baseWidth = base.tail.width;
        for (const t of n.tos) {
          const tu = inInst(t.ref);
          if (!tu) { base.tos.push({ ref: t.ref, sl: composeSlice(t.sl, s.tsl) }); continue; }
          const { mod } = expandedMap.get(tu);
          const a = t.ref.slice(tu.length + 1);
          const wIn = mod.ins.get(a);
          const Ta = composeSlice(portRange(t.sl, wIn), s.tsl);
          for (const f of mod.fan.get(a) ?? []) {
            step(1);
            const Sa = portRange(f.fromSl, wIn);
            const ovLo = Math.max(Ta.lo, Sa.lo);
            const ovHi = Math.min(Ta.hi, Sa.hi);
            if (ovLo > ovHi) continue;
            const srcSub = ovLo === Ta.lo && ovHi === Ta.hi ? null : makeSlice(ovHi - Ta.lo, ovLo - Ta.lo);
            const dstSub = ovLo === Sa.lo && ovHi === Sa.hi ? null : makeSlice(ovHi - Sa.lo, ovLo - Sa.lo);
            const tos = f.tos.map((it) => ({ ref: prefixEp(tu, it).ref, sl: composeSlice(it.sl, dstSub) }));
            const sliced = Boolean(f.fromSl || t.sl || s.tsl);
            const joinedTail = joinTails(s.tail, f.tail, sliced);
            const finalTail = ensureUnambiguousTail(!sliced && okWidth(wIn) ? withWidth(joinedTail, wIn) : joinedTail, ovHi - ovLo + 1);
            const canMergeIntoBase = !srcSub && !f.style && !f.tail.label && f.tail.widthRaw == null
              && (finalTail.width == null || baseWidth == null || baseWidth === finalTail.width);
            if (canMergeIntoBase) {
              if (finalTail.width != null && base.tail.widthRaw == null) {
                base.tail = withWidth(base.tail, finalTail.width);
                baseWidth = finalTail.width;
              }
              base.tos.push(...tos);
            } else {
              out.push({ from: { ref: s.from.ref, sl: composeSlice(s.from.sl, srcSub) }, tos, tail: finalTail, style: s.style || f.style });
            }
          }
        }
        if (base.tos.length) out.unshift(base);
      }
      // each target becomes one model net: charge them all before keeping the batch
      charge('nets', out.reduce((k, l) => k + l.tos.length, 0));
      for (const l of out) nets.push({ n: l, o: e.o, gen: true });
    }
    for (const e of internal) nets.push(e);
    return { ...scope, nets };
  };

  let res;
  try {
    res = flattenScope(root.blocks, (root.nets ?? []).map((raw, i) => ({ raw, o: ['nets', i] })), null);
  } catch (e) {
    if (e !== OVERFLOW) throw e;
    const [u, mn] = budget.blame;
    rep('module-size', `expanding instance '${u}' (${mn}) exceeds the expansion limit (max ${MAX_EXPANDED_BLOCKS} blocks, ${MAX_EXPANDED_NETS} nets, ${MAX_EXPANDED_GROUPS} groups)`, ['blocks', u]);
    return collapsed;
  }

  const groups = mergeRootGroups(root.groups, res, root.blocks, rep);
  return {
    ...root,
    blocks: res.blocks,
    nets: res.nets.map((e) => (e.gen ? formatNet(e.n) : e.raw)),
    ...(groups !== undefined && { groups }),
    [EXPANSION]: { ...meta0, netOrigins: res.nets.map((e) => e.o), utypes: res.userTypes, blockOwner: res.blockOwner, groupOwner: res.groupOwner },
  };
}

/** For parse()'s pass over an expanded spec: the path that owns a diagnostic, or null when it is already reported
 *  (authored root sections by the pre-pass, a definition by module validation or an earlier instance). */
export function expandedOwner(meta, code, path) {
  const [sec, name] = path;
  const gen = sec === 'blocks' ? meta.blockOwner.get(name) : sec === 'groups' ? meta.groupOwner.get(name) : undefined;
  let own;
  if (gen) {
    // connectivity inside an instance follows from its context; the pre-pass reports the instance's own ports
    if (code === 'unconnected-port') return null;
    own = [...gen, ...path.slice(2)];
  } else if (!path.length || PRE_OWNED.has(sec)) {
    return null;
  } else {
    own = path;
  }
  const key = keyOf(code, own);
  if (meta.seen.has(key)) return null;
  meta.seen.add(key);
  return own;
}
