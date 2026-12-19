// Bitfield / register map diagram parser, deterministic layout, and textbook SVG renderer.
import { REGISTER_KEYS, FIELD_KEYS, isObj, closest } from './grammar.mjs';
import { measure, extraH, LINE } from './measure.mjs';
import { svgContext, idOf } from './svg.mjs';

const ORDERS = ['msb', 'lsb'];
const FIELD_TYPES = ['box', 'reg', 'op', 'gate', 'muted'];
const MAX_BITS = 256;
const MAX_LANES = 16;

function parseBitRange(raw) {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < MAX_BITS) {
    return { hi: raw, lo: raw };
  }
  if (typeof raw !== 'string') return null;
  // Require balanced brackets: either both `[` and `]` or neither
  const m = /^\s*(?:\[\s*(\d+)(?:\s*:\s*(\d+))?\s*\]|(\d+)(?:\s*:\s*(\d+))?)\s*$/.exec(raw);
  if (!m) return null;
  const hi = Number(m[1] ?? m[3]);
  const loRaw = m[1] !== undefined ? m[2] : m[4];
  const lo = loRaw !== undefined ? Number(loRaw) : hi;
  if (!Number.isSafeInteger(hi) || !Number.isSafeInteger(lo)) return null;
  return { hi, lo };
}

