import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render, validate, inspect, format } from '../src/index.mjs';
import { labelCollisions, overlap } from '../src/metrics.mjs';
import { run } from '../src/cli.mjs';

test('bitfield: examples/csr_bitfield.yaml validates cleanly and renders crisp SVG with legend and overlines', async () => {
  const yaml = readFileSync(new URL('../examples/csr_bitfield.yaml', import.meta.url), 'utf8');
  const v = validate(yaml);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.deepEqual(v.warnings, []);

  const r = await render(yaml);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.model.mode, 'bitfield');
  assert.ok(r.svg.includes('hwdiagram-register'));
  assert.ok(r.svg.includes('hwdiagram-field'));
  assert.ok(r.svg.includes('hwdiagram-bitfield-legend'));
  assert.ok(r.svg.includes('<pattern id='));
  assert.ok(r.svg.includes('class="hwdiagram-overline"') && r.svg.includes('>RESET</text>'));
  assert.ok(r.svg.includes('BAUD_DIV'));
  assert.ok(r.svg.includes('0x00'));
  assert.ok(r.svg.includes('0x04'));
  assert.equal(r.metrics.labelCollisions, 0);
  assert.equal(r.metrics.droppedLabels, 0);
});

test('bitfield: sequential width mode (msb and lsb order), msbFirst: false, and multi-lane splitting', async () => {
  // RISC-V R-type sequential widths (MSB-first packing)
  const rv = await render({
    title: 'RV32I R-Type',
    bits: 32,
    fields: [
      { width: 7, name: 'funct7', type: 'op' },
      { width: 5, name: 'rs2', type: 'box' },
      { width: 5, name: 'rs1', type: 'box' },
      { width: 3, name: 'funct3', type: 'op' },
      { width: 5, name: 'rd', type: 'reg' },
      { width: 7, name: 'opcode', type: 'gate' },
    ],
  });
  assert.equal(rv.ok, true, JSON.stringify(rv.errors));
  const rf = rv.model.bitfield.registers[0].fields;
  assert.deepEqual(rf.map((f) => [f.name, f.hi, f.lo]), [
    ['funct7', 31, 25], ['rs2', 24, 20], ['rs1', 19, 15], ['funct3', 14, 12], ['rd', 11, 7], ['opcode', 6, 0],
  ]);

  // WaveDrom-style LSB-first packing with integer `bits:` and 64-bit 2-lane wrapping crossing lane boundary
  const multi = await render({
    title: '64-bit Packet Header',
    theme: 'dark',
    bits: 64,
    lanes: 2,
    order: 'lsb',
    msbFirst: false,
    fields: [
      { bits: 8, name: 'FLAGS', access: 'RW', reset: 0 },
      { bits: 32, name: 'PAYLOAD_ADDR', type: 'box' }, // spans lane 0 (bits 8..31) and lane 1 (bits 32..39)
      { bits: 24, name: 'TAG', type: 'op' },
    ],
  });
  assert.equal(multi.ok, true, JSON.stringify(multi.errors));
  assert.ok(multi.svg.includes('PAYLOAD_ADDR[23:0]'));
  assert.ok(multi.svg.includes('PAYLOAD_ADDR[31:24]'));
  assert.equal(multi.metrics.labelCollisions, 0);
});

test('bitfield: mapping-form registers, inspect(), formatSpec --fix, --debug, and init template', async () => {
  const spec = {
    title: 'Timer',
    bits: 16,
    registers: {
      CFG: {
        offset: '0x00',
        fields: [
          { range: '15:8', name: 'PRESCALE', access: 'RW', reset: 1 },
          { range: 0, name: 'EN', access: 'RW', reset: 0, attr: ['Active high'] },
        ],
      },
    },
  };
  const ins = await inspect(spec);
  assert.equal(ins.ok, true);
  assert.equal(ins.mode, 'bitfield');
  assert.equal(ins.registers.length, 1);
  assert.equal(ins.registers[0].name, 'CFG');
  assert.equal(ins.registers[0].bits, 16);
  // Gap [7:1] auto-filled as reserved
  assert.ok(ins.registers[0].fields.some((f) => f.reserved && f.hi === 7 && f.lo === 1));

  const dbg = await render(spec, { debug: true });
  assert.equal(dbg.ok, true);
  assert.ok(dbg.svg.includes('hwdiagram-debug'));

  const fixRes = format('mode: bitfield\nbts: 8\nfield:\n  - {range: "7:0", nam: DATA, acces: RW}\n', { fix: true });
  assert.equal(fixRes.ok, true);
  assert.equal(fixRes.changed, true);
  assert.equal(validate(fixRes.text).ok, true, JSON.stringify(validate(fixRes.text).errors));

  let out = '';
  const code = await run(['init', '-', '-t', 'bitfield'], { stdout: { write: (s) => { out += s; return true; } } });
  assert.equal(code, 0);
  assert.equal(validate(out).ok, true, JSON.stringify(validate(out).errors));
});

