// Reusable sub-circuits: validate `modules:` and flatten `expand: true` instances into plain blocks, nets and groups.
import { parse } from './spec.mjs';
import { MODULE_KEYS, isObj, badName, BAD_NAME_HINT } from './grammar.mjs';
import { REGISTRY } from './registry.mjs';

export { MODULE_KEYS };
const MAX_DEPTH = 8;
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
  const types = copyIntoNullProto(defaults.types);
  if (isObj(root.types)) for (const [k, v] of Object.entries(root.types)) types[k] = v;

  for (const [mn, m] of Object.entries(mods)) {
    const mp = ['modules', mn];
    if (badName(mn)) report('bad-name', `'${mn}' is not a valid module name (${BAD_NAME_HINT})`, mp);
    if (Object.hasOwn(REGISTRY, mn) || Object.hasOwn(types, mn)) bad.add(mn);   // the clash is reported by parse
    if (!isObj(m)) { report('bad-structure', `module '${mn}' must be a mapping with inputs, outputs, blocks, nets`, mp); bad.add(mn); continue; }
    for (const k of Object.keys(m)) {
      if (!MODULE_KEYS.includes(k)) {
        report('bad-module', `module '${mn}': '${k}' is not allowed in a module`, [...mp, k], { valid: MODULE_KEYS });
        bad.add(mn);
      }
    }
  }

  // instance references (collapsed or expanded) must form a DAG no deeper than MAX_DEPTH
  const deps = (mn) => {
    const blks = isObj(mods[mn]?.blocks) ? mods[mn].blocks : {};
    return [...new Set(Object.values(blks).map((b) => (isObj(b) ? b.type : null)).filter((t) => typeof t === 'string' && Object.hasOwn(mods, t)))];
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
      const d = 1 + Math.max(0, ...deps(mn).map((x) => visit(x, [...stack, mn])));
      if (d > MAX_DEPTH && d !== Infinity) {
        report('module-depth', `module '${mn}': modules nest ${d} levels deep (max ${MAX_DEPTH})`, ['modules', mn]);
        bad.add(mn);
      }
      depth.set(mn, d);
    }
    return depth.get(mn);
  };
  for (const mn of Object.keys(mods)) if (isObj(mods[mn])) visit(mn, []);

  // validate each module once as a standalone spec, innermost first so broken nested modules stay collapsed
  for (const [mn] of [...depth].sort((a, b) => a[1] - b[1])) {
    if (bad.has(mn)) continue;
    const { inputs, outputs, blocks, nets, types: mt } = mods[mn];
    const r = parse({ inputs, outputs, blocks, nets, types: mt, modules: mods }, { defaults: { types }, _skip: bad });
    for (const d of r.errors) {
      report(d.code, `module '${mn}': ${d.message}`, ['modules', mn, ...unfmtPath(d.path)], { valid: d.valid, suggestion: d.suggestion });
    }
    if (r.errors.length) bad.add(mn);
  }
  return bad;
}