function parseRegister(rawReg, idx, defaults, { err, warn, okColour, okDash, nl }, basePath, fallbackName) {
  const checkKeys = (obj, valid, who, path) => {
    for (const k of Object.keys(obj)) {
      if (!valid.includes(k)) warn('unknown-key', `${who}: unknown key '${k}'`, [...path, k], { valid, suggestion: closest(k, valid) });
    }
  };
  const dispName = fallbackName && fallbackName.length > 48 ? `${fallbackName.slice(0, 45)}...` : fallbackName;
  const who = dispName ? `register '${dispName}'` : `register #${idx + 1}`;
  if (!isObj(rawReg)) { err('bad-structure', `${who} must be a mapping with 'fields'`, basePath); return null; }
  if (basePath.length) checkKeys(rawReg, REGISTER_KEYS, who, basePath);

  const name = rawReg.name !== undefined
    ? (typeof rawReg.name === 'string' ? rawReg.name : (err('bad-option', `${who}: name must be a string`, [...basePath, 'name']), fallbackName ?? `reg${idx}`))
    : (fallbackName ?? null);
  const label = rawReg.label !== undefined
    ? (typeof rawReg.label === 'string' || typeof rawReg.label === 'number' ? nl(String(rawReg.label)) : (err('bad-option', `${who}: label must be a string`, [...basePath, 'label']), name ?? ''))
    : (name ? nl(name) : '');
  const offset = rawReg.offset !== undefined
    ? (typeof rawReg.offset === 'string' || typeof rawReg.offset === 'number' ? String(rawReg.offset) : (err('bad-option', `${who}: offset must be a string or number`, [...basePath, 'offset']), null))
    : null;

  let bits = defaults.bits;
  if (rawReg.bits !== undefined) {
    if (Number.isInteger(rawReg.bits) && rawReg.bits >= 1 && rawReg.bits <= MAX_BITS) bits = rawReg.bits;
    else err('bad-bitfield', `${who}: bits must be an integer 1..${MAX_BITS}, got ${JSON.stringify(rawReg.bits)}`, [...basePath, 'bits']);
  }
  let lanes = defaults.lanes;
  if (rawReg.lanes !== undefined) {
    if (Number.isInteger(rawReg.lanes) && rawReg.lanes >= 1 && rawReg.lanes <= MAX_LANES) lanes = rawReg.lanes;
    else err('bad-bitfield', `${who}: lanes must be an integer 1..${MAX_LANES}, got ${JSON.stringify(rawReg.lanes)}`, [...basePath, 'lanes']);
  }
  let msbFirst = defaults.msbFirst;
  if (rawReg.msbFirst !== undefined) {
    if (typeof rawReg.msbFirst === 'boolean') msbFirst = rawReg.msbFirst;
    else err('bad-bitfield', `${who}: msbFirst must be true or false`, [...basePath, 'msbFirst']);
  }
  let order = defaults.order;
  if (rawReg.order !== undefined) {
    if (ORDERS.includes(rawReg.order)) order = rawReg.order;
    else err('bad-bitfield', `${who}: order must be 'msb' or 'lsb', got ${JSON.stringify(rawReg.order)}`, [...basePath, 'order'], { valid: ORDERS, suggestion: closest(rawReg.order, ORDERS) });
  }

  const rawFields = rawReg.fields;
  if (!Array.isArray(rawFields) || !rawFields.length) {
    err('bad-bitfield', `${who}: requires a non-empty 'fields' list`, [...basePath, 'fields']);
    return null;
  }

  let modeKind = null; // 'range' | 'width'
  const parsed = [];
  rawFields.forEach((f0, fi) => {
    const fp = [...basePath, 'fields', fi];
    const fwho = `${who} field #${fi + 1}`;
    if (!isObj(f0)) { err('bad-structure', `${fwho} must be a mapping`, fp); return; }
    checkKeys(f0, FIELD_KEYS, fwho, fp);

    const sizingCount = Number(f0.bits !== undefined) + Number(f0.width !== undefined) + Number(f0.range !== undefined);
    if (sizingCount > 1) {
      err('bad-bitfield', `${fwho}: specify only one of 'bits', 'width', or 'range'`, fp);
      return;
    }
    const hasRange = f0.range !== undefined || (typeof f0.bits === 'string');
    const hasWidth = f0.width !== undefined || (typeof f0.bits === 'number');
    if (!hasRange && !hasWidth) {
      err('bad-bitfield', `${fwho}: requires 'bits' (range like '31:24' or integer width), 'range', or 'width'`, fp);
      return;
    }
    const thisKind = hasRange ? 'range' : 'width';
    if (modeKind && modeKind !== thisKind) {
      err('bad-bitfield', `${fwho}: cannot mix explicit bit ranges with sequential widths in the same register`, fp);
      return;
    }
    modeKind = thisKind;

    let range = null, width = null;
    if (hasRange) {
      const src = f0.range !== undefined ? f0.range : f0.bits;
      const key = f0.range !== undefined ? 'range' : 'bits';
      const r = parseBitRange(src);
      if (!r) { err('bad-bitfield', `${fwho}: invalid bit range ${JSON.stringify(src)} (use e.g. '31:24' or '0')`, [...fp, key]); return; }
      if (r.lo > r.hi) { err('bad-bitfield', `${fwho}: bit range [${r.hi}:${r.lo}] must have hi >= lo`, [...fp, key]); return; }
      if (r.hi >= MAX_BITS) { err('bad-bitfield', `${fwho}: bit index ${r.hi} exceeds maximum ${MAX_BITS - 1}`, [...fp, key]); return; }
      range = r;
      width = r.hi - r.lo + 1;
    } else {
      const src = f0.width !== undefined ? f0.width : f0.bits;
      const key = f0.width !== undefined ? 'width' : 'bits';
      if (!Number.isInteger(src) || src < 1 || src > MAX_BITS) {
        err('bad-bitfield', `${fwho}: ${key} must be an integer 1..${MAX_BITS}, got ${JSON.stringify(src)}`, [...fp, key]);
        return;
      }
      width = src;
    }

    const reserved = f0.reserved === true;
    if (f0.reserved !== undefined && typeof f0.reserved !== 'boolean') err('bad-option', `${fwho}: reserved must be true or false`, [...fp, 'reserved']);
    let fname = null;
    if (f0.label !== undefined || f0.name !== undefined) {
      const rawName = f0.label !== undefined ? f0.label : f0.name;
      const key = f0.label !== undefined ? 'label' : 'name';
      if (rawName === null) fname = null;
      else if (typeof rawName === 'string' || typeof rawName === 'number') fname = nl(String(rawName));
      else err('bad-option', `${fwho}: ${key} must be a string or number`, [...fp, key]);
    }
    const isReserved = reserved || fname === null || fname === '';

    let access = null;
    if (f0.access !== undefined) {
      if (typeof f0.access === 'string' && f0.access.trim()) access = f0.access.trim();
      else err('bad-option', `${fwho}: access must be a non-empty string (e.g. 'RW', 'RO', 'W1C')`, [...fp, 'access']);
    }
    let reset = null;
    if (f0.reset !== undefined) {
      if (typeof f0.reset === 'string' || (typeof f0.reset === 'number' && Number.isFinite(f0.reset))) reset = String(f0.reset);
      else err('bad-option', `${fwho}: reset must be a string or number`, [...fp, 'reset']);
    }
    let attr = [];
    if (f0.attr !== undefined) {
      if (typeof f0.attr === 'string' || typeof f0.attr === 'number') attr = [nl(String(f0.attr))];
      else if (Array.isArray(f0.attr) && f0.attr.every((x) => typeof x === 'string' || typeof x === 'number')) attr = f0.attr.map((x) => nl(String(x)));
      else err('bad-option', `${fwho}: attr must be a string, number, or list of strings`, [...fp, 'attr']);
    }
    let desc = null;
    if (f0.desc !== undefined) {
      if (typeof f0.desc === 'string') desc = nl(f0.desc);
      else err('bad-option', `${fwho}: desc must be a string`, [...fp, 'desc']);
    }
    let type = null;
    if (f0.type !== undefined) {
      if (FIELD_TYPES.includes(f0.type)) type = f0.type;
      else err('bad-option', `${fwho}: type must be one of ${FIELD_TYPES.join(', ')}, got ${JSON.stringify(f0.type)}`, [...fp, 'type'], { valid: FIELD_TYPES, suggestion: closest(f0.type, FIELD_TYPES) });
    }
    let fill = null, stroke = null, dash = null;
    if (f0.fill !== undefined) {
      if (okColour(f0.fill)) fill = f0.fill;
      else err('bad-option', `${fwho}: invalid fill colour`, [...fp, 'fill']);
    }
    if (f0.stroke !== undefined) {
      if (okColour(f0.stroke)) stroke = f0.stroke;
      else err('bad-option', `${fwho}: invalid stroke colour`, [...fp, 'stroke']);
    }
    if (f0.dash !== undefined) {
      if (okDash(f0.dash)) dash = String(f0.dash);
      else err('bad-option', `${fwho}: invalid dash`, [...fp, 'dash']);
    }
    let rotate = null;
    if (f0.rotate !== undefined) {
      if (typeof f0.rotate === 'boolean') rotate = f0.rotate;
      else err('bad-option', `${fwho}: rotate must be true or false`, [...fp, 'rotate']);
    }

    parsed.push({
      name: isReserved ? (fname || '') : fname,
      reserved: isReserved,
      range, width, access, reset, attr, desc, type, fill, stroke, dash, rotate,
      path: fp,
    });
  });

  if (!parsed.length) return null;

  // Determine register bit width if not explicitly given
  let regBits = bits;
  if (modeKind === 'width') {
    const totalW = parsed.reduce((s, f) => s + f.width, 0);
    if (regBits === null) regBits = totalW;
    else if (totalW > regBits) {
      err('bad-bitfield', `${who}: field widths sum to ${totalW}, exceeding bits: ${regBits}`, [...basePath, 'fields']);
      regBits = totalW;
    }
    if (regBits > MAX_BITS) {
      err('bad-bitfield', `${who}: total width ${regBits} exceeds maximum ${MAX_BITS}`, [...basePath, 'fields']);
      return null;
    }
    if (order === 'lsb') {
      let cur = 0;
      for (const f of parsed) { f.lo = cur; f.hi = cur + f.width - 1; cur += f.width; }
    } else {
      let cur = regBits - 1;
      for (const f of parsed) { f.hi = cur; f.lo = cur - f.width + 1; cur -= f.width; }
    }
  } else {
    const maxHi = Math.max(...parsed.map((f) => f.range.hi));
    if (regBits === null) {
      // Snap to nearest standard word size (8, 16, 32, 64, 128, 256) or exact maxHi + 1
      const std = [8, 16, 32, 64, 128, 256].find((w) => w > maxHi);
      regBits = std ?? (maxHi + 1);
    }
    for (const f of parsed) {
      f.hi = f.range.hi;
      f.lo = f.range.lo;
      if (f.hi >= regBits) {
        err('bad-bitfield', `${who}: field '${f.name || `[${f.hi}:${f.lo}]`}' bit ${f.hi} is out of range for ${regBits}-bit register`, f.path);
      }
    }
  }

  // Check for overlapping bit ranges and fill gaps with auto-reserved cells
  const sorted = [...parsed].sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1], cur = sorted[i];
    if (cur.lo <= prev.hi) {
      const pLbl = prev.name || `[${prev.hi}:${prev.lo}]`;
      const cLbl = cur.name || `[${cur.hi}:${cur.lo}]`;
      err('bit-overlap', `${who}: field '${cLbl}' [${cur.hi}:${cur.lo}] overlaps '${pLbl}' [${prev.hi}:${prev.lo}]`, cur.path);
    }
  }

  // Build complete non-overlapping partition of [0, regBits - 1]
  const complete = [];
  let cursor = 0;
  for (const f of sorted) {
    if (f.lo >= regBits) continue;
    const clampedHi = Math.min(f.hi, regBits - 1);
    if (f.lo > cursor) {
      complete.push({
        name: '', reserved: true, autoReserved: true,
        lo: cursor, hi: f.lo - 1, width: f.lo - cursor,
        access: null, reset: null, attr: [], desc: null, type: null, fill: null, stroke: null, dash: null, rotate: null,
      });
    }
    if (f.lo >= cursor) {
      const { path: _p, range: _r, ...clean } = f;
      complete.push({ ...clean, hi: clampedHi, width: clampedHi - f.lo + 1 });
      cursor = clampedHi + 1;
    }
  }
  if (cursor < regBits) {
    complete.push({
      name: '', reserved: true, autoReserved: true,
      lo: cursor, hi: regBits - 1, width: regBits - cursor,
      access: null, reset: null, attr: [], desc: null, type: null, fill: null, stroke: null, dash: null, rotate: null,
    });
  }

  if (lanes > regBits) {
    err('bad-bitfield', `${who}: lanes (${lanes}) cannot exceed register width (${regBits} bits)`, [...basePath, 'lanes']);
  }

  // Sort fields in visual order (MSB-first = descending lo, LSB-first = ascending lo)
  complete.sort((a, b) => (msbFirst ? b.lo - a.lo : a.lo - b.lo));

  return { name, label, offset, bits: regBits, lanes: Math.min(lanes, regBits), msbFirst, order, fields: complete };
}

