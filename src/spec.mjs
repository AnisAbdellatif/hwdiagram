// Parse + validate the YAML spec (text or pre-parsed object). Returns { model, errors, warnings }; diagnostics are objects an LLM can act on.
import YAML from 'yaml';
import { DEFAULT_THEME } from './measure.mjs';
import { REGISTRY, TYPES, SHAPES } from './registry.mjs';
import { THEMES } from './themes.mjs';

export { TYPES };
const COMMON_KEYS = ['type', 'label', 'ports', 'fill', 'stroke', 'dash', 'size'];   // allowed on every block / type def
const TOP_KEYS = ['title', 'inputs', 'outputs', 'blocks', 'nets', 'theme', 'types'];
const SIDE_ALIAS = { west: 'W', east: 'E', north: 'N', south: 'S' };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const okWidth = (w) => Number.isSafeInteger(w) && w > 0;
const badName = (s) => !s || /[\s.,]|->/.test(s);
const okColour = (v) => typeof v === 'string' && !!v.trim() && !/["'<>]/.test(v);

const lev = (a, b) => {
  let p = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = c;
  }
  return p[b.length];
};
/** closest candidate within distance 2 (and not a total rewrite), else undefined */
const closest = (s, list) => {
  s = String(s).toLowerCase();
  let best, bd = 3;
  for (const v of list) { const d = lev(s, String(v).toLowerCase()); if (d < bd && d < s.length) { bd = d; best = v; } }
  return best;
};
const fmt = (p) => p.map((k, i) => (typeof k === 'number' ? `[${k}]` : i ? `.${k}` : k)).join('');