/** Partition a module's inner nets into internal nets, input fan-out, and output drivers. */
function indexInnerNets(innerNets, ins, outs, renameRef) {
  const fan = new Map(), drv = new Map(), internal = [];
  const renameEp = (e) => (e.ref.includes('.') ? { ...e, ref: renameRef(e.ref) } : e);
  for (const entry of innerNets) {
    const n = entry.n;
    if (!n) continue;
    const from = renameEp(n.from);
    const isIn = ins.has(n.from.ref);
    const tos = [];
    for (const t of n.tos) {
      if (outs.has(t.ref)) mapPush(drv, t.ref, { src: from, isIn, ws: t.sl, tail: n.tail, style: n.style });
      else tos.push(renameEp(t));
    }
    if (!tos.length) continue;
    if (isIn) mapPush(fan, n.from.ref, { sl: n.from.sl, tos, tail: n.tail, style: n.style });
    else internal.push({ raw: null, n: { ...n, from, tos }, i: null, touched: true });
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
      const tail = withWidth(joinTail(n.tail, d.tail, d.ws || n.from.sl), !fsl && !d.ws && ioWidth(M.outputs, y));
      return [{ from: { ref: d.src.ref, sl: fsl }, tsl: d.ws, tail, style: n.style || d.style }];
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
        const tos = f.tos.map((it) => ({ ref: it.ref, sl: oneSlice(it.sl, t.sl, s.tsl) }));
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
  if (!isObj(root.blocks) || (root.nets !== undefined && !Array.isArray(root.nets))) return root;   // parse reports the bad structure

  // shortcut: module-local types are merged into the top-level types (first definition wins); add per-module type scoping if names clash
  const types = isObj(root.types) ? copyIntoNullProto(root.types) : root.types;

  const flattenScope = (blocks0, nets0, quiet) => {
    const blocks = Object.create(null);
    const groups = Object.create(null);
    const extra = [];
    const expanded = [];
    const expandedSet = new Set();

    for (const [u, b] of Object.entries(blocks0)) {
      const mn = expandedModuleName(b, mods, bad);
      if (mn) { expanded.push([u, mn]); expandedSet.add(u); }
      else blocks[u] = b;
    }

    // parse outer nets once and index slots by expanded instance name
    const slots = nets0.map((line, i) => [{ raw: line, n: parseNet(line), i, touched: false }]);
    const byInst = new Map();
    if (expanded.length) {
      for (let idx = 0; idx < slots.length; idx++) {
        indexNetForInstances(slots[idx][0].n, idx, expandedSet, byInst);
      }
    }

    const remainingExpanded = new Set(expandedSet);
    for (const [u, mn] of expanded) {
      remainingExpanded.delete(u);
      const M = mods[mn];
      const inner = flattenScope(isObj(M.blocks) ? M.blocks : {}, Array.isArray(M.nets) ? M.nets : [], true);
      if (isObj(M.types) && isObj(types)) {
        for (const [k, v] of Object.entries(M.types)) if (!Object.hasOwn(types, k)) types[k] = v;
      }

      const rename = (r) => `${u}/${r}`;
      const childMembers = new Set();
      for (const [k, v] of Object.entries(inner.blocks)) {
        if (!quiet && Object.hasOwn(blocks0, rename(k))) {
          report('duplicate', `block '${rename(k)}' clashes with a block of expanded instance '${u}'`, ['blocks', rename(k)]);
        }
        blocks[rename(k)] = v;
      }
      for (const [g, d] of Object.entries(inner.groups)) {
        groups[rename(g)] = { ...d, members: d.members.map((m) => (childMembers.add(m), rename(m))) };
      }
      groups[u] = {
        label: `${u}: ${mn}`,
        members: [...Object.keys(inner.blocks), ...Object.keys(inner.groups)].filter((m) => !childMembers.has(m)).map(rename),
      };

      const ins = new Set(isObj(M.inputs) ? Object.keys(M.inputs) : []);
      const outs = new Set(isObj(M.outputs) ? Object.keys(M.outputs) : []);
      const { fan, drv, internal } = indexInnerNets(inner.nets, ins, outs, rename);
      extra.push(...internal);

      const touchedSlots = [...new Set(byInst.get(u) ?? [])].sort((a, b) => a - b);
      if (!touchedSlots.length) continue;

      const portAt = (e) => (e.ref.startsWith(`${u}.`) ? e.ref.slice(u.length + 1) : null);
      const outerDrv = collectOuterDrivers(touchedSlots, slots, portAt);
      const ctx = { u, mn, M, ins, outs, fan, drv, outerDrv, portAt, quiet, report };

      for (const slotIdx of touchedSlots) {
        const nextSlot = [];
        for (const entry of slots[slotIdx]) {
          const rewritten = rewriteNetForInstance(entry, ctx);
          for (const item of rewritten) {
            nextSlot.push(item);
            if (item.touched && remainingExpanded.size) {
              indexNetForInstances(item.n, slotIdx, remainingExpanded, byInst);
            }
          }
        }
        slots[slotIdx] = nextSlot;
      }
    }

    const flatNets = [];
    for (const slot of slots) for (const entry of slot) flatNets.push(entry);
    for (const entry of extra) flatNets.push(entry);
    return { blocks, nets: flatNets, groups };
  };

  const res = flattenScope(root.blocks, root.nets ?? [], false);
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
