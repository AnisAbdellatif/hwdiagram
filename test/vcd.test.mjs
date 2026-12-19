import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromVcd, validate, render } from '../src/index.mjs';
import { run } from '../src/cli.mjs';
import { handleRequest } from '../src/mcp.mjs';

const SAMPLE_VCD = `$date
  2026-01-01
$end
$version
  hwdiagram test bench
$end
$timescale 1ns $end
$scope module tb $end
  $var wire 1 ! clk $end
  $var wire 1 " rst_n $end
  $scope module dut $end
    $var wire 1 # valid $end
    $var wire 8 $ data [7:0] $end
    $var wire 4 % nibble [3:0] $end
  $end
$upscope $end
$upscope $end
$enddefinitions $end
$dumpvars
0!
0"
0#
bxxxxxxxx $
bzzzz %
$end
#50
1!
#100
0!
1"
#150
1!
1#
b10100101 $
b0011 %
#200
0!
#250
1!
b00111100 $
b1100 %
#300
0!
#350
1!
0#
bzzzzzzzz $
#400
0!
`;

test('vcd: parses timescale, scopes, periodic clock detection, scalars, and vectors into valid renderable timing spec', async () => {
  const { spec, warnings } = fromVcd(SAMPLE_VCD, { title: 'Sim Wave' });
  assert.deepEqual(warnings, []);
  assert.equal(spec.mode, 'timing');
  assert.equal(spec.title, 'Sim Wave');
  // Periodic 100ns clock (10 MHz) auto-detected and assigned to time.grid
  assert.equal(spec.signals.clk.freq, '10MHz');
  assert.equal(spec.time.grid, 'clk');
  assert.equal(spec.signals.data.init, 'x');
  assert.equal(spec.signals.data.sub, '8b');
  assert.ok(spec.signals.data.at.some((s) => s.includes('=0xA5')));
  assert.ok(spec.signals.data.at.some((s) => s.includes('=0x3C')));
  assert.ok(spec.signals.data.at.some((s) => s.endsWith(': z')));
  assert.equal(spec.signals.nibble.init, 'z');

  const v = validate(spec);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.ok(r.svg.includes('0xA5'));
  assert.ok(r.svg.includes('0x3C'));
  assert.equal(r.metrics.labelCollisions, 0);
});

test('vcd: supports window slicing (--from/--to), pre-window init state, signal selection globs, and radices', () => {
  const { spec } = fromVcd(SAMPLE_VCD, {
    signals: 'clk,tb.dut.*',
    from: '160ns',
    to: '360ns',
    radix: 'dec',
    detectClocks: false,
  });
  assert.deepEqual(Object.keys(spec.signals), ['clk', 'valid', 'data', 'nibble']);
  assert.equal(spec.time.start, '160ns');
  assert.equal(spec.time.duration, '200ns');
  // At t=160ns: clk=1, valid=1, data=0xA5=165, nibble=3
  assert.equal(spec.signals.clk.init, 1);
  assert.equal(spec.signals.valid.init, 1);
  assert.equal(spec.signals.data.init, '=165');
  assert.equal(spec.signals.nibble.init, '=3');
  // At t=250ns (90ns after start): data=0x3C=60
  assert.ok(spec.signals.data.at.includes('90ns: =60'));
});

test('vcd: CLI import auto-detects VCD from stdin and .vcd path with flags', async () => {
  let out = '', err = '';
  const code = await run(['import', '-', '--signals', 'clk,data', '--radix', 'hex'], {
    stdin: async () => SAMPLE_VCD,
    stdout: { write: (s) => { out += s; return true; } },
    stderr: { write: (s) => { err += s; return true; } },
  });
  assert.equal(code, 0, err);
  assert.ok(out.includes('mode: timing'));
  assert.ok(out.includes('0xA5'));
  assert.equal(validate(out).ok, true);
});

test('vcd: MCP hwdiagram_import accepts vcd payload and returns validated timing spec', async () => {
  const res = await handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'hwdiagram_import', arguments: { vcd: SAMPLE_VCD, signals: 'clk,rst_n,data' } },
  });
  assert.equal(res.error, undefined);
  assert.equal(res.result.isError, undefined);
  const body = JSON.parse(res.result.content[0].text);
  assert.equal(body.ok, true);
  assert.equal(body.spec.mode, 'timing');
  assert.deepEqual(Object.keys(body.spec.signals), ['clk', 'rst_n', 'data']);
});

