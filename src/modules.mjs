// Reusable sub-circuits: validate `modules:` and flatten `expand: true` instances into plain blocks, nets and groups.
import { parse } from './spec.mjs';
import { MODULE_KEYS, isObj, badName, BAD_NAME_HINT } from './grammar.mjs';
import { REGISTRY } from './registry.mjs';

export { MODULE_KEYS };
export const MAX_DEPTH = 8;
export const MAX_EXPANDED_BLOCKS = 2000;
export const MAX_EXPANDED_NETS = 8000;
export const MAX_EXPANDED_GROUPS = 2000;

const NET_RE = /^\s*(\S*?)\s*->\s*((?:[^:[]|\[[^\]]*\])*?)\s*(?::\s*(.*))?$/s;
const WIDTH_PREFIX_RE = /^[-+]?\d*\.?\d+(?=\s|$)/;

function parseEndpoint(s) {
  const m = /^(.*?)(\[[^\]]*\])?$/s.exec(s.trim());
  return { ref: m[1], sl: m[2] ?? '' };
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
  const tos = m[2].split(',').map((s) => s.trim()).filter(Boolean).map(parseEndpoint);
  return { from: parseEndpoint(m[1]), tos, tail: (m[3] ?? '').trim(), style };
}

function formatNet(n) {
  const tos = n.tos.map((t) => t.ref + t.sl).join(', ');
  return `${n.from.ref}${n.from.sl} -> ${tos}${n.tail ? ` : ${n.tail}` : ''}${n.style ? ` ${n.style}` : ''}`;
}

function withWidth(tail, w) {
  return w && !WIDTH_PREFIX_RE.test(tail) ? `${w}${tail ? ` ${tail}` : ''}` : tail;
}

// a slice at a module port changes the net width, so only the labels of the joined nets carry over
function joinTail(outerTail, innerTail, sliced) {
  if (!sliced) return outerTail || innerTail;
  return [outerTail, innerTail].map((t) => t.replace(/^[-+]?\d*\.?\d+(?=\s|$)\s*/, '')).find(Boolean) ?? '';
}

function ioWidth(defs, k) {
  if (!isObj(defs) || !Object.hasOwn(defs, k)) return undefined;
  const v = defs[k];
  return isObj(v) ? v.width : v;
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

  // instance references (collapsed or expanded) must form a DAG no deeper than MAX_DEPTH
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
  const visit = (mn, stack) => {
    if (stack.includes(mn)) {
      const cyc = [...stack.slice(stack.indexOf(mn)), mn];
      report('module-cycle', `module '${mn}' instantiates itself: ${cyc.join(' -> ')}`, ['modules', mn]);
      for (const x of cyc) bad.add(x);
      return Infinity;
    }
    if (!depth.has(mn)) {
      const d = 1 + Math.max(0, ...depsOf(mn).map((x) => visit(x, [...stack, mn])));
      if (d > MAX_DEPTH && d !== Infinity) {
        report('module-depth', `module '${mn}': modules nest ${d} levels deep (max ${MAX_DEPTH})`, ['modules', mn]);
        bad.add(mn);
      }
      depth.set(mn, d);
    }
    return depth.get(mn);
  };
  for (const mn of Object.keys(mods)) if (isObj(mods[mn])) visit(mn, []);

  // validate each module once against interface summaries only (no recursive flattening of collapsed hierarchies)
  for (const [mn] of [...depth].sort((a, b) => a[1] - b[1])) {
    if (bad.has(mn)) continue;
    const { inputs, outputs, blocks, nets, types: mt } = mods[mn];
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
      ...(refKeys.length > 0 && { modules: refMods }),
    };
    const r = parse(specObj, { defaults: { types: rootTypes }, _skip: refKeys.length ? new Set(refKeys) : undefined });
    for (const d of r.errors) {
      report(d.code, `module '${mn}': ${d.message}`, ['modules', mn, ...unfmtPath(d.path)], { valid: d.valid, suggestion: d.suggestion });
    }
    if (r.errors.length) bad.add(mn);
  }
  return bad;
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
    if (isIn) mapPush(fan, n.from.ref, { sl: n.from.sl, tos, tail: n.tail, style: n.style });
    else internal.push({ raw: null, n: { ...n, tos }, i: null, touched: true });
  }
  return { fan, drv, internal };
}

function collectOuterDrivers(slotIndices, slots, portAt) {
  const outerDrv = new Map();
  for (const slotIdx of slotIndices) {
    for (const entry of slots[slotIdx]) {
      const n = entry.n;
      if (!n) continue;
      for (const t of n.tos) {
        const a = portAt(t);
        if (a !== null) outerDrv.set(a, { from: n.from, ts: t.sl, tail: n.tail, style: n.style });
      }
    }
  }
  return outerDrv;
}