/** parse(spec, { defaults: { types, theme }, theme: presetName }): defaults merge under the spec (spec wins); `theme` forces a preset */
export function parse(input, { defaults = {}, theme: forcePreset } = {}) {
  const diags = [];
  let doc = null, lc, root = input;
  if (typeof input === 'string') {
    lc = new YAML.LineCounter();
    doc = YAML.parseDocument(input, { lineCounter: lc });
    if (doc.errors.length) {
      const e = doc.errors[0], [l] = e.linePos ?? [];
      return { model: null, errors: [{ code: 'yaml', severity: 'error', message: e.message, path: '', line: l?.line ?? null, col: l?.col ?? null }], warnings: [] };
    }
    root = doc.toJS() ?? {};
  }
  const node = (a) => {
    if (!a.length) return doc.contents;
    const par = doc.getIn(a.slice(0, -1), true);
    return YAML.isMap(par) ? par.items.find((x) => x.key?.value === a.at(-1))?.key : doc.getIn(a, true);
  };
  const where = (p) => {
    if (doc) for (const a = [...p]; ; a.pop()) {
      const r = node(a)?.range;
      if (r) { const { line, col } = lc.linePos(r[0]); return { line, col }; }
      if (!a.length) break;
    }
    return { line: null, col: null };
  };
  const add = (severity) => (code, message, path, extra = {}) => {
    for (const k in extra) if (extra[k] === undefined) delete extra[k];
    diags.push({ code, severity, message, path: fmt(path), ...where(path), ...extra });
  };
  const err = add('error'), warn = add('warning');
  const fail = () => ({ model: null, errors: diags.filter((d) => d.severity === 'error'), warnings: [] });

  if (!isObj(root)) { err('bad-structure', 'the spec must be a mapping with inputs/outputs/blocks/nets', []); return fail(); }
  for (const k of Object.keys(root)) if (!TOP_KEYS.includes(k)) warn('unknown-key', `unknown top-level key '${k}'`, [k], { valid: TOP_KEYS, suggestion: closest(k, TOP_KEYS) });
  const section = (name, isType, what, dflt) => {
    const v = root[name];
    if (v === undefined) return dflt;
    if (!isType(v)) { err('bad-structure', `'${name}' must be ${what}`, [name]); return dflt; }
    return v;
  };
  const inputs = section('inputs', isObj, 'a mapping of name: width', {});
  const outputs = section('outputs', isObj, 'a mapping of name: width', {});
  const bdefs = section('blocks', isObj, 'a mapping of name: {type, ...}', {});
  const netDefs = section('nets', Array.isArray, 'a list of net strings', []);
  const asTheme = (v) => (typeof v === 'string' ? { preset: v } : isObj(v) ? v : {});
  const themeIn = section('theme', (v) => isObj(v) || typeof v === 'string', `a preset name (${Object.keys(THEMES).join(', ')}) or a mapping`, {});
  const { preset, ...theme } = { ...asTheme(defaults.theme), ...asTheme(themeIn), ...(forcePreset ? { preset: forcePreset } : {}) };
  const THEME_KEYS = Object.keys(DEFAULT_THEME), PRESETS = Object.keys(THEMES);
  if (preset !== undefined && !Object.hasOwn(THEMES, preset)) err('bad-theme', `unknown theme preset ${JSON.stringify(preset)}`, typeof root.theme === 'string' ? ['theme'] : ['theme', 'preset'], { valid: PRESETS, suggestion: closest(preset, PRESETS) });
  for (const [k, v] of Object.entries(theme)) {
    const tp = ['theme', k], d = DEFAULT_THEME[k];
    if (d === undefined) warn('unknown-key', `unknown theme key '${k}'`, tp, { valid: ['preset', ...THEME_KEYS], suggestion: closest(k, ['preset', ...THEME_KEYS]) });
    else if (typeof d === 'number') { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) err('bad-theme', `theme.${k} must be a positive number, got ${JSON.stringify(v)}`, tp); }
    else if (k === 'font') { if (typeof v !== 'string' || !v.trim()) err('bad-theme', `theme.font must be a non-empty font-family string`, tp); }
    else if (!okColour(v)) err('bad-theme', `theme.${k} must be a colour string like '#dbe9f7' (no quotes or angle brackets), got ${JSON.stringify(v)}`, tp);
  }
  if (Object.hasOwn(THEMES, preset ?? '')) Object.assign(theme, { ...THEMES[preset], ...theme });

  // user types: {name: {extends: <type>, ...defaults}}, resolved to a built-in base + merged defaults
  const tdefs = { ...(isObj(defaults.types) ? defaults.types : {}), ...section('types', isObj, 'a mapping of name: {extends: box, shape, fill, ports, ...}', {}) };
  const checkFields = (obj, base, path, who, extra = []) => {
    const ent = REGISTRY[base], keys = [...COMMON_KEYS, ...extra, ...Object.keys(ent.options)];
    for (const [k, v] of Object.entries(obj)) {
      const kp = [...path, k], kind = ent.options[k];
      if (!keys.includes(k)) warn('unknown-key', `${who}: unknown key '${k}'`, kp, { valid: keys, suggestion: closest(k, keys) });
      else if (kind === 'int') { if (!(Number.isInteger(v) && v >= 1 && v <= 16)) err('bad-option', `${who}: ${k} must be an integer 1..16`, kp); }
      else if (kind === 'bool') { if (typeof v !== 'boolean') err('bad-option', `${who}: ${k} must be true or false`, kp); }
      else if (kind === 'list') { if (!Array.isArray(v)) err('bad-option', `${who}: ${k} must be a list`, kp); }
      else if (kind === 'shape') { if (!Object.hasOwn(SHAPES, v)) err('unknown-shape', `${who}: unknown shape ${JSON.stringify(v)}`, kp, { valid: Object.keys(SHAPES), suggestion: closest(v, Object.keys(SHAPES)) }); }
      else if (k === 'label') { if (typeof v !== 'string') err('bad-option', `${who}: label must be a string`, kp); }
      else if (k === 'fill' || k === 'stroke') { if (!okColour(v)) err('bad-option', `${who}: ${k} must be a colour string like '#eef' (no quotes or angle brackets)`, kp); }
      else if (k === 'dash') { if (!(typeof v === 'number' ? v > 0 && Number.isFinite(v) : /^\d+(\.\d+)?([ ,]+\d+(\.\d+)?)*$/.test(String(v)))) err('bad-option', `${who}: dash must be a positive number or a list like '4 2'`, kp); }
      else if (k === 'size') { if (!(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0))) err('bad-option', `${who}: size must be [width, height] with positive numbers`, kp); }
    }
  };
  const utypes = Object.create(null);   // name -> { base, def }
  for (const [tn, d] of Object.entries(tdefs)) {
    const tp = ['types', tn], names = [...TYPES, ...Object.keys(tdefs)];
    if (Object.hasOwn(REGISTRY, tn)) { err('bad-type-def', `types.${tn}: '${tn}' is a built-in type and cannot be redefined`, tp); continue; }
    if (badName(tn)) err('bad-name', `'${tn}' is not a valid type name (no whitespace, '.', ',' or '->')`, tp);
    if (!isObj(d)) { err('bad-type-def', `types.${tn} must be a mapping like {extends: box, shape: rounded}`, tp); continue; }
    const ext = d.extends ?? 'box';
    if (typeof ext !== 'string' || !names.includes(ext)) { err('bad-type-def', `types.${tn}: unknown extends ${JSON.stringify(ext)}`, [...tp, 'extends'], { valid: names, suggestion: closest(ext, names) }); continue; }
    const chain = [tn];
    for (let cur = ext; !Object.hasOwn(REGISTRY, cur); cur = tdefs[cur].extends ?? 'box') {
      if (chain.includes(cur)) { err('bad-type-def', `types.${tn}: extends cycle ${[...chain, cur].join(' -> ')}`, [...tp, 'extends']); chain.length = 0; break; }
      if (!isObj(tdefs[cur]) || !names.includes(tdefs[cur].extends ?? 'box')) { chain.length = 0; break; }   // reported on that type
      chain.push(cur);
    }
    if (!chain.length) continue;
    let base = tdefs[chain.at(-1)].extends ?? 'box';
    const { extends: _, ...def } = Object.assign({}, ...chain.reverse().map((n) => tdefs[n]));
    checkFields(d, base, tp, `type '${tn}'`, ['extends']);
    utypes[tn] = { base, def };
  }
  const allTypes = [...TYPES, ...Object.keys(utypes)];

  const ios = Object.create(null);   // name -> { dir: 'in'|'out', width }
  for (const [sec, dir, defs] of [['inputs', 'in', inputs], ['outputs', 'out', outputs]]) {
    for (const [k, w] of Object.entries(defs)) {
      if (badName(k)) err('bad-name', `'${k}' is not a valid name (no whitespace, '.', ',' or '->')`, [sec, k]);
      if (!okWidth(w)) err('bad-width', `${sec}.${k}: width must be a positive integer, got ${JSON.stringify(w)}`, [sec, k]);
      if (ios[k]) err('duplicate', `'${k}' is declared as both input and output`, [sec, k]);
      ios[k] = { dir, width: okWidth(w) ? w : 1 };
    }
  }

  const blocks = Object.create(null), dirs = new Map();   // dirs: block -> Map(port -> 'in'|'out'), only for built-in default ports
  for (const [name, b0] of Object.entries(bdefs)) {
    const bp = ['blocks', name];
    if (badName(name)) err('bad-name', `'${name}' is not a valid block name (no whitespace, '.', ',' or '->')`, bp);
    if (ios[name]) err('duplicate', `block '${name}' has the same name as an input/output`, bp);
    if (!isObj(b0)) { err('bad-structure', `block '${name}' must be a mapping with at least 'type'`, bp); continue; }
    const ut = typeof b0.type === 'string' ? utypes[b0.type] : undefined, base = ut ? ut.base : b0.type;
    if (!Object.hasOwn(REGISTRY, base ?? '')) {
      if (!Object.hasOwn(tdefs, b0.type ?? '')) err('block-type', `block '${name}': unknown type '${b0.type}'`, [...bp, 'type'], { valid: allTypes, suggestion: closest(b0.type, allTypes) });
      continue;   // a broken user type is reported on its definition
    }
    checkFields(b0, base, bp, `block '${name}'`);
    const ent = REGISTRY[base], b = { ...ut?.def, ...b0, type: base, ...(ut && { utype: b0.type }) };
    const n = Number.isInteger(b.n) && b.n >= 1 && b.n <= 16 ? b.n : 2;
    const custom = b.ports !== undefined;
    let raw = custom ? b.ports : ent.ports({ ...b, n });
    const dm = custom ? null : ent.dirs(raw);
    if (dm) dirs.set(name, new Map(Object.entries(dm)));
    if (!isObj(raw)) { err('bad-structure', `block '${name}': ports must be a mapping of side -> [names]`, [...bp, 'ports']); raw = {}; }
    const ports = { W: [], E: [], N: [], S: [] }, seen = new Set();
    for (const [side0, list] of Object.entries(raw)) {
      const sp = [...bp, 'ports', side0];
      const side = 'WENS'.includes(side0) && side0.length === 1 ? side0 : SIDE_ALIAS[side0.toLowerCase()] ?? ('WENS'.includes(side0.toUpperCase()) && side0.length === 1 ? side0.toUpperCase() : null);
      if (!side) { err('port-side', `block '${name}': port side '${side0}' must be W, E, N or S`, sp, { valid: ['W', 'E', 'N', 'S'], suggestion: SIDE_ALIAS[closest(side0, Object.keys(SIDE_ALIAS))] }); continue; }
      if (!Array.isArray(list) || !list.every((p) => typeof p === 'string')) { err('bad-structure', `block '${name}': ports.${side0} must be a list of port names, e.g. [a, b]`, sp); continue; }
      for (const p of list) {
        if (badName(p)) err('bad-name', `block '${name}': '${p}' is not a valid port name (no whitespace, '.', ',' or '->')`, sp);
        if (seen.has(p)) err('duplicate-port', `block '${name}': port '${p}' is declared more than once`, sp);
        seen.add(p);
      }
      ports[side].push(...list);
    }
    blocks[name] = { ...b, name, ports, portDirs: dm, label: typeof b.label === 'string' ? b.label : ent.label?.(name) ?? base };
  }

  const portSet = (bn) => Object.values(blocks[bn].ports).flat();
  const nets = [], lines = [];
  netDefs.forEach((line, i) => {
    const np = ['nets', i], bad = () => err('net-syntax', `net #${i + 1} ${JSON.stringify(line)}: expected 'from -> to[, to2] [: width [label]]'`, np);
    if (isObj(line)) {                                         // unquoted "a -> b : 16" parses as a YAML map
      const e = Object.entries(line);
      if (e.length !== 1 || (e[0][1] !== null && typeof e[0][1] === 'object')) return bad();
      line = `${e[0][0]}: ${e[0][1] ?? ''}`;
    }
    const m = /^\s*(\S*?)\s*->\s*([^:]*?)\s*(?::\s*(.*))?$/s.exec(String(line));
    if (!m) return bad();
    const [, from, toList, tail = ''] = m;
    const tm = /^(?:([-+]?\d*\.?\d+)(?=\s|$))?\s*(.*)$/s.exec(tail.trim());
    let width = null;
    if (tm[1] !== undefined) {
      width = Number(tm[1]);
      if (!okWidth(width)) { err('bad-width', `net #${i + 1}: width '${tm[1]}' must be a positive integer`, np); width = null; }
    }
    const tos = toList.split(',').map((s) => s.trim());
    if (tos.some((s) => !s)) err('bad-ref', `net #${i + 1}: empty target in '${toList}'`, np);
    lines.push({ from, tos: tos.filter(Boolean), width, label: tm[2] || null, index: i + 1, path: np });
  });

  const used = new Set(), driven = new Set();
  const resolve = (ref, role, n, report) => {                 // true if the endpoint is valid
    const e = report ? err : () => {};
    const parts = ref.split('.');
    if (parts.length > 2 || parts.some((p) => !p) || /\s|->/.test(ref)) { e('bad-ref', `net #${n.index}: '${ref}' is not 'name' or 'block.port'`, n.path); return false; }
    const [bn, pn] = parts;
    if (pn === undefined) {
      const io = ios[bn];
      if (!io) { e('unknown-endpoint', `net #${n.index}: '${ref}' is neither a declared input/output nor 'block.port'`, n.path, { valid: Object.keys(ios), suggestion: closest(bn, Object.keys(ios)) }); return false; }
      if ((role === 'from') !== (io.dir === 'in')) { e('io-direction', `net #${n.index}: '${ref}' is an ${io.dir}put and cannot be a ${role === 'from' ? 'source' : 'target'}`, n.path); return false; }
      if (n.width && n.width !== io.width) { e('width-mismatch', `net #${n.index}: '${ref}' is ${io.width} bits wide but the net says ${n.width}`, n.path); return false; }
      n.width ??= io.width;
      used.add(bn);
      return true;
    }
    if (!blocks[bn]) { e('unknown-block', `net #${n.index}: no block '${bn}'`, n.path, { valid: Object.keys(blocks), suggestion: closest(bn, Object.keys(blocks)) }); return false; }
    if (!portSet(bn).includes(pn)) { e('unknown-port', `net #${n.index}: block '${bn}' has no port '${pn}'`, n.path, { valid: portSet(bn), suggestion: closest(pn, portSet(bn)) }); return false; }
    const d = dirs.get(bn)?.get(pn);
    if (d && d !== (role === 'from' ? 'out' : 'in')) { e('direction', `net #${n.index}: '${ref}' is an ${d}put port and cannot be a ${role === 'from' ? 'source' : 'target'}`, n.path); return false; }
    used.add(ref);
    return true;
  };
  for (const l of lines) {
    l.tos.forEach((to, k) => {
      const n = { from: l.from, to, width: l.width, label: l.label, index: l.index, path: l.path };
      resolve(l.from, 'from', n, k === 0);
      const b = resolve(to, 'to', n, true);
      if (b && driven.has(to)) err('multi-driver', `net #${n.index}: '${to}' is driven by more than one net`, n.path);
      if (b) driven.add(to);
      n.width ??= 1;
      nets.push(n);
    });
    if (!l.tos.length) resolve(l.from, 'from', { ...l }, true);
  }
  const widths = new Map();
  for (const n of nets) { const w = widths.get(n.from) ?? widths.set(n.from, { set: new Set(), path: n.path }).get(n.from); w.set.add(n.width); delete n.path; }
  for (const [from, { set, path }] of widths) if (set.size > 1 && used.has(from)) warn('width-conflict', `'${from}' drives nets of different widths (${[...set].join(', ')})`, path);
  for (const [name, io] of Object.entries(ios)) if (!used.has(name)) warn('unused-io', `${io.dir}put '${name}' is not connected to any net`, [io.dir === 'in' ? 'inputs' : 'outputs', name]);
  for (const b of Object.values(blocks)) for (const [side, list] of Object.entries(b.ports)) for (const p of list) {
    if (!used.has(`${b.name}.${p}`)) warn('unconnected-port', `block '${b.name}': port '${p}' is not connected to any net`, ['blocks', b.name, 'ports', side]);
  }
  if (!Object.keys(ios).length && !Object.keys(blocks).length && !Object.keys(bdefs).length) err('empty-spec', 'the spec declares no inputs, outputs or blocks', []);

  return {
    model: { title: root.title ?? null, ios, blocks, nets, theme },
    errors: diags.filter((d) => d.severity === 'error'),
    warnings: diags.filter((d) => d.severity === 'warning'),
  };
}
