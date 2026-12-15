// Yosys JSON netlist (write_json, word-level cells after `proc; opt`) -> rtldraw spec object.
import { REGISTRY } from './registry.mjs';
import { badName, isObj } from './grammar.mjs';

const CMP = { $eq: '==', $ne: '!=', $lt: '<', $le: '<=', $gt: '>', $ge: '>=' };
const AB = { A: 'a', B: 'b', Y: 'y' };
const GATE = { A: 'in0', B: 'in1', Y: 'y' };
const FF = { D: 'd', Q: 'q', CLK: 'clk', EN: 'en', ARST: 'rst', SRST: 'rst' };
const has = (o, k) => o != null && Object.hasOwn(o, k);
const cleanLabel = (s) => String(s).replace(/^[\\$]/, '').replace(/[\x00-\x1f]/g, '') || '_';
const clean = (s) => {
  const n = String(s).replace(/^[\\$]/, '').replace(/[^\w-]/g, '_') || '_';
  return badName(n) ? `${n}_` : n;
};
const makeUniq = (seed = []) => {
  const used = new Set(seed), next = new Map();
  return (s) => {
    const base = clean(s);
    if (!used.has(base)) { used.add(base); return base; }
    let i = next.get(base) ?? 2;
    while (used.has(`${base}_${i}`)) i++;
    next.set(base, i + 1);
    const k = `${base}_${i}`;
    used.add(k);
    return k;
  };
};
const sl = (ref, lo, len, w) => (len === w ? ref : len === 1 ? `${ref}[${lo}]` : `${ref}[${lo + len - 1}:${lo}]`);
const ioWidth = (v) => (isObj(v) ? v.width : v);