/** Parse and validate `mode: bitfield` specs. */
export function parseBitfield(root, { err, warn, okColour, okDash, nl }) {
  let defBits = null;
  if (root.bits !== undefined) {
    if (Number.isInteger(root.bits) && root.bits >= 1 && root.bits <= MAX_BITS) defBits = root.bits;
    else err('bad-bitfield', `bits must be an integer 1..${MAX_BITS}, got ${JSON.stringify(root.bits)}`, ['bits']);
  }
  let defLanes = 1;
  if (root.lanes !== undefined) {
    if (Number.isInteger(root.lanes) && root.lanes >= 1 && root.lanes <= MAX_LANES) defLanes = root.lanes;
    else err('bad-bitfield', `lanes must be an integer 1..${MAX_LANES}, got ${JSON.stringify(root.lanes)}`, ['lanes']);
  }
  let defMsbFirst = true;
  if (root.msbFirst !== undefined) {
    if (typeof root.msbFirst === 'boolean') defMsbFirst = root.msbFirst;
    else err('bad-bitfield', 'msbFirst must be true or false', ['msbFirst']);
  }
  let defOrder = 'msb';
  if (root.order !== undefined) {
    if (ORDERS.includes(root.order)) defOrder = root.order;
    else err('bad-bitfield', `order must be 'msb' or 'lsb', got ${JSON.stringify(root.order)}`, ['order'], { valid: ORDERS, suggestion: closest(root.order, ORDERS) });
  }
  let bitWidth = null;
  if (root.bitWidth !== undefined) {
    if (typeof root.bitWidth === 'number' && Number.isFinite(root.bitWidth) && root.bitWidth >= 10 && root.bitWidth <= 80) bitWidth = root.bitWidth;
    else err('bad-bitfield', 'bitWidth must be a number in 10..80 px', ['bitWidth']);
  }
  let legend = false;
  if (root.legend !== undefined) {
    if (typeof root.legend === 'boolean') legend = root.legend;
    else err('bad-bitfield', 'legend must be true or false', ['legend']);
  }

  const defaults = { bits: defBits, lanes: defLanes, msbFirst: defMsbFirst, order: defOrder };
  const ctx = { err, warn, okColour, okDash, nl };
  const registers = [];

  if (root.fields !== undefined && root.registers !== undefined) {
    err('bad-bitfield', "specify either top-level 'fields' or 'registers', not both", ['registers']);
  }

  if (root.registers !== undefined) {
    if (Array.isArray(root.registers)) {
      if (!root.registers.length) err('empty-spec', "'registers' must contain at least one register", ['registers']);
      root.registers.forEach((r0, i) => {
        const reg = parseRegister(r0, i, defaults, ctx, ['registers', i], null);
        if (reg) registers.push(reg);
      });
    } else if (isObj(root.registers)) {
      const entries = Object.entries(root.registers);
      if (!entries.length) err('empty-spec', "'registers' must contain at least one register", ['registers']);
      entries.forEach(([rName, r0], i) => {
        const reg = parseRegister(r0, i, defaults, ctx, ['registers', rName], rName);
        if (reg) registers.push(reg);
      });
    } else {
      err('bad-structure', "'registers' must be a list or mapping of register definitions", ['registers']);
    }
  } else if (root.fields !== undefined) {
    const reg = parseRegister({ fields: root.fields }, 0, defaults, ctx, [], null);
    if (reg) registers.push(reg);
  } else {
    err('empty-spec', "bitfield spec must declare 'fields' or 'registers'", []);
  }

  return { bits: defBits, lanes: defLanes, msbFirst: defMsbFirst, order: defOrder, bitWidth, legend, registers };
}