test('bitfield: diagnostics catch overlaps, out-of-range bits, mixed range/width, mixed-mode, and ignored options', () => {
  const ov = validate({
    bits: 16,
    fields: [
      { bits: '7:0', name: 'A' },
      { bits: '11:4', name: 'B' },
    ],
  });
  assert.equal(ov.ok, false);
  assert.ok(ov.errors.some((e) => e.code === 'bit-overlap'));

  const oor = validate({
    bits: 8,
    fields: [{ bits: '15:8', name: 'HIGH' }],
  });
  assert.equal(oor.ok, false);
  assert.ok(oor.errors.some((e) => e.code === 'bad-bitfield'));

  const mixKind = validate({
    bits: 16,
    fields: [
      { bits: '15:8', name: 'HI' },
      { width: 8, name: 'LO' },
    ],
  });
  assert.equal(mixKind.ok, false);
  assert.ok(mixKind.errors.some((e) => e.code === 'bad-bitfield'));

  const mixMode = validate({
    mode: 'bitfield',
    inputs: { a: 8 },
    fields: [{ width: 8, name: 'X' }],
  });
  assert.equal(mixMode.ok, false);
  assert.ok(mixMode.errors.some((e) => e.code === 'mixed-mode'));

  const warns = validate({
    bits: 8,
    layout: { direction: 'right' },
    groups: { g: { members: [] } },
    fields: [{ width: 8, name: 'DATA' }],
  });
  assert.equal(warns.ok, true);
  assert.ok(warns.warnings.some((w) => w.code === 'ignored-option' && w.path === 'layout'));
  assert.ok(warns.warnings.some((w) => w.code === 'ignored-option' && w.path === 'groups'));
});

