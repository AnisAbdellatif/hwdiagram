// Reusable sub-circuits: validate `modules:` and flatten `expand: true` instances into plain blocks, nets and groups.
import { parse, badName } from './spec.mjs';
import { REGISTRY } from './registry.mjs';

export const MODULE_KEYS = ['inputs', 'outputs', 'blocks', 'nets', 'types'];
const MAX_DEPTH = 8;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NET = /^\s*(\S*?)\s*->\s*((?:[^:[]|\[[^\]]*\])*?)\s*(?::\s*(.*))?$/s;
const ep = (s) => { const m = /^(.*?)(\[[^\]]*\])?$/s.exec(s.trim()); return { ref: m[1], sl: m[2] ?? '' }; };
const parseNet = (line) => {
  if (isObj(line)) {
    const e = Object.entries(line);
    if (e.length !== 1 || (e[0][1] !== null && typeof e[0][1] === 'object')) return null;
    line = `${e[0][0]}: ${e[0][1] ?? ''}`;
  }
  if (typeof line !== 'string') return null;
  let style = '';
  const m = NET.exec(line.replace(/\s*(\{[^{}]*\})\s*$/, (_, s) => { style = s; return ''; }));
  return m && { from: ep(m[1]), tos: m[2].split(',').map((s) => s.trim()).filter(Boolean).map(ep), tail: (m[3] ?? '').trim(), style };
};
const show = (n) => `${n.from.ref}${n.from.sl} -> ${n.tos.map((t) => t.ref + t.sl).join(', ')}${n.tail ? ` : ${n.tail}` : ''}${n.style ? ` ${n.style}` : ''}`;
const withWidth = (tail, w) => (w && !/^[-+]?\d*\.?\d+(?=\s|$)/.test(tail) ? `${w}${tail ? ` ${tail}` : ''}` : tail);
// a slice at a module port changes the net width, so only the labels of the joined nets carry over
const joinTail = (o, i, sliced) => (sliced ? [o, i].map((t) => t.replace(/^[-+]?\d*\.?\d+(?=\s|$)\s*/, '')).find(Boolean) ?? '' : o || i);
const ioWidth = (defs, k) => { const v = defs?.[k]; return isObj(v) ? v.width : v; };
const unfmt = (s) => (s.match(/[^.[\]]+|\[\d+\]/g) ?? []).map((t) => (t[0] === '[' ? Number(t.slice(1, -1)) : t));
const push = (m, k, v) => m.set(k, [...(m.get(k) ?? []), v]);

/** expandModules(root, report, {defaults, skip}): returns a new root where every `expand: true` instance is inlined.
 *  Validates the modules first unless `skip` (the set of broken modules, passed by the standalone sub-parse) is given. */