function rewriteNetForInstance(entry, ctx) {
  const { u, mn, M, ins, outs, fan, drv, outerDrv, portAt, quiet, report } = ctx;
  const n = entry.n;
  if (!n || (portAt(n.from) === null && !n.tos.some((t) => portAt(t) !== null))) return [entry];

  const path = ['nets', entry.i];
  const fail = (msg) => {
    if (!quiet) report('module-slice', `net #${entry.i + 1}: ${msg} at instance '${u}' (composing slices is not supported)`, path);
  };
  const oneSlice = (...s) => (s.filter(Boolean).length > 1 ? (fail('two slices meet'), undefined) : s.find(Boolean) ?? '');
  const unknown = (p, dir, list) => {
    if (!quiet) report('unknown-port', `net #${entry.i + 1}: module instance '${u}' (${mn}) has no ${dir} port '${p}'`, path, { valid: list });
  };

  const y = portAt(n.from);
  let srcs;
  if (y === null) {
    srcs = [{ from: n.from, tsl: '', tail: n.tail, style: n.style }];
  } else if (!outs.has(y)) {
    unknown(y, 'output', [...outs]);
    return [];
  } else {
    srcs = (drv.get(y) ?? []).flatMap((d) => {
      if (d.isIn) {
        const o = outerDrv.get(d.src.ref);
        if (!o) return [];
        if (o.ts || d.src.sl || d.ws || n.from.sl) { fail('a slice on a pass-through port'); return []; }
        return [{ from: o.from, tsl: '', tail: n.tail || o.tail || d.tail, style: n.style || o.style || d.style }];
      }
      const fsl = oneSlice(d.src.sl, n.from.sl);
      if (fsl === undefined) return [];
      const srcEp = prefixEp(u, d.src);
      const tail = withWidth(joinTail(n.tail, d.tail, d.ws || n.from.sl), !fsl && !d.ws && ioWidth(M.outputs, y));
      return [{ from: { ref: srcEp.ref, sl: fsl }, tsl: d.ws, tail, style: n.style || d.style }];
    });
  }

  const out = [];
  for (const s of srcs) {
    const base = { from: s.from, tos: [], tail: s.tail, style: s.style };
    for (const t of n.tos) {
      const a = portAt(t);
      if (a === null) {
        const sl = oneSlice(t.sl, s.tsl);
        if (sl !== undefined) base.tos.push({ ref: t.ref, sl });
        continue;
      }
      if (!ins.has(a)) { unknown(a, 'input', [...ins]); continue; }
      for (const f of fan.get(a) ?? []) {
        if (t.sl && f.sl) { fail('slices on both sides of a module port'); continue; }
        const fsl = oneSlice(s.from.sl, f.sl);
        const tos = f.tos.map((it) => ({ ref: prefixEp(u, it).ref, sl: oneSlice(it.sl, t.sl, s.tsl) }));
        if (fsl === undefined || tos.some((it) => it.sl === undefined)) continue;
        if (!f.sl && !t.sl && !s.tsl && !f.tail && !f.style) base.tos.push(...tos);
        else {
          const tail = withWidth(joinTail(s.tail, f.tail, f.sl || t.sl || s.tsl), !f.sl && !t.sl && ioWidth(M.inputs, a));
          out.push({ from: { ref: s.from.ref, sl: fsl }, tos, tail, style: s.style || f.style });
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
  const bad = skip ?? validateModules(mods, root, defaults, report);
  // short-circuit when every declared module is skipped (e.g., standalone interface-summary validation)
  if (skip && Object.keys(mods).every((k) => bad.has(k))) return root;
  if (!isObj(root.blocks) || (root.nets !== undefined && !Array.isArray(root.nets))) return root;   // parse reports the bad structure

  // shortcut: module-local types are merged into the top-level types (first definition wins); add per-module type scoping if names clash
  const types = isObj(root.types) ? copyIntoNullProto(root.types) : root.types;
  const sizeCache = new Map();
  const flatCache = new Map();

  const flattenModule = (mn) => {
    if (flatCache.has(mn)) return flatCache.get(mn);
    const M = mods[mn];
    if (isObj(M.types) && isObj(types)) {
      for (const [k, v] of Object.entries(M.types)) if (!Object.hasOwn(types, k)) types[k] = v;
    }
    const inner = flattenScope(isObj(M.blocks) ? M.blocks : {}, Array.isArray(M.nets) ? M.nets : [], true, null);
    const childMembers = new Set();
    for (const d of Object.values(inner.groups)) for (const m of d.members) childMembers.add(m);
    const topMembers = [...Object.keys(inner.blocks), ...Object.keys(inner.groups)].filter((m) => !childMembers.has(m));
    const ins = new Set(isObj(M.inputs) ? Object.keys(M.inputs) : []);
    const outs = new Set(isObj(M.outputs) ? Object.keys(M.outputs) : []);
    const { fan, drv, internal } = indexInnerNets(inner.nets, ins, outs);
    const cached = { M, blocks: inner.blocks, groups: inner.groups, topMembers, ins, outs, fan, drv, internal };
    flatCache.set(mn, cached);
    return cached;
  };

  const flattenScope = (blocks0, nets0, quiet, budget) => {
    const blocks = Object.create(null);
    const groups = Object.create(null);
    const extra = [];
    const expanded = [];
    const expandedSet = new Set();

    for (const [u, b] of Object.entries(blocks0)) {
      const mn = expandedModuleName(b, mods, bad);
      if (!mn) { blocks[u] = b; continue; }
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
      expanded.push([u, mn]);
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
    for (const [u, mn] of expanded) {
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
      groups[u] = { label: `${u}: ${mn}`, members: mod.topMembers.map(rename) };

      for (const entry of mod.internal) {
        const n = entry.n;
        extra.push({ raw: null, n: { ...n, from: prefixEp(u, n.from), tos: n.tos.map((t) => prefixEp(u, t)) }, i: null, touched: true });
      }
      liveNets += mod.internal.length;

      const touchedSlots = [...new Set(byInst.get(u) ?? [])].sort((a, b) => a - b);
      if (!touchedSlots.length) continue;

      const portAt = (e) => (e.ref.startsWith(`${u}.`) ? e.ref.slice(u.length + 1) : null);
      const outerDrv = collectOuterDrivers(touchedSlots, slots, portAt);
      const ctx = { u, mn, M: mod.M, ins: mod.ins, outs: mod.outs, fan: mod.fan, drv: mod.drv, outerDrv, portAt, quiet, report };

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
  const res = flattenScope(root.blocks, root.nets ?? [], false, initialBudget);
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
    ...(types !== undefined && { types }),
  };
}
