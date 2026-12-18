import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromWavedrom, render, validate } from '../src/index.mjs';
import { run } from '../src/cli.mjs';
import { handleRequest } from '../src/mcp.mjs';

const WD_TIMING = {
  head: { text: 'AXI-Lite Write Burst', tick: 0 },
  foot: { text: 'Imported from WaveDrom' },
  signal: [
    { name: 'aclk', wave: 'p.......', node: '..a.....' },
    ['Address',
      { name: 'awvalid', wave: '01..0...', node: '.b......' },
      { name: 'awaddr', wave: 'x4..x...', data: ['0x1004'] },
    ],
    {},
    ['Data',
      { name: 'wdata', wave: 'x.5.2.x.', data: ['DATA0', 'DATA1'], node: '..c...d.' },
      { name: 'bvalid', wave: '0....10.', node: '.....e..' },
    ],
  ],
  edge: [
    'a~>c launch',
    'b<->e latency',
  ],
};

const WD_BITFIELD = {
  head: { text: 'RISC-V R-Type Instruction' },
  reg: [
    { bits: 7, name: 'opcode', type: 2, attr: '0110011' },
    { bits: 5, name: 'rd', type: 3 },
    { bits: 3, name: 'funct3', type: 4 },
    { bits: 5, name: 'rs1', type: 3 },
    { bits: 5, name: 'rs2', type: 3 },
    { bits: 7, name: 'funct7', type: 5 },
  ],
  config: { bits: 32, lanes: 1 },
};

test('wavedrom: timing JSON with clocks, colored buses, groups, ticks, arrows, and spans renders cleanly', async () => {
  const { spec, warnings } = fromWavedrom(WD_TIMING, { period: '20ns' });
  assert.deepEqual(warnings, []);
  assert.equal(spec.mode, 'timing');
  assert.equal(spec.title, 'AXI-Lite Write Burst');
  assert.equal(spec.caption, 'Imported from WaveDrom');
  assert.equal(spec.time.ticks, 'cycles');
  assert.equal(spec.time.grid, 'aclk');
  assert.equal(spec.signals.aclk.period, '20ns');
  assert.ok(spec.groups.Address);
  assert.ok(spec.groups.Data);
  assert.equal(spec.arrows.length, 1);
  assert.equal(spec.arrows[0].label, 'launch');
  assert.equal(spec.arrows[0].dash, '4 3');
  assert.equal(spec.spans.length, 1);
  assert.equal(spec.spans[0].label, 'latency');

  const v = validate(spec);
  assert.equal(v.ok, true, JSON.stringify(v));
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.match(r.svg, /AXI-Lite Write Burst/);
  assert.match(r.svg, /0x1004/);
  assert.match(r.svg, /DATA0/);
  assert.match(r.svg, /launch/);
  assert.match(r.svg, /latency/);
});

test('wavedrom: inverted clock, phase, period multiplier, and JsonML head text', async () => {
  const wd = {
    head: { text: ['tspan', { class: 'h1' }, 'Dual ', ['tspan', 'Clock']] },
    signal: [
      { name: 'clk_n', wave: 'n.....', period: 2, phase: 0.5 },
      { name: 'sig', wave: '01|z0x' },
    ],
  };
  const { spec, warnings } = fromWavedrom(wd);
  assert.equal(spec.title, 'Dual Clock');
  assert.equal(spec.signals.clk_n.invert, true);
  assert.equal(spec.signals.clk_n.period, '20ns');
  assert.equal(spec.signals.clk_n.phase, -0.5);
  assert.ok(warnings.some((w) => w.includes("gap '|'")));
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('wavedrom: bitfield JSON (reg:) converts LSB-first fields with types, reserved gaps, and lanes', async () => {
  const { spec, warnings } = fromWavedrom(WD_BITFIELD);
  assert.deepEqual(warnings, []);
  assert.equal(spec.mode, 'bitfield');
  assert.equal(spec.order, 'lsb');
  assert.equal(spec.bits, 32);
  assert.equal(spec.fields.length, 6);
  assert.equal(spec.fields[0].name, 'opcode');
  assert.equal(spec.fields[0].type, 'op');

  const v = validate(spec);
  assert.equal(v.ok, true, JSON.stringify(v));
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.match(r.svg, /RISC-V R-Type Instruction/);
  assert.match(r.svg, /opcode/);
  assert.match(r.svg, /funct7/);
});

test('wavedrom: CLI import auto-detects WaveDrom timing and bitfield JSON', async () => {
  const mk = (files) => {
    const o = { out: '', err: '' };
    return {
      o,
      deps: {
        stdin: async () => files['-'] ?? '',
        stdout: { write: (s) => (o.out += s) },
        stderr: { write: (s) => (o.err += s) },
        readFile: (p) => files[p],
        writeFile() {},
      },
    };
  };

  let h = mk({ 'wave.json': JSON.stringify(WD_TIMING) });
  assert.equal(await run(['import', 'wave.json', '--period', '10ns'], h.deps), 0, h.o.err);
  assert.match(h.o.out, /mode: timing/);
  assert.match(h.o.out, /aclk:/);

  h = mk({ '-': JSON.stringify(WD_BITFIELD) });
  assert.equal(await run(['import', '-', '--json'], h.deps), 0, h.o.err);
  const res = JSON.parse(h.o.out);
  assert.equal(res.ok, true);
  assert.equal(res.spec.mode, 'bitfield');
});

test('wavedrom: MCP hwdiagram_import accepts wavedrom payload', async () => {
  const res = await handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'hwdiagram_import', arguments: { wavedrom: WD_TIMING, period: '10ns' } },
  });
  const payload = JSON.parse(res.result.content[0].text);
  assert.equal(payload.ok, true);
  assert.equal(payload.spec.mode, 'timing');
  assert.equal(payload.errors.length, 0);
});
