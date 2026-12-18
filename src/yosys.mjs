// Yosys JSON netlist (write_json, word-level cells after `proc; opt`) -> hwdiagram spec object.
import { REGISTRY } from './registry.mjs';
import { badName, isObj } from './grammar.mjs';
import { MAX_DEPTH } from './modules.mjs';

const CMP = { $eq: '==', $ne: '!=', $eqx: '===', $nex: '!==', $lt: '<', $le: '<=', $gt: '>', $ge: '>=' };
const AB = { A: 'a', B: 'b', Y: 'y' };
const GATE = { A: 'in0', B: 'in1', Y: 'y' };
const FF = { D: 'd', Q: 'q', CLK: 'clk', EN: 'en', ARST: 'rst', SRST: 'rst' };
const MAX_MOD_DEPTH = MAX_DEPTH;

const has = (o, k) => o != null && Object.hasOwn(o, k);
const cleanLabel = (s) => String(s).replace(/^[\\$]/, '').replace(/[\x00-\x1f]/g, '') || '_';
const cleanNetLabel = (s) => String(s).replace(/^[\\$]/, '').replace(/[\x00-\x1f{}]/g, '').trim();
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
const fmtRange = (lo, len, w, offset = 0, upto = false) => {
  if (upto) {
    const left = offset + w - lo - len, right = offset + w - 1 - lo;
    return len === 1 ? `[${left}]` : `[${left}:${right}]`;
  }
  const hi = offset + lo + len - 1, low = offset + lo;
  return len === 1 ? `[${low}]` : `[${hi}:${low}]`;
};
const ioDecl = (name, bits, offset, upto) => (offset || upto ? { width: bits.length, label: `${name}${fmtRange(0, bits.length, bits.length, offset, upto)}` } : bits.length);
const ioWidth = (v) => (isObj(v) ? v.width : v);
const isLow = (v) => v === 0 || (typeof v === 'string' && /^0+$/.test(v));
const paramBit = (v, i) => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? Number((BigInt(v) >> BigInt(i)) & 1n) : null;
  const s = String(v);
  if (!/^[01xzXZ]+$/.test(s)) return null;
  const idx = s.length - 1 - i;
  if (idx < 0) return 0;
  return s[idx] === '0' ? 0 : s[idx] === '1' ? 1 : null;
};
const fmtInit = (v) => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'number') return v;
  const s = String(v);
  if (/^0+$/.test(s)) return 0;
  if (/^[01]+$/.test(s)) {
    if (s.length <= 4) return `${s.length}'b${s}`;
    return `${s.length}'h${BigInt(`0b${s}`).toString(16).toUpperCase().padStart(Math.ceil(s.length / 4), '0')}`;
  }
  return `${s.length}'b${s}`;
};

// A submodule is worth mapping to `modules:` when it is not a blackbox and has cells or internal connections.
function hasLogic(m) {
  if (!isObj(m) || +m.attributes?.blackbox) return false;
  if (isObj(m.cells) && Object.keys(m.cells).length > 0) return true;
  if (!isObj(m.ports)) return false;
  const inBits = new Set();
  for (const p of Object.values(m.ports)) {
    if (p?.direction === 'input' && Array.isArray(p.bits)) p.bits.forEach((b) => inBits.add(b));
  }
  for (const p of Object.values(m.ports)) {
    if (p?.direction === 'output' && Array.isArray(p.bits) && p.bits.some((b) => typeof b === 'string' || inBits.has(b))) return true;
  }
  return false;
}

function buildNetNameMaps(m) {
  const portNames = isObj(m.ports) ? m.ports : {};
  const internal = new Map(), all = new Map();
  for (const [raw, nn] of Object.entries(isObj(m.netnames) ? m.netnames : {})) {
    if (!isObj(nn) || nn.hide_name || raw.startsWith('$') || !Array.isArray(nn.bits) || !nn.bits.length) continue;
    const key = nn.bits.join(',');
    const isPort = has(portNames, raw);
    if (!isPort && !internal.has(key)) internal.set(key, raw);
    if (!all.has(key) || (!isPort && has(portNames, all.get(key)))) all.set(key, raw);
  }
  return { internal, all };
}

