// Parse + validate the YAML spec. Returns { model, errors }; errors are objects an LLM can act on.
import YAML from 'yaml';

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
    case 'const': return { E: ['y'] };
    case 'not':   return { W: ['a'], E: ['y'] };
    case 'and': case 'or': case 'xor': return { W: idx('in', n), E: ['y'] };
    default:      return { W: ['a', 'b'], E: ['y'] };               // add, sub, mul, cmp
  }
}

export function parse(text) {
  const errors = [];
  const err = (code, message, extra = {}) => errors.push({ code, message, ...extra });
  let doc;
  try { doc = YAML.parse(text) ?? {}; } catch (e) { return { model: null, errors: [{ code: 'yaml', message: e.message }] }; }

  const ios = {};   // name -> { dir: 'in'|'out', width }
  for (const [k, w] of Object.entries(doc.inputs ?? {})) ios[k] = { dir: 'in', width: Number(w) || 1 };
  for (const [k, w] of Object.entries(doc.outputs ?? {})) {
    if (ios[k]) err('duplicate', `'${k}' is declared as both input and output`);
    ios[k] = { dir: 'out', width: Number(w) || 1 };
  }

  const blocks = {};
  for (const [name, b0] of Object.entries(doc.blocks ?? {})) {
    const b = { ...b0 };
    if (ios[name]) err('duplicate', `block '${name}' has the same name as an input/output`);
    if (!TYPES.includes(b.type)) { err('block-type', `block '${name}': unknown type '${b.type}'`, { valid: TYPES }); continue; }
    const ports = { W: [], E: [], N: [], S: [] };
    for (const [side, list] of Object.entries(b.ports ?? defaultPorts(b))) {
      if (!(side.length === 1 && 'WENS'.includes(side))) { err('port-side', `block '${name}': port side '${side}' must be W, E, N or S`); continue; }
      ports[side] = [...list];
    }
    blocks[name] = { name, ...b, ports, label: b.label ?? (b.type === 'box' ? name : OPS[b.type] ?? b.type) };
  }

  const portSet = (bn) => Object.values(blocks[bn].ports).flat();
  const nets = [];
  for (let [i, line] of (doc.nets ?? []).entries()) {
    if (line && typeof line === "object") { const [k, v] = Object.entries(line)[0]; line = `${k}: ${v ?? ""}`; } // unquoted "a -> b : 16" parses as a YAML map
    const m = /^\s*(\S+?)\s*->\s*([^:]+?)\s*(?::\s*(.*))?$/.exec(String(line));
    if (!m) { err('net-syntax', `net #${i + 1} '${line}': expected 'from -> to[, to2] [: width [label]]'`); continue; }
    const [, from, toList, tail = ''] = m;
    const tm = /^(\d+)?\s*(.*)$/.exec(tail.trim());
    const width = tm[1] ? Number(tm[1]) : null, label = tm[2] || null;
    for (const to of toList.split(',').map((s) => s.trim()).filter(Boolean)) nets.push({ from, to, width, label, index: i + 1 });
  }
  for (const n of nets) {
    for (const [role, ref] of [['from', n.from], ['to', n.to]]) {
      const [bn, pn] = ref.split('.');
      if (pn === undefined) {
        const io = ios[bn];
        if (!io) err('unknown-endpoint', `net #${n.index}: '${ref}' is neither a declared input/output nor 'block.port'`, { valid: Object.keys(ios) });
        else if ((role === 'from') !== (io.dir === 'in')) err('io-direction', `net #${n.index}: '${ref}' is an ${io.dir}put and cannot be a ${role === 'from' ? 'source' : 'target'}`);
        else if (n.width && n.width !== io.width) err('width-mismatch', `net #${n.index}: '${ref}' is ${io.width} bits wide but the net says ${n.width}`);
        else n.width ??= io.width;
      } else if (!blocks[bn]) err('unknown-block', `net #${n.index}: no block '${bn}'`, { valid: Object.keys(blocks) });
      else if (!portSet(bn).includes(pn)) err('unknown-port', `net #${n.index}: block '${bn}' has no port '${pn}'`, { valid: portSet(bn) });
    }
    n.width ??= 1;
  }
  return { model: { title: doc.title ?? null, ios, blocks, nets, theme: doc.theme ?? {} }, errors };
}
