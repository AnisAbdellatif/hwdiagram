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
  assert.equal(spec.signals.clk_n.phase, 0.5);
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

test('wavedrom: review regressions — extreme phases, mixed clock continuations, bus boundaries/colons, arrow direction & change index', async () => {
  // #2: extreme finite phase on periodic clock normalizes cleanly and renders without hanging
  const rPhase = fromWavedrom({ signal: [{ name: 'clk', wave: 'p....', phase: 1e20 }] });
  const rendPhase = await render(rPhase.spec);
  assert.equal(rendPhase.ok, true, JSON.stringify(rendPhase.errors));
  const rNegPhase = fromWavedrom({ signal: [{ name: 'clk', wave: 'p....', phase: -1e20 }] });
  const rendNegPhase = await render(rNegPhase.spec);
  assert.equal(rendNegPhase.ok, true, JSON.stringify(rendNegPhase.errors));
  assert.throws(() => fromWavedrom({ signal: [{ name: 'd', wave: '01', phase: -1e20 }] }), /phase/i);

  // #4: sub-ns precision preserved (e.g. 0.001ns = 1ps base period)
  const rSub = fromWavedrom({ signal: [{ name: 'p', wave: '010' }] }, { period: '1ps' });
  const rendSub = await render(rSub.spec);
  assert.equal(rendSub.ok, true, JSON.stringify(rendSub.errors));
  assert.equal(rendSub.model.timing.signals[0].segments.length, 3);

  // #7: mixed clock sequences repeat clock cycles across '.' and '|' continuations
  const rMix = fromWavedrom({
    signal: [
      { name: 'burst', wave: '0p..0' },
      { name: 'gapped', wave: 'p.|.' },
    ],
  });
  const rendMix = await render(rMix.spec);
  assert.equal(rendMix.ok, true, JSON.stringify(rendMix.errors));
  const burstSegs = rendMix.model.timing.signals[0].segments;
  // 0 [0..10], 1 [10..15], 0 [15..20], 1 [20..25], 0 [25..30], 1 [30..35], 0 [35..50] -> 3 high pulses
  assert.equal(burstSegs.filter((s) => s.state === '1').length, 3);
  const gapSegs = rendMix.model.timing.signals[1].segments;
  // p at 0, . at 10, | at 20, . at 30 -> 4 high pulses
  assert.equal(gapSegs.filter((s) => s.state === '1').length, 4);

  // #8: unnamed consecutive buses '====' keep 4 distinct boundaries, and bus label containing ':' parses cleanly
  const rBus = fromWavedrom({
    signal: [
      { name: 'raw', wave: '====' },
      { name: 'colon', wave: '==', data: ['a:b', 'c:d'] },
    ],
  });
  const rendBus = await render(rBus.spec);
  assert.equal(rendBus.ok, true, JSON.stringify(rendBus.errors));
  assert.equal(rendBus.model.timing.signals[0].segments.length, 4);
  assert.deepEqual(
    rendBus.model.timing.signals[1].segments.map((s) => s.label),
    ['a:b', 'c:d'],
  );

  // #9: arrow direction for 'a<-b', delayed change index with negative phase, and warning on constant-signal edge
  const rArr = fromWavedrom({
    signal: [
      { name: 'a', wave: '0.1.', node: '..a.' },
      { name: 'b', wave: '0..1', node: '...b' },
      { name: 'd', wave: '0.1', phase: -1, node: '..c' },
      { name: 'const0', wave: '0...', node: '.x..' },
    ],
    edge: ['a<-b rev', 'a->c delayed', 'x->b const_edge'],
  });
  assert.ok(rArr.warnings.some((w) => w.includes('constant signal')));
  const revArrow = rArr.spec.arrows.find((a) => a.label === 'rev');
  assert.ok(revArrow && revArrow.from.startsWith('b.') && revArrow.to.startsWith('a.'), JSON.stringify(revArrow));
  const rendArr = await render(rArr.spec);
  assert.equal(rendArr.ok, true, JSON.stringify(rendArr.errors));

  // M3: bounded aggregated warnings even with a 2048-char signal name and 128 unrecognized tokens
  const longName = 'S'.repeat(2048);
  const rWarn = fromWavedrom({ signal: [{ name: longName, wave: '?'.repeat(128) }] });
  assert.equal(rWarn.warnings.length, 1);
  assert.ok(JSON.stringify(rWarn.warnings).length < 300, `warnings should be bounded, got ${JSON.stringify(rWarn.warnings).length} chars`);

  // Sub-0.1ps arrow offset is preserved (not dropped by 1e-4ns threshold)
  const rSubArr = fromWavedrom({
    signal: [
      { name: 'a', wave: '01.', node: 'a..' },
      { name: 'b', wave: '0.1', node: '..b' },
    ],
    edge: ['a->b tiny'],
  }, { period: '0.05ps' });
  const rendSubArr = await render(rSubArr.spec);
  assert.equal(rendSubArr.ok, true, JSON.stringify(rendSubArr.errors));
  const ar = rendSubArr.model.timing.arrows[0];
  assert.ok(Math.abs(ar.t0 - 0) < 1e-9 && Math.abs(ar.t1 - 1e-4) < 1e-9, `expected arrow 0 -> 1e-4ns, got ${ar.t0} -> ${ar.t1}`);

  // Round-3 WaveDrom output amplification: 2048-char signal name + 128 repeated edges stay strictly bounded
  const rAmp = fromWavedrom({
    signal: [
      { name: longName, wave: '01.', node: '.a.' },
      { name: `${longName}_b`, wave: '0.1', node: '..b' },
    ],
    edge: Array.from({ length: 128 }, () => 'a->b'),
  });
  assert.equal(rAmp.spec.arrows.length, 1);
  assert.ok(JSON.stringify(rAmp.spec).length < 10000, `amplified spec too large: ${JSON.stringify(rAmp.spec).length} bytes`);
  const rAmpDistinct = fromWavedrom({
    signal: [
      { name: longName, wave: '01.', node: '.a.' },
      { name: `${longName}_b`, wave: '0.1', node: '..b' },
    ],
    edge: Array.from({ length: 128 }, (_, i) => `a->b e${i}`),
  });
  assert.ok(JSON.stringify(rAmpDistinct.spec).length < 30000, `distinct-edge spec too large: ${JSON.stringify(rAmpDistinct.spec).length} bytes`);

  // Round-7 #1: 2000-cycle WaveDrom clock with period '1.001ns' (2002/1.001 = 2000.0000000000002) must NOT trigger dense-clock
  const r2000 = fromWavedrom({ signal: [{ name: 'clk', wave: `p${'.'.repeat(1999)}` }] }, { period: '1.001ns' });
  const rend2000 = await render(r2000.spec);
  assert.equal(rend2000.ok, true, JSON.stringify(rend2000.errors));
  assert.equal(rend2000.warnings.some((w) => w.code === 'dense-clock'), false, JSON.stringify(rend2000.warnings));
  assert.equal(rend2000.warnings.some((w) => w.code === 'dense-grid'), false, JSON.stringify(rend2000.warnings));
  assert.equal(rend2000.model.timing.signals[0].segments.length, 4000);

  // Round-7 #2: 4000 unnamed + 4000 duplicate-named signals run in linear time (<500ms)
  const tLinear = Date.now();
  const rUnnamed = fromWavedrom({ signal: Array.from({ length: 4000 }, () => ({ wave: '01' })) });
  const rDupNames = fromWavedrom({ signal: Array.from({ length: 4000 }, () => ({ name: 'clk', wave: '01' })) });
  const dtLinear = Date.now() - tLinear;
  assert.equal(Object.keys(rUnnamed.spec.signals).length, 4000);
  assert.equal(Object.keys(rDupNames.spec.signals).length, 4000);
  assert.ok(dtLinear < 500, `unnamed/duplicate signal allocation must be linear (<500ms), took ${dtLinear}ms`);

  // Round-8 #2 & Round-9 #1: malformed 16,000-digit and 32,000-space period options reject in linear time (<50ms)
  const tBadPeriod = Date.now();
  assert.throws(() => fromWavedrom({ signal: [{ name: 's', wave: '01' }] }, { period: `${'1'.repeat(16000)}!` }), /invalid period/i);
  assert.throws(() => fromWavedrom({ signal: [{ name: 's', wave: '01' }] }, { period: `1${' '.repeat(32000)}!` }), /invalid period/i);
  assert.ok(Date.now() - tBadPeriod < 50, 'malformed period option must not backtrack quadratically');

  // Round-17 #2: diagram-wide aggregate clock-segment budget prevents 50 x 2000-cycle clocks from materializing 200k segments
  const rManyClk = fromWavedrom({
    signal: [
      { wave: '0', period: 2000 },
      ...Array.from({ length: 50 }, () => ({ wave: 'p' })),
    ],
  });
  const rendManyClk = await render(rManyClk.spec);
  assert.equal(rendManyClk.ok, true, JSON.stringify(rendManyClk.errors));
  assert.ok(rendManyClk.warnings.some((w) => w.code === 'dense-clock'), '50 x 2000-cycle clocks must trigger aggregate dense-clock budget');
  const totalSegs = rendManyClk.model.timing.signals.reduce((n, s) => n + s.segments.length, 0);
  assert.ok(totalSegs <= 17000, `aggregate clock segments must stay capped (<=17000), got ${totalSegs}`);

  // Round-20 #2: multiline WaveDrom edge label with 16,000 spaces does not backtrack quadratically (<100ms)
  const tEdgeWs = Date.now();
  const rEdgeWs = fromWavedrom({
    signal: [
      { name: 'a', wave: '01.', node: '.a.' },
      { name: 'b', wave: '0.1', node: '..b' },
    ],
    edge: [`a->b${' '.repeat(16000)}x\ny`],
  });
  const dtEdgeWs = Date.now() - tEdgeWs;
  assert.ok(dtEdgeWs < 100, `multiline edge label with 16k spaces must not backtrack (<100ms), took ${dtEdgeWs}ms`);
  assert.equal(rEdgeWs.spec.arrows.length, 1);
});