function convertModule(name, mods, ctx) {
  const m = mods[name], warnings = [], uniq = makeUniq(), drv = new Map(), sinks = [];
  const spec = { ...(ctx.isTop && { title: cleanLabel(name) }), inputs: {}, outputs: {}, blocks: {}, nets: [] };
  const portMap = new Map(); // raw port name -> { name, dir, width }
  const inouts = [];
  const netNames = buildNetNameMaps(m);

  for (const [p, portDef] of Object.entries(isObj(m.ports) ? m.ports : {})) {
    const { direction, bits } = portDef ?? {};
    const offset = Number.isInteger(portDef?.offset) ? portDef.offset : 0;
    const upto = !!portDef?.upto;
    if (!Array.isArray(bits) || !bits.length) { warnings.push(`port '${p}' has no bits; omitted`); continue; }
    const n = uniq(p);
    if (direction === 'output') {
      spec.outputs[n] = ioDecl(n, bits, offset, upto);
      sinks.push({ ref: n, bits, offset, upto });
      portMap.set(p, { width: bits.length, slices: [{ name: n, lo: 0, len: bits.length, dir: 'out' }] });
    } else if (direction === 'inout') {
      inouts.push({ rawP: p, name: n, bits, offset, upto });
    } else {
      if (direction !== 'input') warnings.push(`port '${p}' is ${direction}; treated as an input`);
      spec.inputs[n] = ioDecl(n, bits, offset, upto);
      bits.forEach((b, i) => drv.set(b, { ref: n, i, w: bits.length, offset, upto }));
      portMap.set(p, { width: bits.length, slices: [{ name: n, lo: 0, len: bits.length, dir: 'in' }] });
    }
  }

  const usedModules = new Map();
  let maxChildHeight = 0;
  const getSubmodule = (t) => {
    const budget = MAX_MOD_DEPTH - ctx.depth;
    if (!has(mods, t) || ctx.visiting.has(t) || budget <= 0 || !hasLogic(mods[t])) return null;
    if (ctx.subModules.has(t)) {
      const cached = ctx.subModules.get(t);
      return cached.height <= budget ? cached : null;
    }
    const rawModName = typeof mods[t]?.attributes?.hdlname === 'string' && mods[t].attributes.hdlname.trim()
      ? mods[t].attributes.hdlname
      : t;
    const modKey = ctx.modNames(rawModName);
    ctx.visiting.add(t);
    const sub = convertModule(t, mods, { ...ctx, isTop: false, depth: ctx.depth + 1 });
    ctx.visiting.delete(t);
    const entry = { modKey, ...sub };
    ctx.subModules.set(t, entry);
    return entry;
  };

  const cells = Object.entries(isObj(m.cells) ? m.cells : {}).map(([cn, c]) => {
    const t = String(c?.type ?? ''), conn = isObj(c?.connections) ? c.connections : {}, pd = isObj(c?.port_directions) ? c.port_directions : {};
    const params = isObj(c?.parameters) ? c.parameters : {};
    const hdl = has(mods, t) && typeof mods[t]?.attributes?.hdlname === 'string' && mods[t].attributes.hdlname.trim() ? mods[t].attributes.hdlname : null;
    const label = cleanLabel(hdl ?? t);
    const out = (p) => (has(pd, p) ? pd[p] : (/^[YQ]$/.test(p) ? 'output' : 'input')) === 'output';
    let block, pm, ports, subEntry = null;
    const extraWarns = [];

    if (['$add', '$sub', '$mul'].includes(t)) [block, pm] = [{ type: clean(t) }, AB];
    else if (has(CMP, t)) [block, pm] = [{ type: 'cmp', label: CMP[t] }, AB];
    else if (['$and', '$or', '$xor', '$nand', '$nor', '$xnor'].includes(t)) [block, pm] = [{ type: clean(t) }, GATE];
    else if (t === '$not') [block, pm] = [{ type: 'not' }, AB];
    else if (t === '$tribuf' && conn.A?.length > 0 && conn.EN?.length === 1 && conn.Y?.length === conn.A.length && Object.keys(conn).every((p) => p === 'A' || p === 'EN' || p === 'Y')) {
      block = { type: 'buf', en: true };
      ports = [['a', conn.A, 'in'], ['en', conn.EN, 'in'], ['y', conn.Y, 'out']];
    } else if (t === '$mux' && conn.A?.length > 0 && conn.B?.length === conn.A.length && conn.S?.length === 1 && conn.Y?.length === conn.A.length && Object.keys(conn).every((p) => p === 'A' || p === 'B' || p === 'S' || p === 'Y')) {
      const aZ = conn.A.every((b) => b === 'z'), bZ = conn.B.every((b) => b === 'z');
      if (aZ && !bZ) {
        block = { type: 'buf', en: true };
        ports = [['a', conn.B, 'in'], ['en', conn.S, 'in'], ['y', conn.Y, 'out']];
      } else if (bZ && !aZ) {
        block = { type: 'buf', en: true, invert: ['en'] };
        ports = [['a', conn.A, 'in'], ['en', conn.S, 'in'], ['y', conn.Y, 'out']];
      } else {
        [block, pm] = [{ type: 'mux' }, { A: 'in0', B: 'in1', S: 'sel', Y: 'y' }];
      }
    } else if (t === '$mux') [block, pm] = [{ type: 'mux' }, { A: 'in0', B: 'in1', S: 'sel', Y: 'y' }];
    else if (t === '$pmux' && conn.S?.length >= 1 && conn.S.length < 16 && conn.A?.length > 0 && conn.Y?.length > 0 && conn.B?.length === conn.S.length * conn.A.length && Object.keys(conn).every((p) => p === 'A' || p === 'B' || p === 'S' || p === 'Y')) {
      const w = conn.A.length;
      block = { type: 'mux', n: conn.S.length + 1 };
      ports = [['in0', conn.A, 'in'], ...conn.S.map((_, k) => [`in${k + 1}`, conn.B.slice(k * w, (k + 1) * w), 'in']), ['sel', conn.S, 'in'], ['y', conn.Y, 'out']];
    } else if (/^\$(a|s)?dffc?e?$/.test(t) && conn.CLK?.length) {
      const inv = [];
      if (isLow(params.CLK_POLARITY)) inv.push('clk');
      if (conn.EN?.length && isLow(params.EN_POLARITY)) inv.push('en');
      if (conn.ARST?.length && isLow(params.ARST_POLARITY)) inv.push('rst');
      if (conn.SRST?.length && isLow(params.SRST_POLARITY)) inv.push('rst');
      const init = conn.ARST?.length ? fmtInit(params.ARST_VALUE) : conn.SRST?.length ? fmtInit(params.SRST_VALUE) : undefined;
      block = {
        type: 'reg',
        ...(conn.EN?.length && { en: true }),
        ...(conn.ARST?.length && { rst: 'async' }),
        ...(conn.SRST?.length && { rst: 'sync' }),
        ...(init !== undefined && { init }),
        ...(inv.length && { invert: inv }),
      };
      pm = FF;
      if (t === '$sdffce') extraWarns.push('$sdffce enable also gates synchronous reset');
    } else if (has(mods, t)) {
      const sub = getSubmodule(t);
      if (sub && Object.entries(conn).every(([p, bits]) => sub.portMap.has(p) && (!Array.isArray(bits) || !bits.length || bits.length === sub.portMap.get(p).width))) {
        subEntry = sub;
        const connected = new Set();
        ports = [];
        for (const [p, bits] of Object.entries(conn)) {
          const info = sub.portMap.get(p);
          if (Array.isArray(bits) && bits.length > 0) {
            for (const s of info.slices) {
              ports.push([s.name, bits.slice(s.lo, s.lo + s.len), s.dir]);
              connected.add(s.name);
            }
          }
        }
        const nc = [...sub.portMap.values()].flatMap((info) => info.slices.map((s) => s.name)).filter((pn) => !connected.has(pn));
        block = { type: sub.modKey, ...(nc.length && { nc }) };
        if (sub.height > maxChildHeight) maxChildHeight = sub.height;
        for (const [k, v] of sub.usedModules) usedModules.set(k, v);
        usedModules.set(sub.modKey, sub.spec);
        if (!ctx.warnedMods.has(sub.modKey)) {
          ctx.warnedMods.add(sub.modKey);
          for (const w of sub.warnings) warnings.push(`module '${t}': ${w}`);
        }
      }
    } else if (Object.keys(conn).every((p) => 'ABY'.includes(p) && p.length === 1) && conn.A?.length && conn.Y?.length && (!conn.B || conn.B.length) && t.startsWith('$') && !/^\$mem/.test(t)) {
      [block, pm] = [{ type: 'op', label, ...(conn.B?.length && { binary: true }) }, AB];
    }

    if (pm && Object.keys(conn).every((p) => has(pm, p) && Array.isArray(conn[p]) && conn[p].length > 0)) {
      ports = Object.entries(conn).map(([p, bits]) => [pm[p], bits, out(p) ? 'out' : 'in']);
    }
    const formalPorts = has(mods, t) && isObj(mods[t]?.ports) ? mods[t].ports : null;
    const generic = (type) => {
      const uniqPort = makeUniq(), declW = [], declE = [], nc = [], clocks = [], inv = [];
      const isMem = /^\$mem/.test(t);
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
        if (isMem && dir === 'in' && /^(?:RD_|WR_)?CLK$/.test(p)) {
          const enParam = has(params, `${p}_ENABLE`) ? params[`${p}_ENABLE`] : undefined;
          const polParam = has(params, `${p}_POLARITY`) ? params[`${p}_POLARITY`] : undefined;
          const states = bits.map((b, i) => {
            const enabled = typeof b === 'number' && (enParam === undefined || paramBit(enParam, i) === 1);
            const pol = enabled && polParam !== undefined ? paramBit(polParam, i) : null;
            return { enabled, inv: pol === 0, unknownPol: enabled && polParam !== undefined && pol === null };
          });
          const allSame = states.every((s) => s.enabled === states[0].enabled && s.inv === states[0].inv);
          if (bits.length === 1 || allSame) {
            const cp = uniqPort(p);
            ports.push([cp, bits, dir]);
            declW.push(`${cp}:${len}`);
            if (states[0].enabled) {
              clocks.push(cp);
              if (states[0].inv) inv.push(cp);
            }
          } else {
            for (let i = 0; i < bits.length; i++) {
              const cp = uniqPort(`${p}_${i}`);
              ports.push([cp, [bits[i]], dir]);
              declW.push(`${cp}:1`);
              if (states[i].enabled) {
                clocks.push(cp);
                if (states[i].inv) inv.push(cp);
              }
            }
          }
          const unkIdx = states.map((s, i) => (s.unknownPol ? i : -1)).filter((i) => i >= 0);
          if (unkIdx.length) extraWarns.push(`${p} has unknown clock polarity at bit(s) ${unkIdx.join(', ')}`);
          continue;
        }
        const cp = uniqPort(p);
        ports.push([cp, bits, dir]);
        (dir === 'out' ? declE : declW).push(`${cp}:${len}`);
      }
      block = {
        type, label, ports: { W: declW, E: declE },
        ...(clocks.length && { clocks }),
        ...(inv.length && { invert: inv }),
        ...(nc.length && { nc }),
      };
    };
    if (!ports) generic(/^\$mem/.test(t) ? 'ram' : 'box');
    // a type whose width groups would force unequal Yosys widths together becomes an op box with declared widths
    const w = new Map(ports.map(([p, bits]) => [p, bits.length]));
    const regEnt = has(REGISTRY, block.type) ? REGISTRY[block.type] : null;
    if ((regEnt?.widthGroups?.(block) ?? []).some((g) => new Set(g.filter((p) => w.has(p)).map((p) => w.get(p))).size > 1)) generic('op');

    // Pick a readable block name: explicit instance names win, else prefer visible netnames for anonymous cells.
    let cellName;
    if (!cn.startsWith('$') && !c?.hide_name) {
      cellName = uniq(cn);
    } else if (block.type === 'reg') {
      const qBits = ports.find((p) => p[0] === 'q')?.[1];
      const key = qBits?.join(',');
      const intName = key && netNames.internal.get(key);
      const anyName = intName ?? (key && netNames.all.get(key));
      if (anyName) {
        block.label ??= cleanLabel(anyName);
        cellName = uniq(intName ?? `${anyName}_reg`);
      } else {
        cellName = uniq(t);
      }
    } else {
      const outs = ports.filter((p) => p[2] === 'out' && p[1].length > 0);
      const intName = outs.length === 1 ? netNames.internal.get(outs[0][1].join(',')) : undefined;
      const fallback = subEntry ? subEntry.modKey : block.type === 'buf' ? 'buf' : t;
      cellName = uniq(intName ?? fallback);
    }
    for (const w of extraWarns) warnings.push(`cell '${cellName}': ${w}`);
    return { name: cellName, block, ports, portWidths: new Map(ports.map(([p, bits]) => [p, bits.length])) };
  });

  for (const c of cells) for (const [p, bits, d] of c.ports) if (d === 'out') bits.forEach((b, i) => drv.set(b, { ref: `${c.name}.${p}`, i, w: bits.length }));

  // Resolve inout ports after cell outputs: per-bit/range direction so mixed buses preserve both slices.
  for (const { rawP, name: n, bits, offset, upto } of inouts) {
    const driven = bits.map((b) => (typeof b === 'number' ? drv.has(b) : true));
    if (driven.every(Boolean)) {
      spec.outputs[n] = ioDecl(n, bits, offset, upto);
      sinks.push({ ref: n, bits, offset, upto, bidir: true });
      portMap.set(rawP, { width: bits.length, slices: [{ name: n, lo: 0, len: bits.length, dir: 'out' }] });
      warnings.push(`port '${rawP}' is inout; drawn as a bidirectional output`);
    } else if (driven.every((f) => !f)) {
      spec.inputs[n] = ioDecl(n, bits, offset, upto);
      bits.forEach((b, i) => drv.set(b, { ref: n, i, w: bits.length, offset, upto, bidir: true }));
      portMap.set(rawP, { width: bits.length, slices: [{ name: n, lo: 0, len: bits.length, dir: 'in' }] });
      warnings.push(`port '${rawP}' is inout; drawn as a bidirectional input`);
    } else {
      const slices = [];
      for (let i = 0, j; i < bits.length; i = j) {
        const isOut = driven[i];
        for (j = i + 1; j < bits.length && driven[j] === isOut; j++);
        const len = j - i, sliceBits = bits.slice(i, j);
        const range = fmtRange(i, len, bits.length, offset, upto);
        const sn = uniq(`${n}_${range.slice(1, -1).replace(':', '_')}`);
        const decl = { width: len, label: `${n}${range}` };
        const runOffset = upto ? offset + bits.length - i - len : offset + i;
        if (isOut) {
          spec.outputs[sn] = decl;
          sinks.push({ ref: sn, labelName: n, bits: sliceBits, offset: runOffset, upto, bidir: true });
          slices.push({ name: sn, lo: i, len, dir: 'out' });
        } else {
          spec.inputs[sn] = decl;
          sliceBits.forEach((b, k) => drv.set(b, { ref: sn, labelName: n, i: k, w: len, offset: runOffset, upto, bidir: true }));
          slices.push({ name: sn, lo: i, len, dir: 'in' });
        }
      }
      portMap.set(rawP, { width: bits.length, slices });
      warnings.push(`port '${rawP}' is inout with mixed bit directions; split into bidirectional input and output slices`);
    }
  }

  // clock: one top input driving every reg clock -> `clock:` (top only); else per-reg `clk: <input>`, or wired clk port
  const regs = cells.filter((c) => c.block.type === 'reg');
  const clkOf = (c) => {
    const p = c.ports.find((x) => x[0] === 'clk');
    const d = p && drv.get(p[1][0]);
    return ctx.isTop && d && has(spec.inputs, d.ref) && ioWidth(spec.inputs[d.ref]) === 1 && d.ref !== 'implicit' ? d.ref : null;
  };
  const clks = new Set(regs.map(clkOf));
  if (ctx.isTop && regs.length && clks.size === 1 && !clks.has(null)) spec.clock = [...clks][0];
  for (const c of regs) {
    const src = clkOf(c);
    if (!spec.clock) c.block.clk = src ?? true;
    if (src) c.ports = c.ports.filter((p) => p[0] !== 'clk');
  }

  for (const c of cells) {
    spec.blocks[c.name] = c.block;
    for (const [p, bits, d] of c.ports) if (d === 'in') sinks.push({ ref: `${c.name}.${p}`, bits });
  }

  const consts = new Map(), fullConn = new Set(), slicedConn = new Set();
  for (const sink of sinks) {
    const { ref, bits } = sink;
    for (let i = 0, j; i < bits.length; i = j) {
      const b = bits[i], d = drv.get(b), isC = typeof b === 'string';
      for (j = i + 1; j < bits.length; j++) {
        const e = drv.get(bits[j]);
        if (isC ? typeof bits[j] !== 'string' : d ? e?.ref !== d.ref || e.i !== d.i + j - i : typeof bits[j] === 'string' || e) break;
      }
      const len = j - i, to = sl(ref, i, len, bits.length);
      const style = sink.bidir || d?.bidir ? ' {bidir}' : '';
      if (isC) {
        const v = bits.slice(i, j).reverse().join(''), lit = `${len}'b${v}`;
        if (!consts.has(lit)) { const k = uniq(`k${len}_${v}`); consts.set(lit, k); spec.blocks[k] = { type: 'const', label: lit }; }
        const dstRange = len < bits.length && (sink.offset || sink.upto) ? `${sink.labelName ?? ref}${fmtRange(i, len, bits.length, sink.offset, sink.upto)}` : '';
        const lbl = dstRange ? ` ${dstRange}` : '';
        spec.nets.push(`${consts.get(lit)}.y -> ${to} : ${len}${lbl}${style}`);
        (len === bits.length ? fullConn : slicedConn).add(ref);
      } else if (!d) warnings.push(`${to}: ${len} undriven bit(s)`);
      else {
        (len === d.w ? fullConn : slicedConn).add(d.ref);
        (len === bits.length ? fullConn : slicedConn).add(ref);
        const srcRange = len < d.w && (d.offset || d.upto) ? `${d.labelName ?? d.ref}${fmtRange(d.i, len, d.w, d.offset, d.upto)}` : null;
        const dstRange = len < bits.length && (sink.offset || sink.upto) ? `${sink.labelName ?? ref}${fmtRange(i, len, bits.length, sink.offset, sink.upto)}` : null;
        const rangeLbl = srcRange && dstRange ? `${srcRange}, ${dstRange}` : srcRange ?? dstRange;
        const rawSig = !rangeLbl ? netNames.internal.get(bits.slice(i, j).join(',')) : null;
        const sig = rawSig ? cleanNetLabel(rawSig) : '';
        const lblText = rangeLbl || (sig && sig !== d.ref && sig !== ref ? sig : '');
        const lbl = lblText ? ` ${lblText}` : '';
        spec.nets.push(`${sl(d.ref, d.i, len, d.w)} -> ${to} : ${len}${lbl}${style}`);
      }
    }
  }

  // Declare explicit port widths on built-in blocks whose sliced-only ports would otherwise lose their full width.
  for (const c of cells) {
    if (c.block.ports || !has(REGISTRY, c.block.type)) continue;
    const ent = REGISTRY[c.block.type];
    const clk = 'clk' in ent.options && (ctx.isTop && spec.clock ? c.block.clk !== false : !!c.block.clk);
    const args = { ...c.block, clk };
    const fixed = ent.widths?.(args) ?? {};
    const groups = ent.widthGroups?.(c.block) ?? [];
    const resolved = (p) => has(fixed, p) || fullConn.has(`${c.name}.${p}`)
      || groups.some((g) => g.includes(p) && g.some((q) => has(fixed, q) || fullConn.has(`${c.name}.${q}`)));
    const needsWidths = [...c.portWidths.keys()].some((p) => slicedConn.has(`${c.name}.${p}`) && !resolved(p));
    if (!needsWidths) continue;
    const rawPorts = ent.ports(args), declared = {};
    for (const [side, list] of Object.entries(rawPorts)) {
      if (!list.length) continue;
      declared[side] = list.map((p) => (c.portWidths.get(p) > 0 ? `${p}:${c.portWidths.get(p)}` : p));
    }
    c.block.ports = declared;
  }
  for (const k of ['inputs', 'outputs', 'blocks', 'nets']) if (!Object.keys(spec[k]).length) delete spec[k];
  return { spec, warnings, portMap, usedModules, height: 1 + maxChildHeight };
}

/** fromYosys(json, {top}) -> { spec, warnings }; throws if no top module can be picked */
export function fromYosys(json, { top } = {}) {
  const mods = isObj(json?.modules) ? json.modules : {}, names = Object.keys(mods);
  const name = top ?? names.find((n) => +mods[n]?.attributes?.top) ?? (names.length === 1 ? names[0] : null);
  if (!name || !has(mods, name)) throw new Error(`${top ? `no module '${top}'` : 'cannot pick the top module (pass --top)'}; modules: ${names.join(', ') || '(none)'}`);
  const ctx = {
    isTop: true,
    visiting: new Set([name]),
    depth: 0,
    subModules: new Map(),
    modNames: makeUniq(Object.keys(REGISTRY)),
    warnedMods: new Set(),
  };
  const { spec, warnings, usedModules } = convertModule(name, mods, ctx);
  if (usedModules.size) spec.modules = Object.fromEntries(usedModules);
  return { spec, warnings };
}