export function expandModules(root, report, { defaults = {}, skip } = {}) {
  const mods = root.modules;
  if (!isObj(mods)) { if (!skip) report('bad-structure', "'modules' must be a mapping of name: {inputs, outputs, blocks, nets}", ['modules']); return root; }
  let bad = skip;
  if (!bad) {
    bad = new Set();
    const types = { ...(isObj(defaults.types) ? defaults.types : {}), ...(isObj(root.types) ? root.types : {}) };
    for (const [mn, m] of Object.entries(mods)) {
      const mp = ['modules', mn];
      if (badName(mn)) report('bad-name', `'${mn}' is not a valid module name (no whitespace, '.', ',', ':', '[', ']' or '->')`, mp);
      if (Object.hasOwn(REGISTRY, mn) || Object.hasOwn(types, mn)) bad.add(mn);   // the clash is reported by parse
      if (!isObj(m)) { report('bad-structure', `module '${mn}' must be a mapping with inputs, outputs, blocks, nets`, mp); bad.add(mn); continue; }
      for (const k of Object.keys(m)) if (!MODULE_KEYS.includes(k)) { report('bad-module', `module '${mn}': '${k}' is not allowed in a module`, [...mp, k], { valid: MODULE_KEYS }); bad.add(mn); }
    }
    // instance references (collapsed or expanded) must form a DAG no deeper than MAX_DEPTH
    const deps = (mn) => [...new Set(Object.values(isObj(mods[mn]?.blocks) ? mods[mn].blocks : {}).map((b) => b?.type).filter((t) => typeof t === 'string' && Object.hasOwn(mods, t)))];
    const depth = new Map();
    const visit = (mn, stack) => {
      if (stack.includes(mn)) {
        const cyc = [...stack.slice(stack.indexOf(mn)), mn];
        report('module-cycle', `module '${mn}' instantiates itself: ${cyc.join(' -> ')}`, ['modules', mn]);
        cyc.forEach((x) => bad.add(x));
        return Infinity;
      }
      if (!depth.has(mn)) {
        const d = 1 + Math.max(0, ...deps(mn).map((x) => visit(x, [...stack, mn])));
        if (d > MAX_DEPTH && d !== Infinity) { report('module-depth', `module '${mn}': modules nest ${d} levels deep (max ${MAX_DEPTH})`, ['modules', mn]); bad.add(mn); }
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
      for (const d of r.errors) report(d.code, `module '${mn}': ${d.message}`, ['modules', mn, ...unfmt(d.path)], { valid: d.valid, suggestion: d.suggestion });
      if (r.errors.length) bad.add(mn);
    }
  }
  if (!isObj(root.blocks) || (root.nets !== undefined && !Array.isArray(root.nets))) return root;   // parse reports the bad structure

  // shortcut: module-local types are merged into the top-level types (first definition wins); add per-module type scoping if names clash
  const types = isObj(root.types) ? { ...root.types } : root.types;
  const flat = (blocks0, nets0, quiet) => {
    const blocks = {}, groups = {}, extra = [];
    let nets = nets0.map((line, i) => ({ line, i }));
    for (const [u, b] of Object.entries(blocks0)) {
      const mn = isObj(b) && b.expand === true && typeof b.type === 'string' && Object.hasOwn(mods, b.type) && !bad.has(b.type) ? b.type : null;
      if (!mn) { blocks[u] = b; continue; }
      const M = mods[mn], inner = flat(isObj(M.blocks) ? M.blocks : {}, Array.isArray(M.nets) ? M.nets : [], true);
      if (isObj(M.types) && isObj(types)) for (const [k, v] of Object.entries(M.types)) if (!Object.hasOwn(types, k)) types[k] = v;
      const rn = (r) => `${u}/${r}`, child = new Set();
      for (const [k, v] of Object.entries(inner.blocks)) {
        if (!quiet && Object.hasOwn(blocks0, rn(k))) report('duplicate', `block '${rn(k)}' clashes with a block of expanded instance '${u}'`, ['blocks', rn(k)]);
        blocks[rn(k)] = v;
      }
      for (const [g, d] of Object.entries(inner.groups)) groups[rn(g)] = { ...d, members: d.members.map((m) => (child.add(m), rn(m))) };
      groups[u] = { label: `${u}: ${mn}`, members: [...Object.keys(inner.blocks), ...Object.keys(inner.groups)].filter((m) => !child.has(m)).map(rn) };

      // inner nets: internal ones are renamed, the rest are indexed by module port
      const ins = Object.keys(isObj(M.inputs) ? M.inputs : {}), outs = Object.keys(isObj(M.outputs) ? M.outputs : {});
      const fan = new Map(), drv = new Map(), ren = (e) => (e.ref.includes('.') ? { ...e, ref: rn(e.ref) } : e);
      for (const { line } of inner.nets) {
        const n = parseNet(line);
        if (!n) continue;
        const from = ren(n.from), isIn = ins.includes(n.from.ref), tos = [];
        for (const t of n.tos) if (outs.includes(t.ref)) push(drv, t.ref, { src: from, isIn, ws: t.sl, tail: n.tail, style: n.style }); else tos.push(ren(t));
        if (!tos.length) continue;
        if (isIn) push(fan, n.from.ref, { sl: n.from.sl, tos, tail: n.tail, style: n.style });
        else extra.push({ line: show({ ...n, from, tos }), i: null });
      }

      // outer nets touching u.<port>
      const at = (e) => (e.ref.startsWith(`${u}.`) ? e.ref.slice(u.length + 1) : null);
      const parsed = nets.map((x) => { const n = parseNet(x.line); return { ...x, n: n && (at(n.from) !== null || n.tos.some((t) => at(t) !== null)) ? n : null }; });
      const outerDrv = new Map();
      for (const { n } of parsed) if (n) for (const t of n.tos) if (at(t) !== null) outerDrv.set(at(t), { from: n.from, ts: t.sl, tail: n.tail, style: n.style });
      const next = [];
      for (const x of parsed) {
        const n = x.n, path = ['nets', x.i];
        if (!n) { next.push(x); continue; }
        const fail = (msg) => { if (!quiet) report('module-slice', `net #${x.i + 1}: ${msg} at instance '${u}' (composing slices is not supported)`, path); };
        // shortcut: two slices meeting at one module port are not composed into one range; compute the combined range if needed
        const one = (...s) => (s.filter(Boolean).length > 1 ? (fail('two slices meet'), undefined) : s.find(Boolean) ?? '');
        const unknown = (p, dir, list) => { if (!quiet) report('unknown-port', `net #${x.i + 1}: module instance '${u}' (${mn}) has no ${dir} port '${p}'`, path, { valid: list }); };
        const y = at(n.from);
        let srcs;
        if (y === null) srcs = [{ from: n.from, tsl: '', tail: n.tail, style: n.style }];
        else if (!outs.includes(y)) { unknown(y, 'output', outs); continue; }
        else srcs = (drv.get(y) ?? []).flatMap((d) => {
          if (d.isIn) {   // pass-through a -> y: outer source of u.a drives the outer targets of u.y
            const o = outerDrv.get(d.src.ref);
            if (!o) return [];
            if (o.ts || d.src.sl || d.ws || n.from.sl) { fail('a slice on a pass-through port'); return []; }
            return [{ from: o.from, tsl: '', tail: n.tail || o.tail || d.tail, style: n.style || o.style || d.style }];
          }
          const fsl = one(d.src.sl, n.from.sl);
          return fsl === undefined ? [] : [{ from: { ref: d.src.ref, sl: fsl }, tsl: d.ws, tail: withWidth(joinTail(n.tail, d.tail, d.ws || n.from.sl), !fsl && !d.ws && ioWidth(M.outputs, y)), style: n.style || d.style }];
        });
        const out = [];
        for (const s of srcs) {
          const base = { from: s.from, tos: [], tail: s.tail, style: s.style };
          for (const t of n.tos) {
            const a = at(t);
            if (a === null) { const sl = one(t.sl, s.tsl); if (sl !== undefined) base.tos.push({ ref: t.ref, sl }); continue; }
            if (!ins.includes(a)) { unknown(a, 'input', ins); continue; }
            for (const f of fan.get(a) ?? []) {
              if (t.sl && f.sl) { fail('slices on both sides of a module port'); continue; }
              const fsl = one(s.from.sl, f.sl), tos = f.tos.map((it) => ({ ref: it.ref, sl: one(it.sl, t.sl, s.tsl) }));
              if (fsl === undefined || tos.some((it) => it.sl === undefined)) continue;
              if (!f.sl && !t.sl && !s.tsl && !f.tail && !f.style) base.tos.push(...tos);
              else out.push({ from: { ref: s.from.ref, sl: fsl }, tos, tail: withWidth(joinTail(s.tail, f.tail, f.sl || t.sl || s.tsl), !f.sl && !t.sl && ioWidth(M.inputs, a)), style: s.style || f.style });
            }
          }
          if (base.tos.length) out.unshift(base);
        }
        // shortcut: a net that vanishes or splits shifts the indices (and so the line numbers) of the nets after it
        next.push(...out.map((o) => ({ line: show(o), i: x.i })));
      }
      nets = next;
    }
    return { blocks, nets: [...nets, ...extra], groups };
  };
  const res = flat(root.blocks, root.nets ?? [], false);
  let groups = root.groups;
  if (Object.keys(res.groups).length && (groups === undefined || isObj(groups))) {
    groups = { ...groups };
    for (const [g, d] of Object.entries(res.groups)) {
      if (Object.hasOwn(groups, g)) report('duplicate', `group '${g}' has the same name as an expanded module instance`, ['groups', g]);
      else groups[g] = d;
    }
  }
  return { ...root, blocks: res.blocks, nets: res.nets.map((x) => x.line), ...(groups !== undefined && { groups }), ...(types !== undefined && { types }) };
}
