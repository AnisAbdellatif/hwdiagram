// Reusable sub-circuits: validate `modules:` and flatten `expand: true` instances into plain blocks, nets and groups.
import { parse } from './spec.mjs';
import { MODULE_KEYS, COMMON_KEYS, okLayer, isObj, okWidth, badName, BAD_NAME_HINT } from './grammar.mjs';
import { REGISTRY } from './registry.mjs';

export { MODULE_KEYS };
export const MAX_DEPTH = 8;
export const MAX_EXPANDED_BLOCKS = 2000;
export const MAX_EXPANDED_NETS = 8000;
export const MAX_EXPANDED_GROUPS = 2000;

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

/** Prepend effective width when a label starts with a numeric token so spec.mjs does not reparse it as a width (#10). */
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

function parseNet(line) {
  if (isObj(line)) {
    const e = Object.entries(line);
    if (e.length !== 1 || (e[0][1] !== null && typeof e[0][1] === 'object')) return null;
    line = `${e[0][0]}: ${e[0][1] ?? ''}`;
  }
  if (typeof line !== 'string') return null;
  let style = '';
  const stripped = line.replace(/\s*(\{([^{}]*)\})\s*$/, (all, full, body, off, whole) => {
    const items = body.split(',').map((x) => x.trim()).filter(Boolean);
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

/** Inline a module-local type definition directly onto a block so private types never enter root.types (#9). */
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

/** Merge root groups with expanded module groups, pruning references to omitted empty pass-through wrappers (#16). */
function mergeRootGroups(rootGroups, resGroups, omittedWrappers, report) {
  const hasNew = Object.keys(resGroups).length > 0;
  if (!hasNew && !omittedWrappers.size) return rootGroups;
  if (rootGroups !== undefined && !isObj(rootGroups)) return rootGroups;

  const groups = copyIntoNullProto(rootGroups);
  if (omittedWrappers.size && isObj(rootGroups)) {
    const pruned = new Set(omittedWrappers);
    const hadMembers = new Set();
    for (const [gn, g] of Object.entries(groups)) {
      if (!isObj(g)) continue;
      const mLen = Array.isArray(g.members) ? g.members.length : 0;
      const gLen = Array.isArray(g.groups) ? g.groups.length : 0;
      if (mLen + gLen > 0) hadMembers.add(gn);
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const [gn, g] of Object.entries(groups)) {
        if (!isObj(g)) continue;
        let next = g;
        let touched = false;
        for (const k of ['members', 'groups']) {
          if (!Array.isArray(g[k])) continue;
          const filtered = g[k].filter((m) => typeof m !== 'string' || !pruned.has(m));
          if (filtered.length !== g[k].length) {
            if (!touched) { next = { ...g }; touched = true; }
            next[k] = filtered;
          }
        }
        if (touched) {
          groups[gn] = next;
          const rem = (Array.isArray(next.members) ? next.members.length : 0) + (Array.isArray(next.groups) ? next.groups.length : 0);
          if (rem === 0 && hadMembers.has(gn)) {
            delete groups[gn];
            pruned.add(gn);
            changed = true;
          }
        }
      }
    }
  }

  for (const [g, d] of Object.entries(resGroups)) {
    if (Object.hasOwn(groups, g)) report('duplicate', `group '${g}' has the same name as an expanded module instance`, ['groups', g]);
    else groups[g] = d;
  }
  return Object.keys(groups).length || rootGroups !== undefined ? groups : undefined;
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

/** Build the group entry representing an expanded module instance `u`, forwarding only validated label/style/layer. */
function makeInstanceGroup(u, mn, b, members, invalidFields) {
  const ok = (k) => b[k] !== undefined && !invalidFields?.has(k);
  return {
    label: typeof b.label === 'string' && !invalidFields?.has('label') ? b.label : `${u}: ${mn}`,
    members,
    ...(ok('fill') && { fill: b.fill }),
    ...(ok('stroke') && { stroke: b.stroke }),
    ...(ok('dash') && { dash: b.dash }),
    ...(ok('layer') && okLayer(b.layer) && { layer: b.layer }),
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
      ...(g.fill !== undefined && { fill: g.fill }),
      ...(g.stroke !== undefined && { stroke: g.stroke }),
      ...(g.dash !== undefined && { dash: g.dash }),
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

/** Validate the root's authored graph with all expanded instances collapsed via spec.mjs itself.
 *  Ensures full parity with collapsed validation for instance options, port widths, slices, styles,
 *  multi-driver order independence, and pass-through source locations. */
function validateRootAuthored(root, defaults, summaries, skipAll, expandedSet, parsedEntries, report) {
  const specObj = {
    ...(root.inputs !== undefined && { inputs: root.inputs }),
    ...(root.outputs !== undefined && { outputs: root.outputs }),
    ...(root.blocks !== undefined && { blocks: root.blocks }),
    ...(root.nets !== undefined && { nets: root.nets }),
    ...(root.types !== undefined && { types: root.types }),
    ...(root.clock !== undefined && { clock: root.clock }),
    ...(root.groups !== undefined && { groups: root.groups }),
    modules: summaries,
  };
  const r = parse(specObj, { defaults, _skip: skipAll, _nested: true });
  const badNetIndices = new Set();
  const invalidInstanceFields = new Map();

  const touchesExpanded = (idx) => {
    const n = parsedEntries[idx]?.n;
    if (!n) return false;
    const fp = instancePrefixOf(n.from.ref);
    if (fp !== null && expandedSet.has(fp)) return true;
    return n.tos.some((t) => {
      const tp = instancePrefixOf(t.ref);
      return tp !== null && expandedSet.has(tp);
    });
  };

  for (const d of r.errors) {
    const parts = unfmtPath(d.path);
    if (parts[0] === 'blocks' && expandedSet.has(parts[1])) {
      report(d.code, d.message, parts, { valid: d.valid, suggestion: d.suggestion });
      if (parts.length >= 3) {
        let fields = invalidInstanceFields.get(parts[1]);
        if (!fields) { fields = new Set(); invalidInstanceFields.set(parts[1], fields); }
        fields.add(parts[2]);
      }
    } else if (parts[0] === 'nets' && typeof parts[1] === 'number' && touchesExpanded(parts[1])) {
      report(d.code, d.message, parts, { valid: d.valid, suggestion: d.suggestion, driver: d.driver });
      badNetIndices.add(parts[1]);
    }
  }
  for (const d of r.warnings) {
    const parts = unfmtPath(d.path);
    if (parts[0] === 'blocks' && expandedSet.has(parts[1]) && d.code !== 'unconnected-port') {
      report(d.code, d.message, parts, { severity: 'warning', valid: d.valid, suggestion: d.suggestion });
    }
  }
  return { badNetIndices, invalidInstanceFields };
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

function tripBudget(work, report) {
  if (!work.exceeded) {
    work.exceeded = true;
    report(
      'module-size',
      `expanding instance '${work.blameInst}' (${work.blameMod}) exceeds the expansion limit (max ${MAX_EXPANDED_BLOCKS} blocks, ${MAX_EXPANDED_NETS} nets, ${MAX_EXPANDED_GROUPS} groups)`,
      ['blocks', work.blameInst],
    );
  }
  return false;
}

function chargeStep(work, report) {
  if (work.exceeded) return false;
  if (++work.steps > work.maxSteps) return tripBudget(work, report);
  return true;
}

function chargeNets(delta, work, report) {
  if (work.exceeded) return false;
  work.nets += delta;
  if (work.nets > MAX_EXPANDED_NETS) return tripBudget(work, report);
  return true;
}

/** Collect all outer drivers across all expanded instances in a single pass over authored nets. */
function collectOuterDriversAll(parsedEntries, badNetIndices, expandedMap) {
  const outerDrvByInst = new Map();
  for (const entry of parsedEntries) {
    if (badNetIndices.has(entry.i) || !entry.n) continue;
    const n = entry.n;
    for (const t of n.tos) {
      const u = instancePrefixOf(t.ref);
      if (u === null || !expandedMap.has(u)) continue;
      const { mod } = expandedMap.get(u);
      const a = t.ref.slice(u.length + 1);
      if (!mod.ins.has(a)) continue;
      const rng = portRange(t.sl, mod.ins.get(a));
      if (!rng) continue;
      let byPort = outerDrvByInst.get(u);
      if (!byPort) { byPort = new Map(); outerDrvByInst.set(u, byPort); }
      mapPush(byPort, a, { from: n.from, ts: t.sl, range: rng, tail: n.tail, style: n.style, i: entry.i });
    }
  }
  return outerDrvByInst;
}

/** Resolve all drivers of output `inst.y` (with optional read slice), recursing across chained pass-throughs
 *  with bit-interval cycle detection (C-52, CI-28) and shared work budget enforcement (C-12). */
function resolveOutputDrivers(inst, y, readSlice, visiting, ctx, meta) {
  const { expandedMap, outerDrvByInst, pathPrefix, msgPrefix, work, report, cycleReported } = ctx;
  if (!chargeStep(work, report)) return [];
  const { mod } = expandedMap.get(inst);
  const wOut = mod.outs.get(y);
  const S = portRange(readSlice, wOut);
  if (!S) return [];
  const out = [];

  for (const d of mod.drv.get(y) ?? []) {
    if (!chargeStep(work, report)) return [];
    const T = portRange(d.ws, wOut);
    if (!T) continue;
    const ovLo = Math.max(T.lo, S.lo);
    const ovHi = Math.min(T.hi, S.hi);
    if (ovLo > ovHi) continue;

    const drvSub = ovLo === T.lo && ovHi === T.hi ? null : makeSlice(ovHi - T.lo, ovLo - T.lo);
    const reqSub = ovLo === S.lo && ovHi === S.hi ? null : makeSlice(ovHi - S.lo, ovLo - S.lo);
    const outSliced = Boolean(d.ws || readSlice);

    if (d.isIn) {
      const a = d.src.ref;
      const wIn = mod.ins.get(a);
      const aReadSl = composeSlice(d.src.sl, drvSub);
      const Sa = portRange(aReadSl, wIn);
      if (!Sa) continue;

      const drivers = outerDrvByInst.get(inst)?.get(a) ?? [];
      for (const o of drivers) {
        if (!chargeStep(work, report)) return [];
        const Ta = o.range;
        if (!Ta) continue;
        const ovALo = Math.max(Ta.lo, Sa.lo);
        const ovAHi = Math.min(Ta.hi, Sa.hi);
        if (ovALo > ovAHi) continue;

        const oSrcSub = ovALo === Ta.lo && ovAHi === Ta.hi ? null : makeSlice(ovAHi - Ta.lo, ovALo - Ta.lo);
        const oDstSub = ovALo === Sa.lo && ovAHi === Sa.hi ? null : makeSlice(ovAHi - Sa.lo, ovALo - Sa.lo);
        const targetSub = composeSlice(reqSub, oDstSub);
        const ptSliced = outSliced || Boolean(o.ts || aReadSl);
        const prevInst = instancePrefixOf(o.from.ref);

        if (prevInst !== null && expandedMap.has(prevInst)) {
          const prevY = o.from.ref.slice(prevInst.length + 1);
          const prevMod = expandedMap.get(prevInst).mod;
          if (!prevMod.outs.has(prevY)) continue;
          const prevReadSl = o.from.sl?.invalid ? o.from.sl : composeSlice(o.from.sl, oSrcSub);
          if (prevReadSl?.invalid) continue;
          const prevS = portRange(prevReadSl, prevMod.outs.get(prevY));
          if (!prevS) continue;

          const key = `${prevInst}.${prevY}`;
          const active = visiting.get(key);
          if (active && active.some((r) => r.lo <= prevS.hi && prevS.lo <= r.hi)) {
            if (!cycleReported.has(key)) {
              cycleReported.add(key);
              report('module-cycle', `${msgPrefix}net #${meta.num}: combinational pass-through cycle through '${key}'`, [...pathPrefix, 'nets', meta.origIdx]);
            }
            continue;
          }
          const nextVisiting = new Map(visiting);
          nextVisiting.set(key, active ? [...active, { lo: prevS.lo, hi: prevS.hi }] : [{ lo: prevS.lo, hi: prevS.hi }]);
          const upstream = resolveOutputDrivers(prevInst, prevY, prevReadSl, nextVisiting, ctx, meta);
          if (work.exceeded) return [];
          for (const up of upstream) {
            if (work.nets + out.length >= MAX_EXPANDED_NETS) { tripBudget(work, report); return []; }
            const upSliced = up.sliced || ptSliced;
            const combinedTsl = composeSlice(targetSub, up.tsl);
            const combinedTail = joinTails(o.tail, joinTails(d.tail, up.tail, upSliced), upSliced);
            const portWidth = !upSliced && !combinedTsl && !up.from.sl ? (up.portWidth ?? wOut) : null;
            out.push({ from: up.from, tsl: combinedTsl, tail: combinedTail, style: o.style || d.style || up.style, portWidth, sliced: upSliced, effWidth: up.effWidth ?? (ovAHi - ovALo + 1) });
          }
        } else {
          if (work.nets + out.length >= MAX_EXPANDED_NETS) { tripBudget(work, report); return []; }
          const fromSl = o.from.sl?.invalid ? o.from.sl : composeSlice(o.from.sl, oSrcSub);
          const portWidth = !ptSliced && !targetSub && !fromSl ? wOut : null;
          out.push({
            from: { ref: o.from.ref, sl: fromSl },
            tsl: targetSub,
            tail: joinTails(o.tail, d.tail, ptSliced),
            style: o.style || d.style,
            portWidth,
            sliced: ptSliced,
            effWidth: ovAHi - ovALo + 1,
          });
        }
      }
      continue;
    }

    if (work.nets + out.length >= MAX_EXPANDED_NETS) { tripBudget(work, report); return []; }
    const fromSl = composeSlice(d.src.sl, drvSub);
    const srcEp = prefixEp(inst, d.src);
    const portWidth = !outSliced && !fromSl && !reqSub ? wOut : null;
    out.push({ from: { ref: srcEp.ref, sl: fromSl }, tsl: reqSub, tail: d.tail, style: d.style, portWidth, sliced: outSliced, effWidth: ovHi - ovLo + 1 });
  }
  return out;
}

/** Rewrite one authored net across all expanded instances in a single pass (C-51). */
function rewriteNetSinglePass(entry, ctx) {
  const { expandedMap, badNetIndices, isRoot, work, report } = ctx;
  if (badNetIndices.has(entry.i)) return [];
  const n = entry.n;
  if (!n) return [entry];

  const fromInst = instancePrefixOf(n.from.ref);
  const fromExpanded = fromInst !== null && expandedMap.has(fromInst);
  if (!fromExpanded && !n.tos.some((t) => { const u = instancePrefixOf(t.ref); return u !== null && expandedMap.has(u); })) {
    return [entry];
  }

  let srcs;
  if (fromExpanded) {
    const info = expandedMap.get(fromInst);
    if (isRoot) { work.blameInst = fromInst; work.blameMod = info.mn; }
    const y = n.from.ref.slice(fromInst.length + 1);
    if (!info.mod.outs.has(y)) return [];
    const wOut = info.mod.outs.get(y);
    const initS = portRange(n.from.sl, wOut);
    const initVisiting = new Map([[`${fromInst}.${y}`, initS ? [{ lo: initS.lo, hi: initS.hi }] : []]]);
    const resolved = resolveOutputDrivers(fromInst, y, n.from.sl, initVisiting, ctx, { num: entry.i + 1, origIdx: entry.i });
    if (work.exceeded) return [];
    srcs = resolved.map((s) => {
      const sliced = s.sliced || Boolean(n.from.sl || s.tsl);
      let tail = joinTails(n.tail, s.tail, sliced);
      if (!sliced && okWidth(s.portWidth)) tail = withWidth(tail, s.portWidth);
      else tail = ensureUnambiguousTail(tail, s.effWidth);
      return { from: s.from, tsl: s.tsl, tail, style: n.style || s.style, effWidth: s.effWidth };
    });
  } else {
    srcs = [{ from: n.from, tsl: null, tail: n.tail, style: n.style, effWidth: n.from.sl && !n.from.sl.invalid ? n.from.sl.width : null }];
  }

  const out = [];
  for (const s of srcs) {
    const base = { from: s.from, tos: [], tail: s.tail, style: s.style };
    let baseWidth = base.tail.width;
    for (const t of n.tos) {
      const tInst = instancePrefixOf(t.ref);
      if (tInst === null || !expandedMap.has(tInst)) {
        base.tos.push({ ref: t.ref, sl: t.sl?.invalid ? t.sl : composeSlice(t.sl, s.tsl) });
        continue;
      }
      const tInfo = expandedMap.get(tInst);
      if (isRoot && !fromExpanded) { work.blameInst = tInst; work.blameMod = tInfo.mn; }
      const a = t.ref.slice(tInst.length + 1);
      if (!tInfo.mod.ins.has(a)) continue;
      const wIn = tInfo.mod.ins.get(a);
      const Ta = composeSlice(portRange(t.sl, wIn), s.tsl);
      if (!Ta) continue;

      for (const f of tInfo.mod.fan.get(a) ?? []) {
        if (!chargeStep(work, report)) return [];
        const Sa = portRange(f.fromSl, wIn);
        if (!Sa) continue;
        const ovLo = Math.max(Ta.lo, Sa.lo);
        const ovHi = Math.min(Ta.hi, Sa.hi);
        if (ovLo > ovHi) continue;

        const srcSub = ovLo === Ta.lo && ovHi === Ta.hi ? null : makeSlice(ovHi - Ta.lo, ovLo - Ta.lo);
        const dstSub = ovLo === Sa.lo && ovHi === Sa.hi ? null : makeSlice(ovHi - Sa.lo, ovLo - Sa.lo);
        const fsl = s.from.sl?.invalid ? s.from.sl : composeSlice(s.from.sl, srcSub);
        const tos = f.tos.map((it) => ({ ref: prefixEp(tInst, it).ref, sl: composeSlice(it.sl, dstSub) }));

        const sliced = Boolean(f.fromSl || t.sl || s.tsl);
        const joinedTail = joinTails(s.tail, f.tail, sliced);
        const attachW = !sliced && okWidth(wIn) ? wIn : null;
        const finalTail = ensureUnambiguousTail(attachW != null ? withWidth(joinedTail, attachW) : joinedTail, ovHi - ovLo + 1);
        const finalStyle = s.style || f.style;

        const canMergeIntoBase = !srcSub && !f.style && !f.tail.label && f.tail.widthRaw == null
          && (finalTail.width == null || baseWidth == null || baseWidth === finalTail.width);
        if (canMergeIntoBase) {
          if (finalTail.width != null && base.tail.widthRaw == null) {
            base.tail = withWidth(base.tail, finalTail.width);
            baseWidth = finalTail.width;
          }
          base.tos.push(...tos);
        } else {
          if (work.nets + out.length >= MAX_EXPANDED_NETS) { tripBudget(work, report); return []; }
          out.push({ from: { ref: s.from.ref, sl: fsl }, tos, tail: finalTail, style: finalStyle });
        }
      }
    }
    if (base.tos.length) out.unshift(base);
  }

  if (out.length > 1 && !chargeNets(out.length - 1, work, report)) return [];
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
  const { bad, summaries, skipAll } = validated;
  // short-circuit when every declared module is skipped (e.g., standalone interface-summary validation)
  if (skip && Object.keys(mods).every((k) => bad.has(k))) return root;
  if (!isObj(root.blocks) || (root.nets !== undefined && !Array.isArray(root.nets))) return root;   // parse reports the bad structure

  const rootTypes = copyIntoNullProto(defaults.types);
  if (isObj(root.types)) for (const [k, v] of Object.entries(root.types)) rootTypes[k] = v;
  const implicitClock = root.clock === 'implicit';

  const sizeCache = new Map();
  const flatCache = new Map();

  let baseBlocks = 0;
  for (const b of Object.values(root.blocks)) if (!expandedModuleName(b, mods, bad)) baseBlocks++;
  const work = {
    blocks: baseBlocks,
    groups: isObj(root.groups) ? Object.keys(root.groups).length : 0,
    nets: (root.nets ?? []).length,
    steps: 0,
    maxSteps: MAX_EXPANDED_NETS * 2,
    exceeded: false,
    blameInst: null,
    blameMod: null,
  };

  const flattenModule = (mn) => {
    if (flatCache.has(mn)) return flatCache.get(mn);
    const M = mods[mn];
    const ins = ioWidthMap(M.inputs);
    const outs = ioWidthMap(M.outputs);

    const rawBlocks = isObj(M.blocks) ? M.blocks : {};
    const rawNets = Array.isArray(M.nets) ? M.nets : [];
    const explicitTargets = new Set();
    for (const line of rawNets) {
      const parsed = parseNet(line);
      if (parsed) for (const t of parsed.tos) explicitTargets.add(t.ref);
    }

    // Inline module-local types onto blocks (#9) and synthesize clk: <module_input> nets respecting root clock policy (#8, C-15)
    const scopedBlocks = Object.create(null);
    const directUserTypes = Object.create(null);
    const modNets = [...rawNets];
    for (const [k, v] of Object.entries(rawBlocks)) {
      if (expandedModuleName(v, mods, bad) || !isObj(v)) {
        scopedBlocks[k] = v;
        continue;
      }
      const effClk = resolveBlockClk(v, M.types, rootTypes);
      const { block: inlined, origType } = inlineLocalType(v, M.types, rootTypes);
      let copy = inlined;
      if (origType !== null) directUserTypes[k] = origType;
      if (effClk !== null && ins.has(effClk)) {
        copy = { ...copy, clk: true };
        if (!implicitClock && !explicitTargets.has(`${k}.clk`)) modNets.push(`${effClk} -> ${k}.clk`);
      }
      scopedBlocks[k] = copy;
    }

    const inner = flattenScope(scopedBlocks, modNets, ['modules', mn], `module '${mn}': `, false);
    if (work.exceeded) return null;
    const userTypes = copyIntoNullProto(directUserTypes);
    for (const [k, tn] of Object.entries(inner.userTypes)) userTypes[k] = tn;
    const groups = mergeAuthoredGroups(M.groups, inner.blocks, inner.groups);
    const childMembers = new Set();
    for (const d of Object.values(groups)) for (const m of d.members) childMembers.add(m);
    const topMembers = [...Object.keys(inner.blocks), ...Object.keys(groups)].filter((m) => !childMembers.has(m));
    const { fan, drv, internal } = indexInnerNets(inner.nets, ins, outs);
    const cached = { blocks: inner.blocks, groups, topMembers, userTypes, ins, outs, fan, drv, internal };
    flatCache.set(mn, cached);
    return cached;
  };

  const flattenScope = (blocks0, nets0, pathPrefix, msgPrefix, isRoot) => {
    const blocks = Object.create(null);
    const groups = Object.create(null);
    const userTypes = Object.create(null);
    const omittedWrappers = new Set();
    const extra = [];
    const expanded = [];
    const expandedSet = new Set();

    // Pre-check static size at root before expanding any instance
    for (const [u, b] of Object.entries(blocks0)) {
      const mn = expandedModuleName(b, mods, bad);
      if (!mn) { blocks[u] = b; continue; }
      if (isRoot) {
        const sz = computeModuleSize(mn, mods, bad, sizeCache);
        if (work.blocks + sz.blocks > MAX_EXPANDED_BLOCKS
          || work.nets + sz.nets > MAX_EXPANDED_NETS
          || work.groups + 1 + sz.groups > MAX_EXPANDED_GROUPS) {
          report(
            'module-size',
            `expanding instance '${u}' (${mn}) exceeds the expansion limit (max ${MAX_EXPANDED_BLOCKS} blocks, ${MAX_EXPANDED_NETS} nets, ${MAX_EXPANDED_GROUPS} groups)`,
            ['blocks', u],
          );
          blocks[u] = b;
          continue;
        }
        work.blocks += sz.blocks;
        work.nets += sz.nets;
        work.groups += 1 + sz.groups;
      }
      expanded.push([u, mn, b]);
      expandedSet.add(u);
    }

    // Parse all nets in this scope once
    const parsedEntries = nets0.map((line, i) => ({ raw: line, n: parseNet(line), i, touched: false }));
    if (!expanded.length) return { blocks, nets: parsedEntries, groups, userTypes, omittedWrappers };

    // At root, validate the authored graph collapsed via spec.mjs before removing expanded instances
    const { badNetIndices, invalidInstanceFields } = isRoot && summaries
      ? validateRootAuthored(root, defaults, summaries, skipAll, expandedSet, parsedEntries, report)
      : { badNetIndices: new Set(), invalidInstanceFields: null };

    // Step 1: Flatten each referenced module (memoized) and materialize blocks, groups, and internal nets
    const expandedMap = new Map();
    for (const [u, mn, instDef] of expanded) {
      if (isRoot) { work.blameInst = u; work.blameMod = mn; }
      const mod = flattenModule(mn);
      if (!mod || work.exceeded) return { blocks, nets: [], groups, userTypes, omittedWrappers };
      expandedMap.set(u, { mn, mod });

      const rename = (r) => `${u}/${r}`;
      for (const [k, v] of Object.entries(mod.blocks)) {
        const rk = rename(k);
        if (Object.hasOwn(blocks, rk)) {
          report('duplicate', `${msgPrefix}block '${rk}' clashes with a block of expanded instance '${u}'`, [...pathPrefix, 'blocks', rk]);
        } else {
          blocks[rk] = v;
        }
      }
      for (const [k, tn] of Object.entries(mod.userTypes)) {
        const rk = rename(k);
        if (Object.hasOwn(blocks, rk) && !Object.hasOwn(userTypes, rk)) userTypes[rk] = tn;
      }
      for (const [g, d] of Object.entries(mod.groups)) {
        const rg = rename(g);
        if (Object.hasOwn(groups, rg) || Object.hasOwn(blocks, rg)) {
          report('duplicate', `${msgPrefix}group '${rg}' clashes with an expanded member of instance '${u}'`, [...pathPrefix, 'groups', rg]);
        } else {
          groups[rg] = { ...d, members: d.members.map(rename) };
        }
      }
      if (!mod.topMembers.length) {
        // Pure pass-through module with no blocks/groups: omit empty generated wrapper (#16)
        omittedWrappers.add(u);
      } else if (Object.hasOwn(groups, u) || Object.hasOwn(blocks, u)) {
        report('duplicate', `${msgPrefix}group '${u}' clashes with an existing block or group`, [...pathPrefix, 'groups', u]);
      } else {
        groups[u] = makeInstanceGroup(u, mn, instDef, mod.topMembers.map(rename), invalidInstanceFields?.get(u));
      }

      if (mod.internal.length && !chargeNets(mod.internal.length, work, report)) return { blocks, nets: [], groups, userTypes, omittedWrappers };
      for (const entry of mod.internal) {
        const n = entry.n;
        extra.push({ raw: null, n: { ...n, from: prefixEp(u, n.from), tos: n.tos.map((t) => prefixEp(u, t)) }, i: null, touched: true });
      }
    }

    // Step 2: Collect outer drivers for all expanded instances in one pass (order-independent)
    const outerDrvByInst = collectOuterDriversAll(parsedEntries, badNetIndices, expandedMap);

    // Step 3: Rewrite all nets across all expanded instances in a single pass
    const ctx = {
      expandedMap, outerDrvByInst, badNetIndices, pathPrefix, msgPrefix, isRoot, work, report,
      cycleReported: new Set(),
    };
    const flatNets = [];
    for (const entry of parsedEntries) {
      const rewritten = rewriteNetSinglePass(entry, ctx);
      if (work.exceeded) return { blocks, nets: [], groups, userTypes, omittedWrappers };
      for (const item of rewritten) flatNets.push(item);
    }
    for (const entry of extra) flatNets.push(entry);
    return { blocks, nets: flatNets, groups, userTypes, omittedWrappers };
  };

  const res = flattenScope(root.blocks, root.nets ?? [], [], '', true);
  // If dynamic expansion budget was exceeded mid-flight, keep the authored collapsed root alongside the module-size error
  if (work.exceeded) return root;

  const groups = mergeRootGroups(root.groups, res.groups, res.omittedWrappers, report);
  const outNets = res.nets.map((x) => (x.touched ? formatNet(x.n) : x.raw));
  const netOrigins = res.nets.map((x) => x.i);
  const hasUtypes = Object.keys(res.userTypes).length > 0;
  return {
    ...root,
    blocks: res.blocks,
    nets: outNets,
    netOrigins,
    ...(groups !== undefined && { groups }),
    ...(hasUtypes && { _utypes: res.userTypes }),
  };
}