test('vcd: handles inline $dumpvars, multi-token lines, tabs, and 1-bit unpacked array elements', async () => {
  const realVcd = `
$timescale 1ns $end
$scope module top $end
$var wire 1 ! bus [0] $end
$var wire 1 " bus [1] $end
$var wire 8 # val [7:0] $end
$upscope $end
$enddefinitions $end
#0 $dumpvars 0! 1" b00001111\t# $end
$comment ignore 1! inside comment $end
#25 1! 0" b10100101 #
#50 0!
`;
  const { spec } = fromVcd(realVcd, { detectClocks: false });
  assert.deepEqual(Object.keys(spec.signals), ['bus_0', 'bus_1', 'val']);
  assert.equal(spec.signals.bus_0.init, 0);
  assert.equal(spec.signals.bus_1.init, 1);
  assert.equal(spec.signals.val.init, '=0x0F');
  assert.ok(spec.signals.val.at.includes('25ns: =0xA5'));
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('vcd: review regressions — bounds, initial interval, precision, late window, clock detection, globs, identity, header', async () => {
  // #1: reject huge vector width before allocation
  const hugeWidth = `$timescale 1ns $end\n$var wire 99999999 ! big $end\n$enddefinitions $end\n#0 b0 !\n`;
  assert.throws(() => fromVcd(hugeWidth), /exceeds maximum/i);

  // #3: preserve initial [0, 5] interval when $dumpvars appears before first #timestamp
  const dumpOnly = `$timescale 1ns $end\n$var wire 1 ! s $end\n$enddefinitions $end\n$dumpvars 0! $end\n#5 1!\n#10\n`;
  const r3 = fromVcd(dumpOnly, { detectClocks: false });
  assert.equal(r3.spec.time.start, undefined);
  assert.equal(r3.spec.time.duration, '10ns');
  assert.equal(r3.spec.signals.s.init, 0);
  assert.deepEqual(r3.spec.signals.s.at, ['5ns: 1']);
  const rend3 = await render(r3.spec);
  assert.equal(rend3.ok, true, JSON.stringify(rend3.errors));
  assert.deepEqual(
    rend3.model.timing.signals[0].segments.map((s) => [s.t0, s.t1, s.state]),
    [[0, 5, '0'], [5, 10, '1']],
  );

  // #4: 1ps changes inside a 1us trace must not round away to 0us
  const psVcd = `$timescale 1ps $end\n$var wire 1 ! p $end\n$enddefinitions $end\n#0 0!\n#100 1!\n#300 0!\n#1000000\n`;
  const r4 = fromVcd(psVcd, { detectClocks: false });
  assert.equal(r4.spec.signals.p.at.length, 2);
  assert.notEqual(r4.spec.signals.p.at[0], r4.spec.signals.p.at[1]);
  const rend4 = await render(r4.spec);
  assert.equal(rend4.ok, true, JSON.stringify(rend4.errors));
  const segs4 = rend4.model.timing.signals[0].segments;
  assert.equal(segs4.length, 3);
  assert.ok(Math.abs(segs4[1].t0 - 0.1) < 1e-6 && Math.abs(segs4[1].t1 - 0.3) < 1e-6 && segs4[1].state === '1');

  // #5: late-window import past default maxEvents (5000) preserves latest pre-window state and in-window transitions
  const lines = ['$timescale 1ns $end', '$var wire 1 ! a $end', '$enddefinitions $end', '#0 0!'];
  for (let i = 1; i <= 5050; i++) lines.push(`#${i} ${i % 2}!`);
  lines.push('#5100 1!', '#5120 0!', '#5150');
  const r5 = fromVcd(lines.join('\n'), { from: '5090ns', to: '5150ns', detectClocks: false });
  assert.equal(r5.spec.signals.a.init, 0);
  assert.deepEqual(r5.spec.signals.a.at, ['10ns: 1', '30ns: 0']);
  assert.equal(r5.warnings.some((w) => w.includes('truncated')), false);

  // #6: clock that stops before window end must NOT be turned into a periodic clock
  const stoppedClk = `$timescale 1ns $end\n$var wire 1 ! c $end\n$enddefinitions $end\n#0 0!\n#5 1!\n#10 0!\n#15 1!\n#20 0!\n#30\n`;
  const r6a = fromVcd(stoppedClk);
  assert.equal(r6a.spec.signals.c.freq, undefined);
  assert.equal(r6a.spec.signals.c.period, undefined);
  const rend6a = await render(r6a.spec);
  assert.equal(rend6a.model.timing.signals[0].segments.at(-1).t0, 20);
  assert.equal(rend6a.model.timing.signals[0].segments.at(-1).t1, 30);
  assert.equal(rend6a.model.timing.signals[0].segments.at(-1).state, '0');

  // #6: 600ns period (non-terminating 1.666...MHz) preserves exact period without drift
  const clk600 = `$timescale 1ns $end\n$var wire 1 ! c $end\n$enddefinitions $end\n#0 0!\n#300 1!\n#600 0!\n#900 1!\n#1200 0!\n#1500 1!\n#1800 0!\n`;
  const r6b = fromVcd(clk600);
  assert.equal(r6b.spec.signals.c.freq, undefined);
  assert.equal(r6b.spec.signals.c.period, '0.6us');
  const rend6b = await render(r6b.spec);
  assert.equal(rend6b.ok, true, JSON.stringify(rend6b.errors));
  assert.deepEqual(
    rend6b.model.timing.signals[0].segments.map((s) => [Math.round(s.t0), Math.round(s.t1), s.state]),
    [[0, 300, '0'], [300, 600, '1'], [600, 900, '0'], [900, 1200, '1'], [1200, 1500, '0'], [1500, 1800, '1']],
  );

  // #10: signals: "*" still enforces maxSignals, and pathological glob does not stall
  const manyLines = ['$timescale 1ns $end'];
  for (let i = 0; i < 35; i++) manyLines.push(`$var wire 1 s${i} aaaaaaaaaaaaaaaaaaaaaaaaaaaa_${i} $end`);
  manyLines.push('$enddefinitions $end', '#0 0s0', '#10 1s0');
  const t0 = Date.now();
  const r10 = fromVcd(manyLines.join('\n'), { signals: '*' });
  assert.equal(Object.keys(r10.spec.signals).length, 32);
  assert.ok(r10.warnings.some((w) => w.includes('keeping first 32')));
  assert.throws(() => fromVcd(manyLines.join('\n'), { signals: 'a*a*a*a*a*a*a*b' }), /none of the requested signals/);
  assert.ok(Date.now() - t0 < 500, 'glob matching must remain linear/bounded');

  // #13: distinct declarations a_0 and a [0] do not collide during deduplication
  const collVcd = `$timescale 1ns $end\n$var wire 1 ! a_0 $end\n$var wire 1 " a [0] $end\n$enddefinitions $end\n#0 0! 1"\n#10 1! 0"\n`;
  const r13 = fromVcd(collVcd, { detectClocks: false });
  assert.equal(Object.keys(r13.spec.signals).length, 2);

  // #14: missing $end after $enddefinitions is rejected (even when $dumpvars ... $end follows)
  const badHdr = `$timescale 1ns $end\n$var wire 1 ! a $end\n$enddefinitions\n#0 0!\n`;
  assert.throws(() => fromVcd(badHdr), /\$enddefinitions/);
  const badHdrDump = `$timescale 1ns $end\n$var wire 1 ! a $end\n$enddefinitions\n$dumpvars 0! $end\n#10 1!\n`;
  assert.throws(() => fromVcd(badHdrDump), /\$enddefinitions/);

  // B1: 5-event clock with huge idle tail must not allocate expected-edge arrays or hang
  const tB1 = Date.now();
  const hugeIdle = `$timescale 1ns $end\n$var wire 1 ! c $end\n$enddefinitions $end\n#0 0!\n#5 1!\n#10 0!\n#15 1!\n#20 0!\n#1000000000000\n`;
  const rB1 = fromVcd(hugeIdle);
  assert.ok(Date.now() - tB1 < 500, 'clock detection with huge idle tail must be O(observed)');
  assert.equal(rB1.spec.signals.c.freq, undefined);
  assert.equal(rB1.spec.signals.c.period, undefined);

  // M1a: edges at 200, 700, 1200, 1700 ns ending at 2205 ns must NOT invent a rising edge at 2200 ns
  const m1a = `$timescale 1ns $end\n$var wire 1 ! c $end\n$enddefinitions $end\n#0 0!\n#200 1!\n#700 0!\n#1200 1!\n#1700 0!\n#2205\n`;
  const rM1a = fromVcd(m1a);
  const rendM1a = await render(rM1a.spec);
  assert.equal(rendM1a.ok, true, JSON.stringify(rendM1a.errors));
  assert.deepEqual(
    rendM1a.model.timing.signals[0].segments.map((s) => [Math.round(s.t0), Math.round(s.t1), s.state]),
    [[0, 200, '0'], [200, 700, '1'], [700, 1200, '0'], [1200, 1700, '1'], [1700, 2205, '0']],
  );

  // M1b: duty 0.509 (200, 709, 1200, 1709 ns) must preserve falling edges at 709 and 1709 ns
  const m1b = `$timescale 1ns $end\n$var wire 1 ! c $end\n$enddefinitions $end\n#0 0!\n#200 1!\n#709 0!\n#1200 1!\n#1709 0!\n#2000\n`;
  const rM1b = fromVcd(m1b);
  const rendM1b = await render(rM1b.spec);
  assert.equal(rendM1b.ok, true, JSON.stringify(rendM1b.errors));
  assert.deepEqual(
    rendM1b.model.timing.signals[0].segments.map((s) => [Math.round(s.t0), Math.round(s.t1), s.state]),
    [[0, 200, '0'], [200, 709, '1'], [709, 1200, '0'], [1200, 1709, '1'], [1709, 2000, '0']],
  );

  // M2a: 1ps transitions inside a 1s trace keep distinct timestamps
  const m2a = `$timescale 1ps $end\n$var wire 1 ! s $end\n$enddefinitions $end\n#0 0!\n#1000000000 1!\n#1000000001 0!\n#1000000000000\n`;
  const rM2a = fromVcd(m2a, { detectClocks: false });
  const ts2a = rM2a.spec.signals.s.at.map((e) => e.split(':')[0]);
  assert.notEqual(ts2a[0], ts2a[1], '1ps-separated timestamps in a 1s trace must remain distinct');
  const rendM2a = await render(rM2a.spec);
  assert.equal(rendM2a.ok, true, JSON.stringify(rendM2a.errors));
  assert.equal(rendM2a.model.timing.signals[0].segments.length, 3);

  // M2b: 1fs trace preserves 1fs pulse during rendering
  const m2b = `$timescale 1fs $end\n$var wire 1 ! s $end\n$enddefinitions $end\n#0 0!\n#1 1!\n#2 0!\n#5\n`;
  const rM2b = fromVcd(m2b, { detectClocks: false });
  const rendM2b = await render(rM2b.spec);
  assert.equal(rendM2b.ok, true, JSON.stringify(rendM2b.errors));
  assert.equal(rendM2b.model.timing.signals[0].segments.length, 3);

  // M4: non-overlapping --from / --to windows throw instead of fabricating [100, 200]
  assert.throws(() => fromVcd(`$timescale 1ns $end\n$var wire 1 ! s $end\n$enddefinitions $end\n#100 0!\n#200 1!\n`, { to: '50ns' }), /does not overlap/i);
  assert.throws(() => fromVcd(`$timescale 1ns $end\n$var wire 1 ! s $end\n$enddefinitions $end\n#0 0!\n#60 1!\n`, { from: '100ns' }), /does not overlap/i);

  // Filtered $dumpvars containing only unselected signals still establishes time zero
  const filtDump = `$timescale 1ns $end\n$var wire 1 ! u $end\n$var wire 1 " s $end\n$enddefinitions $end\n$dumpvars 0! $end\n#5 1"\n#10\n`;
  const rFilt = fromVcd(filtDump, { signals: 's', detectClocks: false });
  assert.equal(rFilt.spec.time.start, undefined);
  assert.equal(rFilt.spec.time.duration, '10ns');
  assert.deepEqual(rFilt.spec.signals.s.at, ['5ns: 1']);

  // Round-3 M1: tiny phase offset (5ps in 100ns period, ending at 200.003ns) must NOT snap to 0 or invent a 200ns edge
  const tinyPhase = `$timescale 1ps $end\n$var wire 1 ! c $end\n$enddefinitions $end\n#0 0!\n#5 1!\n#50005 0!\n#100005 1!\n#150005 0!\n#200003\n`;
  const rTP = fromVcd(tinyPhase);
  const rendTP = await render(rTP.spec);
  assert.equal(rendTP.ok, true, JSON.stringify(rendTP.errors));
  const segsTP = rendTP.model.timing.signals[0].segments;
  assert.equal(segsTP.length, 5, `expected 5 segments without invented 200ns edge, got ${JSON.stringify(segsTP)}`);
  assert.equal(segsTP[0].state, '0');
  assert.ok(Math.abs(segsTP[0].t1 - 0.005) < 1e-6);
  assert.equal(segsTP.at(-1).state, '0');
  assert.ok(Math.abs(segsTP.at(-1).t0 - 150.005) < 1e-6 && Math.abs(segsTP.at(-1).t1 - 200.003) < 1e-6);

  // Round-3 M2: 1fs pulse at ticks 1..2 inside a 1us trace produces 0 warnings and preserves the 3 segments
  const fsInUs = `$timescale 1fs $end\n$var wire 1 ! p $end\n$enddefinitions $end\n#0 0!\n#1 1!\n#2 0!\n#1000000000\n`;
  const rFsUs = fromVcd(fsInUs, { detectClocks: false });
  const rendFsUs = await render(rFsUs.spec);
  assert.equal(rendFsUs.ok, true, JSON.stringify(rendFsUs.errors));
  assert.deepEqual(rendFsUs.warnings, []);
  assert.equal(rendFsUs.model.timing.signals[0].segments.length, 3);

  // Round-3 VCD header memory amplification: 16KB scope with 256 declarations stays compact and bounded
  const bigScope = 'S'.repeat(16384);
  const hdrLines = ['$timescale 1ns $end', `$scope module ${bigScope} $end`];
  for (let i = 0; i < 256; i++) hdrLines.push(`$var wire 1 id${i} sig_${i} $end`);
  hdrLines.push('$upscope $end', '$enddefinitions $end', '#0 0id0', '#10 1id0');
  const rBigScope = fromVcd(hdrLines.join('\n'));
  assert.equal(Object.keys(rBigScope.spec.signals).length, 32);
  assert.ok(JSON.stringify(rBigScope.spec).length < 10000);

  // Round-4 M1: 1fs trace ending 1fs past an unobserved rising edge (1350000ns) must NOT invent a 6th segment
  const fsClk = `$timescale 1fs $end\n$var wire 1 ! c $end\n$enddefinitions $end\n#0 0!\n#150000000000 1!\n#450000000000 0!\n#750000000000 1!\n#1050000000000 0!\n#1350000000001\n`;
  const rFsClk = fromVcd(fsClk);
  const rendFsClk = await render(rFsClk.spec);
  assert.equal(rendFsClk.ok, true, JSON.stringify(rendFsClk.errors));
  assert.equal(rendFsClk.model.timing.signals[0].segments.length, 5, 'must not invent 6th segment at 1350000ns');

  // Round-4 M2: 1fs pulse in 20ms trace AND 1ps pulse in 20s trace both preserve 3 segments with 0 warnings
  for (const [ts, endTick] of [['1fs', '20000000000000'], ['1ps', '20000000000000']]) {
    const vcd = `$timescale ${ts} $end\n$var wire 1 ! p $end\n$enddefinitions $end\n#0 0!\n#1 1!\n#2 0!\n#${endTick}\n`;
    const rLong = fromVcd(vcd, { detectClocks: false });
    const rendLong = await render(rLong.spec);
    assert.equal(rendLong.ok, true, JSON.stringify(rendLong.errors));
    assert.deepEqual(rendLong.warnings, [], `unexpected warnings for ${ts} pulse in long trace`);
    assert.equal(rendLong.model.timing.signals[0].segments.length, 3, `pulse vanished for ${ts} long trace`);
  }

  // Round-4 M4: 32KiB parent scope + 512 sibling scopes with wildcard '*.sig0' does not amplify heap memory
  const parent32k = 'P'.repeat(32768);
  const sibLines = ['$timescale 1ns $end', `$scope module ${parent32k} $end`];
  for (let i = 0; i < 512; i++) {
    sibLines.push(`$scope module c${i} $end`, `$var wire 1 v${i} sig${i} $end`, '$upscope $end');
  }
  sibLines.push('$upscope $end', '$enddefinitions $end', '#0 0v0', '#10 1v0');
  const sibVcd = sibLines.join('\n');
  const heapBefore = process.memoryUsage().heapUsed;
  const rSib = fromVcd(sibVcd, { signals: '*.sig0', detectClocks: false });
  const heapDelta = process.memoryUsage().heapUsed - heapBefore;
  assert.deepEqual(Object.keys(rSib.spec.signals), ['sig0']);
  assert.ok(heapDelta < 4 * 1024 * 1024, `expected bounded heap delta (<4MB), got ${(heapDelta / 1024 / 1024).toFixed(2)}MB`);

  // Round-5 #1: 4000 alternating transitions at 508ns spacing (exact 2000 cycles) must NOT emit drifting freq that triggers dense-clock
  const clk4kLines = ['$timescale 1ns $end', '$var wire 1 ! c $end', '$enddefinitions $end', '#0 0!'];
  for (let i = 0; i < 4000; i++) clk4kLines.push(`#${254 + i * 508} ${(i + 1) % 2}!`);
  clk4kLines.push('#2032000');
  const r4k = fromVcd(clk4kLines.join('\n'));
  const rend4k = await render(r4k.spec);
  assert.equal(rend4k.ok, true, JSON.stringify(rend4k.errors));
  assert.equal(rend4k.warnings.some((w) => w.code === 'dense-clock'), false, JSON.stringify(rend4k.warnings));
  assert.equal(rend4k.model.timing.signals[0].segments.length, 4001);

  // Round-5 #2: 1fs pulse at 100ms + 1fs..2fs with from: '100ms' preserves ['0', '1', '0'] with 0 warnings
  const lateFs = `$timescale 1fs $end\n$var wire 1 ! p $end\n$enddefinitions $end\n#0 0!\n#100000000000001 1!\n#100000000000002 0!\n#100000000000010\n`;
  const rLate = fromVcd(lateFs, { from: '100ms', detectClocks: false });
  const rendLate = await render(rLate.spec);
  assert.equal(rendLate.ok, true, JSON.stringify(rendLate.errors));
  assert.deepEqual(rendLate.warnings, []);
  assert.deepEqual(rendLate.model.timing.signals[0].segments.map((s) => s.state), ['0', '1', '0']);

  // Round-5 #3: depth-2048 nested scope with 120 sibling signals matches '*.sig0' in linear time (<200ms)
  const deepLines = ['$timescale 1ns $end'];
  for (let d = 0; d < 2048; d++) deepLines.push(`$scope module s${d} $end`);
  for (let i = 0; i < 120; i++) deepLines.push(`$var wire 1 v${i} sig${i} $end`);
  for (let d = 0; d < 2048; d++) deepLines.push('$upscope $end');
  deepLines.push('$enddefinitions $end', '#0 0v0', '#10 1v0');
  const deepVcd = deepLines.join('\n');
  const tDeep = Date.now();
  const rDeep = fromVcd(deepVcd, { signals: '*.sig0', detectClocks: false });
  const dtDeep = Date.now() - tDeep;
  assert.deepEqual(Object.keys(rDeep.spec.signals), ['sig0']);
  assert.ok(dtDeep < 200, `deep-scope wildcard match must be linear (<200ms), took ${dtDeep}ms`);

  // Round-6 #1: 4000 alternating transitions at 4014ns spacing ending at 16,056,000ns (where 0.008028*1e6 has 1-ULP rounding) preserves 4001 segments
  const clk4014 = ['$timescale 1ns $end', '$var wire 1 ! c $end', '$enddefinitions $end', '#0 0!'];
  for (let i = 0; i < 4000; i++) clk4014.push(`#${2007 + i * 4014} ${(i + 1) % 2}!`);
  clk4014.push('#16056000');
  const r4014 = fromVcd(clk4014.join('\n'));
  const rend4014 = await render(r4014.spec);
  assert.equal(rend4014.ok, true, JSON.stringify(rend4014.errors));
  assert.equal(rend4014.warnings.some((w) => w.code === 'dense-clock'), false, JSON.stringify(rend4014.warnings));
  assert.equal(rend4014.model.timing.signals[0].segments.length, 4001);

  // Round-6 #2: trailing-wildcard '*sig0*' on deep shared scope scans shared prefix once (linear, <150ms)
  const tTrail = Date.now();
  const rTrail = fromVcd(deepVcd, { signals: '*sig0*', detectClocks: false });
  const dtTrail = Date.now() - tTrail;
  assert.ok(Object.keys(rTrail.spec.signals).includes('sig0'));
  assert.ok(dtTrail < 150, `trailing-wildcard deep-scope match must be linear (<150ms), took ${dtTrail}ms`);

  // Round-7 #3: 16,000 declarations with 16,000 exact leaf selectors resolves via O(1) index in <400ms
  const manyDecl = ['$timescale 1ns $end'];
  const manySels = [];
  for (let i = 0; i < 16000; i++) {
    manyDecl.push(`$var wire 1 k${i} leaf_${i} $end`);
    manySels.push(`leaf_${i}`);
  }
  manyDecl.push('$enddefinitions $end', '#0 0k0', '#10 1k0');
  const manyVcd = manyDecl.join('\n');
  const tExact = Date.now();
  const rExact = fromVcd(manyVcd, { signals: manySels, detectClocks: false });
  const dtExact = Date.now() - tExact;
  assert.equal(Object.keys(rExact.spec.signals).length, 32);
  assert.ok(dtExact < 400, `16k exact leaf selectors must be O(N) (<400ms), took ${dtExact}ms`);

  // Round-8 #1: 16,000 nested scopes + 1 leaf + 16,000 distinct zN.a selectors completes quickly without per-selector scope arrays
  const nested16k = ['$timescale 1ns $end'];
  for (let d = 0; d < 16000; d++) nested16k.push(`$scope module s${d} $end`);
  nested16k.push('$var wire 1 ! a $end');
  for (let d = 0; d < 16000; d++) nested16k.push('$upscope $end');
  nested16k.push('$enddefinitions $end', '#0 0!', '#10 1!');
  const nestedVcd = nested16k.join('\n');
  const zSels = Array.from({ length: 16000 }, (_, i) => `z${i}.a`);
  zSels.push('a');
  const tNest = Date.now();
  const rNest = fromVcd(nestedVcd, { signals: zSels, detectClocks: false });
  const dtNest = Date.now() - tNest;
  assert.deepEqual(Object.keys(rNest.spec.signals), ['a']);
  assert.ok(dtNest < 400, `16k scoped selectors over 16k scopes must be fast (<400ms), took ${dtNest}ms`);

  // Round-8 #2: malformed 16,000-digit time option rejects in linear time (<50ms)
  const badTime = `${'1'.repeat(16000)}!`;
  const tBadTime = Date.now();
  assert.throws(() => fromVcd(SAMPLE_VCD, { from: badTime }), /invalid time value/i);
  assert.ok(Date.now() - tBadTime < 50, 'malformed time option must not backtrack quadratically');

  // Round-8 #3: exact scoped selection works for escaped identifiers containing dots (`top.\a.b`)
  const escDot = `$timescale 1ns $end\n$scope module top $end\n$var wire 1 ! \\a.b $end\n$upscope $end\n$enddefinitions $end\n#0 0!\n#10 1!\n`;
  const rEscDot = fromVcd(escDot, { signals: 'top.\\a.b', detectClocks: false });
  assert.equal(Object.keys(rEscDot.spec.signals).length, 1);

  // Round-9 #1: whitespace-padded malformed time option rejects in <50ms
  const badWsTime = `1${' '.repeat(32000)}!`;
  const tWs = Date.now();
  assert.throws(() => fromVcd(SAMPLE_VCD, { from: badWsTime }), /invalid time value/i);
  assert.ok(Date.now() - tWs < 50, 'whitespace-padded malformed time must not backtrack');

  // Round-9 #2: unterminated header directives & 32,000 '[' in escaped name parse in linear time (<100ms)
  const badDirs = `${'$comment x '.repeat(1000)}\n$var wire 1 ! ${'['.repeat(32000)} $end\n$enddefinitions $end\n#0 0!\n#10 1!\n`;
  const tHdr = Date.now();
  try { fromVcd(badDirs, { detectClocks: false }); } catch { /* may reject missing vars */ }
  const manyBrackets = `$timescale 1ns $end\n$var wire 1 ! \\${'['.repeat(32000)} $end\n$enddefinitions $end\n#0 0!\n#10 1!\n`;
  const rBr = fromVcd(manyBrackets, { detectClocks: false });
  assert.equal(Object.keys(rBr.spec.signals).length, 1);
  assert.ok(Date.now() - tHdr < 100, 'VCD header parsing must be linear');

  // Round-9 #4: 2,300 distinct escaped dotted leaves resolve via O(1) tail index without exhausting budget
  const dotLines = ['$timescale 1ns $end', '$scope module top $end'];
  const dotSels = [];
  for (let i = 0; i < 2300; i++) {
    dotLines.push(`$var wire 1 d${i} \\a${i}.b${i} $end`);
    dotSels.push(`top.\\a${i}.b${i}`);
  }
  dotLines.push('$upscope $end', '$enddefinitions $end', '#0 0d0', '#10 1d0');
  const tDot = Date.now();
  const rDot = fromVcd(dotLines.join('\n'), { signals: dotSels, detectClocks: false });
  assert.equal(Object.keys(rDot.spec.signals).length, 32);
  assert.ok(Date.now() - tDot < 200, '2300 dotted selectors must resolve via tail index (<200ms)');

  // Round-10 #4: UTF-8 BOM before $timescale preserves 1ps timescale (10ps trace, not 10ns)
  const bomVcd = `\uFEFF$timescale 1ps $end\n$var wire 1 ! a $end\n$enddefinitions $end\n#0 0!\n#10 1!\n`;
  const rBom = fromVcd(bomVcd, { detectClocks: false });
  assert.equal(rBom.spec.time.duration, '10ps');

  // Round-10 #5: 2,300 distinct escaped dotted leaves sharing the same tail (`\a0.data`..`\a2299.data`) resolve in O(N)
  const sameTailLines = ['$timescale 1ns $end', '$scope module top $end'];
  const sameTailSels = [];
  for (let i = 0; i < 2300; i++) {
    sameTailLines.push(`$var wire 1 s${i} \\a${i}.data $end`);
    sameTailSels.push(`top.\\a${i}.data`);
  }
  sameTailLines.push('$upscope $end', '$enddefinitions $end', '#0 0s0', '#10 1s0');
  const tSameTail = Date.now();
  const rSameTail = fromVcd(sameTailLines.join('\n'), { signals: sameTailSels, detectClocks: false });
  assert.equal(Object.keys(rSameTail.spec.signals).length, 32);
  assert.ok(Date.now() - tSameTail < 200, '2300 same-tail dotted selectors must resolve in O(N) (<200ms)');

  // Round-11 #3: 2,300 ordinary scoped selectors sharing the same leaf (`top.a0.data`..`top.a2299.data`) resolve via scope trie in O(N)
  const sharedLeafLines = ['$timescale 1ns $end', '$scope module top $end'];
  const sharedLeafSels = [];
  for (let i = 0; i < 2300; i++) {
    sharedLeafLines.push(`$scope module a${i} $end`, `$var wire 1 p${i} data $end`, '$upscope $end');
    sharedLeafSels.push(`top.a${i}.data`);
  }
  sharedLeafLines.push('$upscope $end', '$enddefinitions $end', '#0 0p0', '#10 1p0');
  const tSharedLeaf = Date.now();
  const rSharedLeaf = fromVcd(sharedLeafLines.join('\n'), { signals: sharedLeafSels, detectClocks: false });
  assert.equal(Object.keys(rSharedLeaf.spec.signals).length, 32);
  assert.ok(Date.now() - tSharedLeaf < 300, '2300 shared-leaf scoped selectors must resolve in O(N) (<300ms)');

  // Round-12 #2: exact scoped selection succeeds for dotted escaped scope names (`top.\gen.blk.data`)
  const escScopeVcd = `$timescale 1ns $end\n$scope module top $end\n$scope module \\gen.blk $end\n$var wire 1 ! data $end\n$upscope $end\n$upscope $end\n$enddefinitions $end\n#0 0!\n#10 1!\n`;
  const rEscScope = fromVcd(escScopeVcd, { signals: 'top.\\gen.blk.data', detectClocks: false });
  assert.deepEqual(Object.keys(rEscScope.spec.signals), ['data']);

  // Round-12 #3: 32 aliases of a 4096-bit vector with 12,000 changes caches width decode and skips decoding after budget exhaustion (<300ms)
  const aliasLines = ['$timescale 1ns $end'];
  for (let i = 0; i < 32; i++) aliasLines.push(`$var wire 4096 ! bus_${i} $end`);
  aliasLines.push('$enddefinitions $end');
  const vecA = '10'.repeat(2048);
  const vecB = '01'.repeat(2048);
  for (let i = 0; i < 12000; i++) aliasLines.push(`#${i}`, `b${i % 2 === 0 ? vecA : vecB} !`);
  const aliasVcd = aliasLines.join('\n');
  const tAlias = Date.now();
  const rAlias = fromVcd(aliasVcd, { detectClocks: false });
  const dtAlias = Date.now() - tAlias;
  assert.equal(Object.keys(rAlias.spec.signals).length, 32);
  assert.ok(rAlias.warnings.some((w) => w.includes('truncated')));
  assert.ok(dtAlias < 500, `32 aliased 4096-bit vectors across 12k changes must stay fast (<500ms), took ${dtAlias}ms`);

  // Round-21 #1: clock detection must not snap a drifting clock edge (250.005ns vs 250ns) past a data edge (250.002ns)
  const driftOrderVcd = [
    '$timescale 1ps $end',
    '$var wire 1 ! clk $end',
    '$var wire 1 " dat $end',
    '$enddefinitions $end',
    '#0 0! 0"',
    '#50000 1!',
    '#100000 0!',
    '#150000 1!',
    '#200000 0!',
    '#250002 1"',
    '#250005 1!',
    '#300000 0!',
  ].join('\n');
  const rDriftOrd = fromVcd(driftOrderVcd);
  const rendDriftOrd = await render(rDriftOrd.spec);
  assert.equal(rendDriftOrd.ok, true, JSON.stringify(rendDriftOrd.errors));
  const clkSegs = rendDriftOrd.model.timing.signals.find((s) => s.name === 'clk').segments;
  const datSegs = rendDriftOrd.model.timing.signals.find((s) => s.name === 'dat').segments;
  const datRiseT = datSegs.find((s) => s.state === '1').t0;
  const thirdClkRiseT = clkSegs.filter((s) => s.state === '1')[2].t0;
  assert.ok(datRiseT < thirdClkRiseT, `data rise (${datRiseT}ns) must stay strictly before drifting clk rise (${thirdClkRiseT}ns)`);

  // Round-21 #2: 1fs pulse at 100000000000001..100000000000002 (from=0, no slicing) preserves all 3 segments with 0 warnings
  const fullLateFs = `$timescale 1fs $end\n$var wire 1 ! p $end\n$enddefinitions $end\n#0 0!\n#100000000000001 1!\n#100000000000002 0!\n#100000000000010\n`;
  const rFullLate = fromVcd(fullLateFs, { detectClocks: false });
  const rendFullLate = await render(rFullLate.spec);
  assert.equal(rendFullLate.ok, true, JSON.stringify(rendFullLate.errors));
  assert.deepEqual(rendFullLate.warnings, []);
  assert.deepEqual(rendFullLate.model.timing.signals[0].segments.map((s) => s.state), ['0', '1', '0']);

  // Round-22 #1: 750ms 1fs trace with 250ms clock rising 2fs late (after data +1fs) preserves exact ordering
  const fsOrderVcd = [
    '$timescale 1fs $end',
    '$var wire 1 ! clk $end',
    '$var wire 1 " dat $end',
    '$enddefinitions $end',
    '#0 0! 0"',
    '#125000000000000 1!',
    '#250000000000000 0!',
    '#375000000000000 1!',
    '#500000000000000 0!',
    '#625000000000001 1"',
    '#625000000000002 1!',
    '#750000000000000 0!',
  ].join('\n');
  const rFsOrd = fromVcd(fsOrderVcd);
  const rendFsOrd = await render(rFsOrd.spec);
  assert.equal(rendFsOrd.ok, true, JSON.stringify(rendFsOrd.errors));
  const fsClkSegs = rendFsOrd.model.timing.signals.find((s) => s.name === 'clk').segments;
  const fsDatSegs = rendFsOrd.model.timing.signals.find((s) => s.name === 'dat').segments;
  assert.ok(fsDatSegs.find((s) => s.state === '1').r0 < fsClkSegs.filter((s) => s.state === '1')[2].r0, '1fs data edge must stay before 2fs late clock edge');

  // Round-22 #2: 1fs pulses at 1s and 1.2s preserve full decimal precision and all 3 segments with 0 warnings
  for (const baseTick of [1000000000000000n, 1200000000000000n]) {
    const vcd1s = `$timescale 1fs $end\n$var wire 1 ! p $end\n$enddefinitions $end\n#0 0!\n#${baseTick + 1n} 1!\n#${baseTick + 2n} 0!\n#${baseTick + 10n}\n`;
    const r1s = fromVcd(vcd1s, { detectClocks: false });
    const rend1s = await render(r1s.spec);
    assert.equal(rend1s.ok, true, JSON.stringify(rend1s.errors));
    assert.deepEqual(rend1s.warnings, []);
    assert.deepEqual(rend1s.model.timing.signals[0].segments.map((s) => s.state), ['0', '1', '0']);
  }

  // Round-22 #3: unsupported/huge $timescale multipliers and oversized #timestamps are rejected before BigInt allocation
  assert.throws(() => fromVcd(`$timescale ${'1'.repeat(321)}ns $end\n$var wire 1 ! a $end\n$enddefinitions $end\n#0 0!\n#1 1!\n`), /unsupported VCD \$timescale/i);
  assert.throws(() => fromVcd(`$timescale 5ns $end\n$var wire 1 ! a $end\n$enddefinitions $end\n#0 0!\n#1 1!\n`), /unsupported VCD \$timescale/i);
  assert.throws(() => fromVcd(`$timescale 1ns $end\n$var wire 1 ! a $end\n$enddefinitions $end\n#0 0!\n#${'9'.repeat(300)} 1!\n`), /exceeds supported range/i);
});