function fieldAnnotations(f, cellW) {
  const lines = [];
  if (f.access && f.reset !== null) {
    if (cellW < 44) { lines.push(f.access, f.reset); }
    else lines.push(`${f.access} (${f.reset})`);
  } else if (f.access) lines.push(f.access);
  else if (f.reset !== null) lines.push(`rst=${f.reset}`);
  for (const a of f.attr) lines.push(a);
  return lines;
}

/** Split a register's fields evenly across all requested lanes (rows). */
function splitIntoLanes(reg) {
  const nLanes = Math.min(reg.lanes, reg.bits);
  const base = Math.floor(reg.bits / nLanes);
  const rem = reg.bits % nLanes;
  // Build lane bit ranges from LSB (lane 0) to MSB (lane nLanes - 1), distributing remainder bits evenly
  const ranges = [];
  let cursor = 0;
  for (let i = 0; i < nLanes; i++) {
    const w = base + (i < rem ? 1 : 0);
    ranges.push({ laneLo: cursor, laneHi: cursor + w - 1 });
    cursor += w;
  }
  const laneList = [];
  for (let l = 0; l < nLanes; l++) {
    // Visual top-to-bottom: MSB lane first when msbFirst=true
    const { laneLo, laneHi } = ranges[reg.msbFirst ? (nLanes - 1 - l) : l];
    const pieces = [];
    for (const f of reg.fields) {
      const lo = Math.max(f.lo, laneLo), hi = Math.min(f.hi, laneHi);
      if (lo > hi) continue;
      const split = lo !== f.lo || hi !== f.hi;
      pieces.push({
        field: f, lo, hi, width: hi - lo + 1, split,
        partTag: split ? (hi === lo ? `[${lo - f.lo}]` : `[${hi - f.lo}:${lo - f.lo}]`) : null,
      });
    }
    pieces.sort((a, b) => (reg.msbFirst ? b.lo - a.lo : a.lo - b.lo));
    laneList.push({ laneLo, laneHi, bitCount: laneHi - laneLo + 1, pieces });
  }
  return laneList;
}