test('bitfield: review regressions — empty registers, conflicting sizing, unbalanced brackets, label:null, duplicate IDs, lane distribution', async () => {
  // #17: reject empty registers, conflicting sizing keys, and unbalanced brackets; accept label: null as reserved
  assert.equal(validate({ mode: 'bitfield', registers: [] }).ok, false);
  assert.equal(validate({ mode: 'bitfield', registers: {} }).ok, false);
  assert.equal(validate({ mode: 'bitfield', bits: 8, fields: [{ bits: 2, width: 1, name: 'A' }] }).ok, false);
  assert.equal(validate({ mode: 'bitfield', bits: 8, fields: [{ bits: '[7:0', name: 'A' }] }).ok, false);
  const nullLbl = await render({ mode: 'bitfield', bits: 8, fields: [{ bits: '7:4', label: null }, { bits: '3:0', name: 'LO' }] });
  assert.equal(nullLbl.ok, true, JSON.stringify(nullLbl.errors));
  assert.equal(nullLbl.model.bitfield.registers[0].fields[0].reserved, true);

  // #18: duplicate register names produce unique SVG element IDs
  const dupRegs = await render({
    mode: 'bitfield',
    bits: 8,
    registers: [
      { name: 'CTRL', fields: [{ bits: '7:0', name: 'A' }] },
      { name: 'CTRL', fields: [{ bits: '7:0', name: 'B' }] },
    ],
  });
  assert.equal(dupRegs.ok, true, JSON.stringify(dupRegs.errors));
  const ids = [...dupRegs.svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, `duplicate SVG IDs found: ${ids.join(', ')}`);

  // #19: 5 bits across 4 lanes renders 4 distinct non-empty rows, and lanes > bits is rejected
  const fiveFour = await render({ mode: 'bitfield', bits: 5, lanes: 4, fields: [{ bits: '4:0', name: 'ALL' }] });
  assert.equal(fiveFour.ok, true, JSON.stringify(fiveFour.errors));
  const fieldRects = [...fiveFour.svg.matchAll(/class="hwdiagram-field"/g)];
  assert.equal(fieldRects.length, 4, '5 bits across 4 lanes must render 4 rows');
  assert.equal(validate({ mode: 'bitfield', bits: 4, lanes: 5, fields: [{ bits: '3:0', name: 'ALL' }] }).ok, false);

  // Round-14 #2: huge register name (10,000 '&' chars) with 256 1-bit fields stays compact (<250KB SVG) and emits unique IDs
  const hugeRegFields = Array.from({ length: 256 }, (_, i) => ({ bits: String(i), name: `b${i}` }));
  const rHugeReg = await render({
    mode: 'bitfield',
    bits: 256,
    lanes: 8,
    registers: [{ name: '&'.repeat(10000), label: 'R', fields: hugeRegFields }],
  });
  assert.equal(rHugeReg.ok, true, JSON.stringify(rHugeReg.errors));
  assert.ok(rHugeReg.svg.length < 250 * 1024, `huge register name must not amplify across 256 fields (<250KB), got ${(rHugeReg.svg.length / 1024).toFixed(0)}KB`);
  const hugeIds = [...rHugeReg.svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(hugeIds).size, hugeIds.length, 'bounded field IDs must remain unique');

  // Round-15: multi-register legend prints each register name/label only once (no 256x amplification for huge name or huge label)
  for (const regDef of [
    { name: '&'.repeat(10000), fields: hugeRegFields },
    { name: 'R0', label: '&'.repeat(10000), fields: hugeRegFields },
  ]) {
    const rLeg = await render({
      mode: 'bitfield',
      bits: 256,
      lanes: 8,
      legend: true,
      registers: [regDef, { name: 'R1', fields: [{ bits: '255:0', name: 'ALL' }] }],
    });
    assert.equal(rLeg.ok, true, JSON.stringify(rLeg.errors));
    assert.ok(rLeg.svg.length < 400 * 1024, `multi-register legend must not repeat huge reg name/label (<400KB), got ${(rLeg.svg.length / 1024).toFixed(0)}KB`);
  }

  // Round-16 #1: huge mapping-form register key (10k and 30k chars) with 250 invalid fields keeps serialized diagnostics small (<100KB)
  for (const keyLen of [10000, 30000]) {
    const vDiag = validate({
      mode: 'bitfield',
      registers: { ['R'.repeat(keyLen)]: { fields: Array.from({ length: 250 }, () => ({ bits: 'bad' })) } },
    });
    assert.equal(vDiag.ok, false);
    assert.equal(vDiag.errors.length, 250);
    const bytes = JSON.stringify(vDiag).length;
    assert.ok(bytes < 100 * 1024, `diagnostics for ${keyLen}-char key must stay bounded (<100KB), got ${bytes} bytes`);
  }

  // Round-16 #2: 256-bit field across 16 lanes with 1,000 attr entries does not repeat across lanes or go quadratic in metrics
  const tAttr = Date.now();
  const rAttr = await render({
    mode: 'bitfield',
    bits: 256,
    lanes: 16,
    fields: [{ bits: '255:0', name: 'BIG', attr: Array.from({ length: 1000 }, (_, i) => `a${i}`) }],
  });
  const dtAttr = Date.now() - tAttr;
  assert.equal(rAttr.ok, true, JSON.stringify(rAttr.errors));
  assert.equal(rAttr.metrics.labelCollisions, 0);
  assert.ok(dtAttr < 500, `16-lane 1,000-attr bitfield render + metrics must be fast (<500ms), took ${dtAttr}ms`);
  assert.equal((rAttr.svg.match(/>a999</g) || []).length, 1, 'split-field attr must be rendered once, not repeated on all 16 lanes');

  // Round-16 #2b: 2D interval-tree sweep in labelCollisions matches brute-force exactly and stays linear on 2,000 stacked labels
  const rng = (() => { let s = 0x12345678; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x100000000; }; })();
  const randLabels = Array.from({ length: 120 }, () => {
    const x0 = rng() * 200, y0 = rng() * 200;
    return { x0, y0, x1: x0 + 5 + rng() * 35, y1: y0 + 5 + rng() * 25 };
  });
  const randBoxes = Array.from({ length: 60 }, () => {
    const x0 = rng() * 200, y0 = rng() * 200;
    return { x0, y0, x1: x0 + 10 + rng() * 40, y1: y0 + 10 + rng() * 40 };
  });
  let brute = 0;
  for (let i = 0; i < randLabels.length; i++) {
    for (let j = i + 1; j < randLabels.length; j++) if (overlap(randLabels[i], randLabels[j])) brute++;
    for (let j = 0; j < randBoxes.length; j++) if (overlap(randLabels[i], randBoxes[j])) brute++;
  }
  assert.equal(labelCollisions(randLabels, randBoxes), brute, '2D interval-tree labelCollisions must match brute-force exactly');
  const stacked = Array.from({ length: 2000 }, (_, i) => ({ x0: 10, x1: 60, y0: i * 12, y1: i * 12 + 10 }));
  const tSweep = Date.now();
  assert.equal(labelCollisions(stacked, []), 0);
  assert.ok(Date.now() - tSweep < 150, '2,000 vertically stacked labels must sweep in O(n log n)');

  // Round-19 #3: 2,000 duplicate register names assign unique IDs in O(1) amortized time (<500ms)
  const tDupRegs = Date.now();
  const rDupRegs = await render({
    mode: 'bitfield',
    bits: 8,
    registers: Array.from({ length: 2000 }, () => ({ name: 'DUP', fields: [{ bits: '7:0', name: 'X' }] })),
  }, { metrics: false });
  const dtDupRegs = Date.now() - tDupRegs;
  assert.equal(rDupRegs.ok, true, JSON.stringify(rDupRegs.errors));
  assert.ok(dtDupRegs < 500, `2,000 duplicate register names must lay out linearly (<500ms), took ${dtDupRegs}ms`);
  assert.ok(rDupRegs.svg.includes('-register-DUP-2000"'));
});