/** fromYosys(json, {top}) -> { spec, warnings }; throws if no top module can be picked */
export function fromYosys(json, { top } = {}) {
  const mods = isObj(json?.modules) ? json.modules : {}, names = Object.keys(mods);
  const name = top ?? names.find((n) => +mods[n]?.attributes?.top) ?? (names.length === 1 ? names[0] : null);
  if (!name || !has(mods, name)) throw new Error(`${top ? `no module '${top}'` : 'cannot pick the top module (pass --top)'}; modules: ${names.join(', ') || '(none)'}`);
  const m = mods[name], warnings = [], uniq = makeUniq(), drv = new Map(), sinks = [];
  const spec = { title: cleanLabel(name), inputs: {}, outputs: {}, blocks: {}, nets: [] };

  for (const [p, portDef] of Object.entries(isObj(m.ports) ? m.ports : {})) {
    const { direction, bits } = portDef ?? {};
    if (!Array.isArray(bits) || !bits.length) { warnings.push(`port '${p}' has no bits; omitted`); continue; }
    const n = uniq(p);
    if (direction === 'output') { spec.outputs[n] = bits.length; sinks.push({ ref: n, bits }); continue; }
    if (direction !== 'input') warnings.push(`port '${p}' is ${direction}; treated as an input`);
    spec.inputs[n] = bits.length;
    bits.forEach((b, i) => drv.set(b, { ref: n, i, w: bits.length }));
  }

  const cells = Object.entries(isObj(m.cells) ? m.cells : {}).map(([cn, c]) => {
    const t = String(c?.type ?? ''), conn = isObj(c?.connections) ? c.connections : {}, pd = isObj(c?.port_directions) ? c.port_directions : {};
    const label = cleanLabel(t);
    const out = (p) => (has(pd, p) ? pd[p] : (/^[YQ]$/.test(p) ? 'output' : 'input')) === 'output';
    let block, pm, ports;
    if (['$add', '$sub', '$mul'].includes(t)) [block, pm] = [{ type: clean(t) }, AB];
    else if (has(CMP, t)) [block, pm] = [{ type: 'cmp', label: CMP[t] }, AB];
    else if (['$and', '$or', '$xor', '$xnor'].includes(t)) [block, pm] = [{ type: clean(t) }, GATE];
    else if (t === '$not') [block, pm] = [{ type: 'not' }, AB];
    else if (t === '$mux') [block, pm] = [{ type: 'mux' }, { A: 'in0', B: 'in1', S: 'sel', Y: 'y' }];
    else if (t === '$pmux' && conn.S?.length >= 1 && conn.S.length < 16 && conn.A?.length > 0 && conn.Y?.length > 0 && conn.B?.length === conn.S.length * conn.A.length && Object.keys(conn).every((p) => p === 'A' || p === 'B' || p === 'S' || p === 'Y')) {
      const w = conn.A.length;
      block = { type: 'mux', n: conn.S.length + 1 };
      ports = [['in0', conn.A, 'in'], ...conn.S.map((_, k) => [`in${k + 1}`, conn.B.slice(k * w, (k + 1) * w), 'in']), ['sel', conn.S, 'in'], ['y', conn.Y, 'out']];
    } else if (/^\$(a|s)?dffc?e?$/.test(t) && conn.CLK?.length) {
      // shortcut: CLK/EN/RST polarity and reset values are dropped; draw from the Verilog if they matter
      [block, pm] = [{ type: 'reg', ...(conn.EN?.length && { en: true }), ...(conn.ARST?.length && { rst: 'async' }), ...(conn.SRST?.length && { rst: 'sync' }) }, FF];
    } else if (Object.keys(conn).every((p) => 'ABY'.includes(p) && p.length === 1) && conn.A?.length && conn.Y?.length && (!conn.B || conn.B.length) && t.startsWith('$') && !/^\$mem/.test(t)) {
      [block, pm] = [{ type: 'op', label, ...(conn.B?.length && { binary: true }) }, AB];
    }
    if (pm && Object.keys(conn).every((p) => has(pm, p) && Array.isArray(conn[p]) && conn[p].length > 0)) {
      ports = Object.entries(conn).map(([p, bits]) => [pm[p], bits, out(p) ? 'out' : 'in']);
    }
    const formalPorts = has(mods, t) && isObj(mods[t]?.ports) ? mods[t].ports : null;
    const generic = (type) => {
      const uniqPort = makeUniq(), declW = [], declE = [], nc = [];
      ports = [];
      for (const [p, bits] of Object.entries(conn)) {
        const dir = out(p) ? 'out' : 'in';
        const len = Array.isArray(bits) ? bits.length : 0;
        if (!len) {
          const fw = formalPorts && has(formalPorts, p) && Array.isArray(formalPorts[p]?.bits) ? formalPorts[p].bits.length : 0;
          if (fw > 0) {
            const cp = uniqPort(p);
            (dir === 'out' ? declE : declW).push(`${cp}:${fw}`);
            nc.push(cp);
          }
          continue;
        }
        const cp = uniqPort(p);
        ports.push([cp, bits, dir]);
        (dir === 'out' ? declE : declW).push(`${cp}:${len}`);
      }
      block = { type, label, ports: { W: declW, E: declE }, ...(nc.length && { nc }) };
    };
    if (!ports) generic(/^\$mem/.test(t) ? 'ram' : 'box');
    // a type whose width groups would force unequal Yosys widths together becomes an op box with declared widths
    const w = new Map(ports.map(([p, bits]) => [p, bits.length]));
    const regEnt = has(REGISTRY, block.type) ? REGISTRY[block.type] : null;
    if ((regEnt?.widthGroups?.(block) ?? []).some((g) => new Set(g.filter((p) => w.has(p)).map((p) => w.get(p))).size > 1)) generic('op');
    return { name: uniq(cn.startsWith('$') ? t : cn), block, ports };
  });

  for (const c of cells) for (const [p, bits, d] of c.ports) if (d === 'out') bits.forEach((b, i) => drv.set(b, { ref: `${c.name}.${p}`, i, w: bits.length }));

  // clock: one top input driving every reg clock -> `clock:`; else per-reg `clk: <input>`, or a wired clk port
  const regs = cells.filter((c) => c.block.type === 'reg');
  const clkOf = (c) => {
    const p = c.ports.find((x) => x[0] === 'clk');
    const d = p && drv.get(p[1][0]);
    return d && has(spec.inputs, d.ref) && ioWidth(spec.inputs[d.ref]) === 1 && d.ref !== 'implicit' ? d.ref : null;
  };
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