/** Deterministic geometry layout for bitfield / register map diagrams. */
export function layoutBitfield(model) {
  const bf = model.bitfield;
  const fs = Number(model.theme?.fontSize ?? 11);
  const fieldSz = fs, bitSz = Math.max(8, fs - 2.5), annSz = Math.max(8, fs - 2.5), regSz = fs + 1;

  // Determine left-hand label column width (only when registers have names/labels/offsets)
  let leftW = 0;
  for (const reg of bf.registers) {
    const lblW = reg.label ? measure(reg.label, regSz) * 1.1 : 0;
    const offW = reg.offset ? measure(reg.offset, annSz) : 0;
    leftW = Math.max(leftW, lblW, offW);
  }
  const gridX = leftW > 0 ? leftW + 18 : 0;

  // Choose clean per-bit column width
  const maxLaneBits = Math.max(1, ...bf.registers.map((r) => Math.ceil(r.bits / r.lanes)));
  const bitW = bf.bitWidth ?? (maxLaneBits <= 8 ? 48 : maxLaneBits <= 16 ? 34 : maxLaneBits <= 32 ? 24 : 18);

  let y = 0;
  const regLayouts = [];
  const children = [];
  const seenRegIds = new Set();
  const nextRegSuffix = new Map();

  for (let ri = 0; ri < bf.registers.length; ri++) {
    const reg = bf.registers[ri];
    // Bound register SVG ID prefix to <= 64 chars so huge register names cannot amplify across 256 fields
    const rawRegId = reg.name ?? `reg-${ri}`;
    const baseRegId = rawRegId.length > 64 ? `reg-${ri}` : rawRegId;
    let regId = baseRegId;
    if (seenRegIds.has(regId)) {
      let rk = nextRegSuffix.get(baseRegId) ?? 2;
      while (seenRegIds.has(`${baseRegId}-${rk}`)) rk++;
      regId = `${baseRegId}-${rk}`;
      nextRegSuffix.set(baseRegId, rk + 1);
    }
    seenRegIds.add(regId);
    const lanes = splitIntoLanes(reg);
    const laneLayouts = [];
    const regStartY = y;
    const seenAnnFields = new Set();

    for (let li = 0; li < lanes.length; li++) {
      const lane = lanes[li];
      const rulerH = bitSz + 7;
      // Determine cell height: accommodate rotated labels on narrow fields or multiline horizontal labels
      let cellH = Math.max(36, fieldSz * 3.2);
      let maxAnnLines = 0;
      const cells = [];

      let col = 0;
      for (const p of lane.pieces) {
        const f = p.field;
        const x = gridX + col * bitW;
        const w = p.width * bitW;
        const display = f.reserved ? (f.name || '') : (p.partTag && f.name ? `${f.name}${p.partTag}` : f.name);
        const tw = display ? measure(display, fieldSz) : 0;
        const th = display ? fieldSz + extraH(display, fieldSz) : 0;
        const wantRotate = f.rotate !== null
          ? f.rotate
          : (display && !display.includes('\n') && tw > w - 6 && w <= bitW * 2.2);
        if (wantRotate && display) {
          cellH = Math.max(cellH, Math.min(120, tw + 16));
        } else if (display) {
          cellH = Math.max(cellH, th + 16);
        }
        // Emit field annotations once on the first visual lane piece of each field (prevents N-lane amplification)
        const anns = seenAnnFields.has(f) ? [] : (seenAnnFields.add(f), fieldAnnotations(f, w));
        if (anns.length > maxAnnLines) maxAnnLines = anns.length;
        cells.push({ ...p, x, w, display, rotated: !!wantRotate, anns });
        col += p.width;
      }

      const boxY = y + rulerH;
      const annH = maxAnnLines > 0 ? 5 + maxAnnLines * (annSz * LINE + 1) : 0;
      const laneW = lane.bitCount * bitW;
      laneLayouts.push({ ...lane, y, boxY, cellH, annH, width: laneW, cells });
      for (const c of cells) {
        children.push({ id: `${regId}_${c.hi}_${c.lo}`, x: c.x, y: boxY, width: c.w, height: cellH });
      }
      y = boxY + cellH + annH + (li + 1 < lanes.length ? 12 : 0);
    }

    regLayouts.push({ reg, regId, index: ri, y0: regStartY, y1: y, lanes: laneLayouts });
    if (ri + 1 < bf.registers.length) y += 18;
  }

  // Optional legend table entries (show register name/label once on the first row of each register)
  const legendRows = [];
  if (bf.legend) {
    for (const reg of bf.registers) {
      let firstOfReg = true;
      for (const f of reg.fields) {
        if (f.reserved && !f.desc) continue;
        legendRows.push({
          reg: bf.registers.length > 1 && firstOfReg ? (reg.label || reg.name || '') : '',
          bits: f.hi === f.lo ? `[${f.lo}]` : `[${f.hi}:${f.lo}]`,
          name: f.reserved ? 'Reserved' : f.name,
          access: f.access ?? '',
          reset: f.reset ?? '',
          desc: f.desc ?? '',
        });
        firstOfReg = false;
      }
    }
  }

  return {
    id: 'root', mode: 'bitfield', children, groups: [], edges: [],
    gridX, bitW, regLayouts, legendRows, totalH: y,
    fieldSz, bitSz, annSz, regSz, warnings: [],
  };
}

