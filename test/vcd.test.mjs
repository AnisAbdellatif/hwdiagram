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
