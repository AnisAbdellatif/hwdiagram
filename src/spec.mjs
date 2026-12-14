// Parse + validate the YAML spec (text or pre-parsed object). Returns { model, errors, warnings }; diagnostics are objects an LLM can act on.
import YAML from 'yaml';
import { DEFAULT_THEME } from './measure.mjs';

const OPS = { add: '+', sub: '−', mul: '×', cmp: '=' };       // circle operators
const GATES = ['and', 'or', 'xor', 'not'];
export const TYPES = ['box', 'reg', 'mux', 'op', 'const', ...Object.keys(OPS), ...GATES];

/** default ports per block type: { W: [...], E: [...], N: [...], S: [...] } */
function defaultPorts(b) {
  const n = b.n ?? 2;
  const idx = (p, k) => Array.from({ length: k }, (_, i) => `${p}${i}`);
  switch (b.type) {
    case 'reg':   return { W: ['d', ...(b.en ? ['en'] : [])], E: ['q'] };
    case 'mux':   return { W: idx('in', n), S: ['sel'], E: ['y'] };
    case 'op':    return { W: ['a', ...(b.binary ? ['b'] : [])], E: ['y'] };
    case 'box':   return {};
    case 'const': return { E: ['y'] };
    case 'not':   return { W: ['a'], E: ['y'] };
    case 'and': case 'or': case 'xor': return { W: idx('in', n), E: ['y'] };
    default:      return { W: ['a', 'b'], E: ['y'] };               // add, sub, mul, cmp
  }
}

const BLOCK_KEYS = ['type', 'label', 'labels', 'ports', 'n', 'en', 'binary', 'fill', 'stroke', 'dash'];
const TOP_KEYS = ['title', 'inputs', 'outputs', 'blocks', 'nets', 'theme'];
const SIDE_ALIAS = { west: 'W', east: 'E', north: 'N', south: 'S' };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const okWidth = (w) => Number.isSafeInteger(w) && w > 0;
const badName = (s) => !s || /[\s.,]|->/.test(s);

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

export function parse(input) {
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
  const theme = section('theme', isObj, 'a mapping', {});
  const THEME_KEYS = Object.keys(DEFAULT_THEME);
  for (const [k, v] of Object.entries(theme)) {
    const tp = ['theme', k], d = DEFAULT_THEME[k];
    if (d === undefined) warn('unknown-key', `unknown theme key '${k}'`, tp, { valid: THEME_KEYS, suggestion: closest(k, THEME_KEYS) });
    else if (typeof d === 'number') { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) err('bad-theme', `theme.${k} must be a positive number, got ${JSON.stringify(v)}`, tp); }
    else if (k === 'font') { if (typeof v !== 'string' || !v.trim()) err('bad-theme', `theme.font must be a non-empty font-family string`, tp); }
    else if (typeof v !== 'string' || !v.trim() || /["'<>]/.test(v)) err('bad-theme', `theme.${k} must be a colour string like '#dbe9f7' (no quotes or angle brackets), got ${JSON.stringify(v)}`, tp);
  }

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
    const b = { ...b0 };
    for (const k of Object.keys(b)) if (!BLOCK_KEYS.includes(k)) warn('unknown-key', `block '${name}': unknown key '${k}'`, [...bp, k], { valid: BLOCK_KEYS, suggestion: closest(k, BLOCK_KEYS) });
    if (!TYPES.includes(b.type)) { err('block-type', `block '${name}': unknown type '${b.type}'`, [...bp, 'type'], { valid: TYPES, suggestion: closest(b.type, TYPES) }); continue; }
    if (b.n !== undefined && !(Number.isInteger(b.n) && b.n >= 1 && b.n <= 16)) err('bad-option', `block '${name}': n must be an integer 1..16`, [...bp, 'n']);
    for (const k of ['en', 'binary']) if (b[k] !== undefined && typeof b[k] !== 'boolean') err('bad-option', `block '${name}': ${k} must be true or false`, [...bp, k]);
    if (b.label !== undefined && typeof b.label !== 'string') err('bad-option', `block '${name}': label must be a string`, [...bp, 'label']);
    const n = Number.isInteger(b.n) && b.n >= 1 && b.n <= 16 ? b.n : 2;
    const custom = b.ports !== undefined;
    let raw = custom ? b.ports : defaultPorts({ ...b, n });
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
        if (!custom && b.type !== 'box') (dirs.get(name) ?? dirs.set(name, new Map()).get(name)).set(p, side === 'E' ? 'out' : 'in');
      }
      ports[side].push(...list);
    }
    blocks[name] = { ...b, name, ports, label: typeof b.label === 'string' ? b.label : b.type === 'box' ? name : b.type === 'const' ? '0' : OPS[b.type] ?? b.type };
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