function isDarkBg(bg) {
  const s = String(bg ?? '').trim().toLowerCase();
  if (s === 'black') return true;
  const m = /^#([\da-f]{3}|[\da-f]{6})$/.exec(s);
  if (!m) return false;
  const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

function hatchColour(t) {
  if (t.bg === '#15407a') return '#2e65ad';
  if (isDarkBg(t.bg)) return '#3d3d3d';
  return '#cccccc';
}

function reservedBg(t) {
  if (t.bg === '#15407a') return '#18488a';
  if (isDarkBg(t.bg)) return '#252525';
  return '#f5f5f5';
}

/** Render a laid-out bitfield / register map diagram to SVG. */
export function renderBitfieldSvg(g, model, info, opts) {
  const cx = svgContext(model, info);
  const { S, esc, t, ext, sw, text, el, def } = cx;
  const { gridX, bitW, regLayouts, legendRows, fieldSz, bitSz, annSz, regSz } = g;

  const hatchId = def('bf-hatch', (id) =>
    S`<pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`
    + S`<rect width="6" height="6" fill="${reservedBg(t)}"/>`
    + S`<line x1="0" y1="0" x2="0" y2="6" stroke="${hatchColour(t)}" stroke-width="1.2"/>`
    + `</pattern>`
  );

  let body = '';
  if (!regLayouts.length) ext(0, 0);

  for (const rl of regLayouts) {
    const { reg, lanes } = rl;
    let regSvg = '';

    // Left-hand register name + address offset label
    if (reg.label || reg.offset) {
      const firstLane = lanes[0];
      const midY = firstLane.boxY + firstLane.cellH / 2;
      const lx = gridX - 10;
      if (reg.label && reg.offset) {
        regSvg += text(lx, midY - 2, reg.label, { a: 'end', sz: regSz, bold: true });
        regSvg += S`<text x="${lx}" y="${midY + annSz + 2}" font-size="${annSz}" text-anchor="end" fill="${t.muted}">${esc(reg.offset)}</text>`;
        const ow = measure(reg.offset, annSz);
        ext(lx - ow, midY + 2);
      } else if (reg.label) {
        regSvg += text(lx, midY + regSz * 0.35, reg.label, { a: 'end', sz: regSz, bold: true });
      } else if (reg.offset) {
        regSvg += S`<text x="${lx}" y="${midY + annSz * 0.35}" font-size="${annSz}" text-anchor="end" fill="${t.muted}">${esc(reg.offset)}</text>`;
        ext(lx - measure(reg.offset, annSz), midY - annSz);
      }
    }

    for (const lane of lanes) {
      const { boxY, cellH, cells } = lane;
      const rulerY = boxY - 5;

      // Subtle individual bit tick marks inside multi-bit fields
      for (const c of cells) {
        const f = c.field;
        const fillAttr = f.fill != null ? esc(f.fill)
          : f.type != null ? (t[f.type] ?? t.box)
            : f.reserved ? `url(#${hatchId})` : t.box;
        const strokeSpec = { stroke: f.stroke, dash: f.dash };
        ext(c.x, boxY - bitSz - 6);
        ext(c.x + c.w, boxY + cellH);

        // Bit index labels at left/right boundaries of each field
        const leftBit = reg.msbFirst ? c.hi : c.lo;
        const rightBit = reg.msbFirst ? c.lo : c.hi;
        if (c.width === 1) {
          const bLbl = String(leftBit), bw = measure(bLbl, bitSz);
          const bSz = bw > c.w - 2 ? Math.max(6.5, Math.floor(bitSz * ((c.w - 2) / bw) * 10) / 10) : bitSz;
          regSvg += S`<text x="${c.x + c.w / 2}" y="${rulerY}" font-size="${bSz}" text-anchor="middle" fill="${t.muted}">${leftBit}</text>`;
        } else {
          const lStr = String(leftBit), rStr = String(rightBit);
          if (measure(lStr, bitSz) + measure(rStr, bitSz) + 8 <= c.w) {
            regSvg += S`<text x="${c.x + 3}" y="${rulerY}" font-size="${bitSz}" text-anchor="start" fill="${t.muted}">${leftBit}</text>`;
            regSvg += S`<text x="${c.x + c.w - 3}" y="${rulerY}" font-size="${bitSz}" text-anchor="end" fill="${t.muted}">${rightBit}</text>`;
          } else {
            const rng = `${leftBit}:${rightBit}`, rw = measure(rng, bitSz);
            const rSz = rw > c.w - 2 ? Math.max(6.5, Math.floor(bitSz * ((c.w - 2) / rw) * 10) / 10) : bitSz;
            regSvg += S`<text x="${c.x + c.w / 2}" y="${rulerY}" font-size="${rSz}" text-anchor="middle" fill="${t.muted}">${rng}</text>`;
          }
        }

        let cellSvg = S`<rect x="${c.x}" y="${boxY}" width="${c.w}" height="${cellH}" fill="${fillAttr}" ${sw(1.4, strokeSpec)}/>`;

        // Short internal bit-divider ticks along top and bottom borders for multi-bit fields
        if (c.width > 1 && bitW >= 12) {
          let ticks = '';
          for (let k = 1; k < c.width; k++) {
            const tx = c.x + k * bitW;
            ticks += S`M${tx} ${boxY}v3.5M${tx} ${boxY + cellH - 3.5}v3.5`;
          }
          cellSvg += `<path d="${ticks}" fill="none" stroke="${f.stroke != null ? esc(f.stroke) : t.stroke}" stroke-width="0.7" opacity="0.35"/>`;
        }

        // Field name text (centered, auto-rotated -90 deg for narrow fields when needed)
        if (c.display) {
          const cxPos = c.x + c.w / 2;
          const cyPos = boxY + cellH / 2 + fieldSz * 0.35;
          const lw = measure(c.display, fieldSz);
          const cellBox = { x0: c.x, y0: boxY, x1: c.x + c.w, y1: boxY + cellH };
          let usedSz = fieldSz, tw = lw, th = fieldSz + extraH(c.display, fieldSz);
          if (c.rotated) {
            if (lw <= cellH - 6 && th <= c.w - 2) {
              cellSvg += text(cxPos, cyPos, c.display, { a: 'middle', sz: fieldSz, bold: !f.reserved, rotate: -90 });
            } else {
              // Fall back to smaller font size if still tight
              usedSz = Math.max(7, Math.floor(fieldSz * Math.min((cellH - 6) / lw, (c.w - 2) / th) * 10) / 10);
              tw = measure(c.display, usedSz); th = usedSz + extraH(c.display, usedSz);
              cellSvg += text(cxPos, boxY + cellH / 2 + usedSz * 0.35, c.display, { a: 'middle', sz: usedSz, bold: !f.reserved, rotate: -90 });
            }
            const tBox = { x0: cxPos - th * 0.6, y0: boxY + cellH / 2 - tw / 2, x1: cxPos + th * 0.6, y1: boxY + cellH / 2 + tw / 2 };
            (info.clipChecks ??= []).push({ name: `${rl.regId}:${f.name}`, box: tBox, bounds: cellBox });
          } else {
            const fitScale = Math.min(lw > c.w - 6 ? (c.w - 6) / lw : 1, th > cellH - 6 ? (cellH - 6) / th : 1);
            usedSz = fitScale < 1 ? Math.max(7, Math.floor(fieldSz * fitScale * 10) / 10) : fieldSz;
            tw = measure(c.display, usedSz); th = usedSz + extraH(c.display, usedSz);
            cellSvg += text(cxPos, boxY + cellH / 2 + usedSz * 0.35, c.display, { a: 'middle', sz: usedSz, bold: !f.reserved });
            const tBox = { x0: cxPos - tw / 2, y0: boxY + cellH / 2 - th * 0.6, x1: cxPos + tw / 2, y1: boxY + cellH / 2 + th * 0.6 };
            (info.clipChecks ??= []).push({ name: `${rl.regId}:${f.name}`, box: tBox, bounds: cellBox });
          }
        }

        // Bottom annotations (access, reset, attr)
        if (c.anns.length) {
          const cxPos = c.x + c.w / 2;
          c.anns.forEach((line, ai) => {
            const ay = boxY + cellH + 4 + (ai + 1) * annSz + ai * (annSz * (LINE - 1) + 1);
            const aw = measure(line, annSz);
            const fitSz = aw > c.w - 3 ? Math.max(6.5, Math.floor(annSz * ((c.w - 3) / aw) * 10) / 10) : annSz;
            const fw = measure(line, fitSz);
            ext(cxPos - fw / 2, ay + fitSz * 0.3);
            ext(cxPos + fw / 2, ay + fitSz * 0.3);
            info.labels.push({ x0: cxPos - fw / 2, x1: cxPos + fw / 2, y0: ay - fitSz, y1: ay + fitSz * 0.3 });
            cellSvg += text(cxPos, ay, line, { a: 'middle', sz: fitSz, fill: t.muted });
          });
        }

        const rangeStr = c.hi === c.lo ? `[${c.lo}]` : `[${c.hi}:${c.lo}]`;
        const tipParts = [f.reserved ? `Reserved ${rangeStr}` : `${f.name} ${rangeStr}`];
        if (f.access) tipParts.push(f.access);
        if (f.reset !== null) tipParts.push(`reset=${f.reset}`);
        if (f.desc) tipParts.push(f.desc);
        const fieldId = `${rl.regId}-${c.hi}-${c.lo}`;
        regSvg += el('field', fieldId, cellSvg, tipParts.join(' · '));
      }
    }

    body += `<g id="${idOf('register', rl.regId)}" class="hwdiagram-register">${regSvg}</g>`;
  }

  // Optional legend table underneath registers
  if (legendRows.length) {
    let ly = g.totalH + 14;
    const colSz = Math.max(9, fieldSz - 1);
    const hasReg = legendRows.some((r) => r.reg);
    const hasAccess = legendRows.some((r) => r.access);
    const hasReset = legendRows.some((r) => r.reset);
    const cols = [
      ...(hasReg ? [{ k: 'reg', h: 'Register' }] : []),
      { k: 'bits', h: 'Bits' },
      { k: 'name', h: 'Field' },
      ...(hasAccess ? [{ k: 'access', h: 'Access' }] : []),
      ...(hasReset ? [{ k: 'reset', h: 'Reset' }] : []),
      { k: 'desc', h: 'Description' },
    ];
    const widths = cols.map((c) => Math.max(measure(c.h, colSz) * 1.1, ...legendRows.map((r) => measure(r[c.k], colSz))) + 14);
    let lx = gridX;
    let tblSvg = '';
    cols.forEach((c, ci) => {
      tblSvg += text(lx, ly + colSz, c.h, { a: 'start', sz: colSz, bold: true });
      lx += widths[ci];
    });
    const tableW = widths.reduce((a, b) => a + b, 0);
    ly += colSz + 5;
    tblSvg += S`<line x1="${gridX}" y1="${ly}" x2="${gridX + tableW}" y2="${ly}" stroke="${t.muted}" stroke-width="0.9"/>`;
    ly += 6;
    for (const row of legendRows) {
      const rowExtra = Math.max(0, ...cols.map((c) => (row[c.k] ? extraH(row[c.k], colSz) : 0)));
      const rowH = colSz + rowExtra + 6;
      let rx = gridX;
      cols.forEach((c, ci) => {
        if (row[c.k]) tblSvg += text(rx, ly + colSz + extraH(row[c.k], colSz) / 2, row[c.k], { a: 'start', sz: colSz });
        rx += widths[ci];
      });
      ly += rowH;
    }
    ext(gridX, g.totalH + 14);
    ext(gridX + tableW, ly);
    body += `<g class="hwdiagram-bitfield-legend">${tblSvg}</g>`;
  }

  return cx.finish(body, g, opts, 'hwdiagram bitfield diagram');
}
