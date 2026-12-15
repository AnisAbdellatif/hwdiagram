// Yosys JSON netlist (write_json, word-level cells after `proc; opt`) -> rtldraw spec object.
import { REGISTRY } from './registry.mjs';

const CMP = { $eq: '==', $ne: '!=', $lt: '<', $le: '<=', $gt: '>', $ge: '>=' };
const AB = { A: 'a', B: 'b', Y: 'y' };
const GATE = { A: 'in0', B: 'in1', Y: 'y' };
const FF = { D: 'd', Q: 'q', CLK: 'clk', EN: 'en', ARST: 'rst', SRST: 'rst' };
const clean = (s) => s.replace(/^[\\$]/, '').replace(/[^\w-]/g, '_') || '_';
const sl = (ref, lo, len, w) => (len === w ? ref : len === 1 ? `${ref}[${lo}]` : `${ref}[${lo + len - 1}:${lo}]`);

/** fromYosys(json, {top}) -> { spec, warnings }; throws if no top module can be picked */
export function fromYosys(json, { top } = {}) {
  const mods = json?.modules ?? {}, names = Object.keys(mods);
  const name = top ?? names.find((n) => +mods[n]?.attributes?.top) ?? (names.length === 1 ? names[0] : null);
  if (!name || !Object.hasOwn(mods, name)) throw new Error(`${top ? `no module '${top}'` : 'cannot pick the top module (pass --top)'}; modules: ${names.join(', ') || '(none)'}`);
  const m = mods[name], warnings = [], used = new Set(), drv = new Map(), sinks = [];
  const uniq = (s) => { const n = clean(s); let k = n; for (let i = 2; used.has(k); i++) k = `${n}_${i}`; used.add(k); return k; };
  const spec = { title: name, inputs: {}, outputs: {}, blocks: {}, nets: [] };

  for (const [p, { direction, bits }] of Object.entries(m.ports ?? {})) {
    const n = uniq(p);
    if (direction === 'output') { spec.outputs[n] = bits.length; sinks.push({ ref: n, bits }); continue; }
    if (direction !== 'input') warnings.push(`port '${p}' is ${direction}; treated as an input`);
    spec.inputs[n] = bits.length;
    bits.forEach((b, i) => drv.set(b, { ref: n, i, w: bits.length }));
  }

  const cells = Object.entries(m.cells ?? {}).map(([cn, c]) => {
    const t = c.type, conn = c.connections ?? {}, pd = c.port_directions ?? {}, label = clean(t);
    const out = (p) => (pd[p] ?? (/^[YQ]$/.test(p) ? 'output' : 'input')) === 'output';
    let block, pm, ports;
    if (['$add', '$sub', '$mul'].includes(t)) [block, pm] = [{ type: label }, AB];
    else if (CMP[t]) [block, pm] = [{ type: 'cmp', label: CMP[t] }, AB];
    else if (['$and', '$or', '$xor', '$xnor'].includes(t)) [block, pm] = [{ type: label }, GATE];
    else if (t === '$not') [block, pm] = [{ type: 'not' }, AB];
    else if (t === '$mux') [block, pm] = [{ type: 'mux' }, { A: 'in0', B: 'in1', S: 'sel', Y: 'y' }];
    else if (t === '$pmux' && conn.S?.length < 16) {
      const w = conn.A.length;
      block = { type: 'mux', n: conn.S.length + 1 };
      ports = [['in0', conn.A, 'in'], ...conn.S.map((_, k) => [`in${k + 1}`, conn.B.slice(k * w, (k + 1) * w), 'in']), ['sel', conn.S, 'in'], ['y', conn.Y, 'out']];
    } else if (/^\$(a|s)?dffc?e?$/.test(t) && conn.CLK) {
      // shortcut: CLK/EN/RST polarity and reset values are dropped; draw from the Verilog if they matter
      [block, pm] = [{ type: 'reg', ...(conn.EN && { en: true }), ...(conn.ARST && { rst: 'async' }), ...(conn.SRST && { rst: 'sync' }) }, FF];
    } else if (Object.keys(conn).every((p) => 'ABY'.includes(p) && p.length === 1) && conn.Y && t.startsWith('$') && !/^\$mem/.test(t)) {
      [block, pm] = [{ type: 'op', label, ...(conn.B && { binary: true }) }, AB];
    }
    if (pm && Object.keys(conn).every((p) => pm[p])) ports = Object.entries(conn).map(([p, bits]) => [pm[p], bits, out(p) ? 'out' : 'in']);
    const generic = (type) => {
      ports = Object.entries(conn).map(([p, bits]) => [clean(p), bits, out(p) ? 'out' : 'in']);
      const side = (d) => ports.filter((p) => p[2] === d).map(([p, bits]) => `${p}:${bits.length}`);
      block = { type, label, ports: { W: side('in'), E: side('out') } };
    };
    if (!ports) generic(/^\$mem/.test(t) ? 'ram' : 'box');
    // a type whose width groups would force unequal Yosys widths together becomes an op box with declared widths
    const w = Object.fromEntries(ports.map(([p, bits]) => [p, bits.length]));
    if ((REGISTRY[block.type].widthGroups?.(block) ?? []).some((g) => new Set(g.filter((p) => p in w).map((p) => w[p])).size > 1)) generic('op');
    return { name: uniq(cn.startsWith('$') ? t : cn), block, ports };
  });

  for (const c of cells) for (const [p, bits, d] of c.ports) if (d === 'out') bits.forEach((b, i) => drv.set(b, { ref: `${c.name}.${p}`, i, w: bits.length }));

  // clock: one top input driving every reg clock -> `clock:`; else per-reg `clk: <input>`, or a wired clk port
  const regs = cells.filter((c) => c.block.type === 'reg');
  const clkOf = (c) => { const d = drv.get(c.ports.find((p) => p[0] === 'clk')[1][0]); return d && spec.inputs[d.ref] === 1 ? d.ref : null; };
  const clks = new Set(regs.map(clkOf));
  if (regs.length && clks.size === 1 && !clks.has(null)) spec.clock = [...clks][0];
  for (const c of regs) {
    const src = clkOf(c);
    if (!spec.clock) c.block.clk = src ?? true;
    if (src) c.ports = c.ports.filter((p) => p[0] !== 'clk');
  }

  for (const c of cells) {
    spec.blocks[c.name] = c.block;
    for (const [p, bits, d] of c.ports) if (d === 'in') sinks.push({ ref: `${c.name}.${p}`, bits });
  }

  const consts = new Map();
  for (const { ref, bits } of sinks) {
    for (let i = 0, j; i < bits.length; i = j) {
      const b = bits[i], d = drv.get(b), isC = typeof b === 'string';
      for (j = i + 1; j < bits.length; j++) {
        const e = drv.get(bits[j]);
        if (isC ? typeof bits[j] !== 'string' : d ? e?.ref !== d.ref || e.i !== d.i + j - i : typeof bits[j] === 'string' || e) break;
      }
      const len = j - i, to = sl(ref, i, len, bits.length);
      if (isC) {
        const v = bits.slice(i, j).reverse().join(''), lit = `${len}'b${v}`;
        if (!consts.has(lit)) { const k = uniq(`k${len}_${v}`); consts.set(lit, k); spec.blocks[k] = { type: 'const', label: lit }; }
        spec.nets.push(`${consts.get(lit)}.y -> ${to} : ${len}`);
      } else if (!d) warnings.push(`${to}: ${len} undriven bit(s)`);
      else spec.nets.push(`${sl(d.ref, d.i, len, d.w)} -> ${to} : ${len}`);
    }
  }
  for (const k of ['inputs', 'outputs', 'blocks', 'nets']) if (!Object.keys(spec[k]).length) delete spec[k];
  return { spec, warnings };
}
