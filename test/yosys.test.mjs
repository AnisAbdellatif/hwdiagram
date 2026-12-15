import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { fromYosys, parse, render } from '../src/index.mjs';
import { run } from '../src/cli.mjs';

// fixtures: yosys -p 'read_verilog X.v; proc; opt; write_json X.json'
const load = (n) => JSON.parse(readFileSync(new URL(`fixtures/${n}.json`, import.meta.url), 'utf8'));
const types = (spec) => Object.values(spec.blocks ?? {}).map((b) => b.type).sort();

async function check(n) {
  const { spec, warnings } = fromYosys(load(n));
  assert.deepEqual(warnings, []);
  assert.deepEqual(parse(spec).errors, []);
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  assert.match(r.svg, /^<svg/);
  return spec;
}

test('accumulator: add + reg with enable, shared clock', async () => {
  const spec = await check('acc');
  assert.equal(spec.clock, 'clk');
  assert.deepEqual(types(spec), ['add', 'reg']);
  assert.equal(Object.values(spec.blocks).find((b) => b.type === 'reg').en, true);
  assert.equal(spec.nets.length, 5);
  assert.ok(!spec.nets.some((n) => n.includes('clk')));
});

test('mux + comparator + constant', async () => {
  const spec = await check('muxcmp');
  assert.equal(spec.clock, undefined);
  assert.deepEqual(types(spec), ['cmp', 'const', 'mux']);
  assert.ok(Object.values(spec.blocks).some((b) => b.type === 'const' && b.label === "4'b0010"));
  assert.ok(spec.nets.some((n) => /^k4_0010\.y -> mux\.in0 : 4$/.test(n)));
});

test('slice/concat becomes sliced nets', async () => {
  const spec = await check('slice');
  assert.deepEqual(spec.nets.sort(), ['a[3:0] -> y[7:4] : 4', 'b[7:4] -> y[3:0] : 4']);
});

test('module selection', () => {
  const two = { modules: { a: { ports: {} }, b: { ports: {} } } };
  assert.throws(() => fromYosys(two), /modules: a, b/);
  assert.equal(fromYosys(two, { top: 'b' }).spec.title, 'b');
  assert.equal(fromYosys({ modules: { a: {}, b: { attributes: { top: '00000000000000000000000000000001' } } } }).spec.title, 'b');
});

function harness(files) {
  const o = { out: '', err: '' }, w = {};
  return {
    o, w, deps: {
      stdout: { write: (s) => (o.out += s) }, stderr: { write: (s) => (o.err += s) },
      readFile: (p) => { if (p in files) return files[p]; throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' }); },
      writeFile: (p, d) => { w[p] = d; },
    },
  };
}

test('cli import: yaml with schema header, -o, --json', async () => {
  const files = { 'acc.json': readFileSync(new URL('fixtures/acc.json', import.meta.url), 'utf8') };
  let h = harness(files);
  assert.equal(await run(['import', 'acc.json'], h.deps), 0);
  assert.match(h.o.out, /^# yaml-language-server: \$schema=.*\ntitle: acc\n/);
  assert.deepEqual(parse(h.o.out).errors, []);
  h = harness(files);
  assert.equal(await run(['import', 'acc.json', '-o', 'acc.yaml'], h.deps), 0);
  assert.match(h.w['acc.yaml'], /clock: clk/);
  h = harness(files);
  assert.equal(await run(['import', 'acc.json', '--json'], h.deps), 0);
  const r = JSON.parse(h.o.out);
  assert.equal(r.ok, true);
  assert.equal(r.spec.clock, 'clk');
});

test('cli import errors: missing file, bad JSON, unknown --top -> 2', async () => {
  let h = harness({});
  assert.equal(await run(['import', 'nope.json'], h.deps), 2);
  h = harness({ 'x.json': '{not json' });
  assert.equal(await run(['import', 'x.json'], h.deps), 2);
  h = harness({ 'acc.json': JSON.stringify(load('acc')) });
  assert.equal(await run(['import', 'acc.json', '--top', 'nope', '--json'], h.deps), 2);
  assert.match(JSON.parse(h.o.out).errors[0].message, /no module 'nope'; modules: acc/);
});

test('C-19: open child ports use formal width when known and omit unknown-width open ports', () => {
  const json = {
    modules: {
      child: {
        ports: {
          a: { direction: 'input', bits: [2, 3, 4, 5] },
          y: { direction: 'output', bits: [6, 7, 8, 9] },
          ready: { direction: 'output', bits: [10] },
        },
      },
      top: {
        attributes: { top: '00000000000000000000000000000001' },
        ports: {
          a: { direction: 'input', bits: [2, 3, 4, 5] },
          y: { direction: 'output', bits: [6, 7, 8, 9] },
        },
        cells: {
          u_known: {
            type: 'child',
            port_directions: { a: 'input', y: 'output', ready: 'output' },
            connections: { a: [2, 3, 4, 5], y: [6, 7, 8, 9], ready: [] },
          },
          u_blackbox: {
            type: 'ext_bb',
            port_directions: { a: 'input', open_out: 'output', open_in: 'input' },
            connections: { a: [2, 3, 4, 5], open_out: [], open_in: [] },
          },
        },
      },
    },
  };
  const { spec } = fromYosys(json);
  assert.deepEqual(parse(spec).errors, []);
  assert.ok(spec.blocks.u_known.ports.E.includes('ready:1'));
  assert.deepEqual(spec.blocks.u_known.nc, ['ready']);
  assert.ok(!spec.blocks.u_blackbox.ports.E.some((p) => p.includes('open_out')));
  assert.ok(!spec.blocks.u_blackbox.ports.W.some((p) => p.includes('open_in')));
});

test('C-41: colliding escaped child port names get distinct cleaned names', () => {
  const json = {
    modules: {
      top: {
        ports: {
          x: { direction: 'input', bits: [2] },
          y: { direction: 'input', bits: [3] },
          z: { direction: 'output', bits: [4] },
        },
        cells: {
          u: {
            type: 'bb',
            port_directions: { '\\a.b': 'input', a_b: 'input', out: 'output' },
            connections: { '\\a.b': [2], a_b: [3], out: [4] },
          },
        },
      },
    },
  };
  const { spec } = fromYosys(json);
  assert.deepEqual(parse(spec).errors, []);
  assert.deepEqual(spec.blocks.u.ports.W, ['a_b:1', 'a_b_2:1']);
  assert.ok(spec.nets.includes('x -> u.a_b : 1'));
  assert.ok(spec.nets.includes('y -> u.a_b_2 : 1'));
});

test('C-42: repeated anonymous cells scale linearly and respect pre-existing suffixes', () => {
  const cells = {
    add_2: { type: '$add', port_directions: { A: 'input', B: 'input', Y: 'output' }, connections: { A: [2], B: [2], Y: [3] } },
    add_3: { type: '$add', port_directions: { A: 'input', B: 'input', Y: 'output' }, connections: { A: [2], B: [2], Y: [4] } },
  };
  const n = 2000;
  for (let i = 0; i < n; i++) {
    cells[`$add$t.v:${i}`] = {
      type: '$add',
      port_directions: { A: 'input', B: 'input', Y: 'output' },
      connections: { A: [2], B: [2], Y: [10 + i] },
    };
  }
  const json = { modules: { top: { ports: { a: { direction: 'input', bits: [2] } }, cells } } };
  const t0 = performance.now();
  const { spec } = fromYosys(json);
  const dt = performance.now() - t0;
  assert.equal(Object.keys(spec.blocks).length, n + 2);
  assert.ok('add' in spec.blocks && 'add_2' in spec.blocks && 'add_3' in spec.blocks && 'add_4' in spec.blocks);
  assert.ok(dt < 500, `expected linear-time import for ${n} cells, got ${dt.toFixed(1)}ms`);
});

test('C-43: Object.prototype keys (__proto__, constructor, toString) do not collide or corrupt output', async () => {
  const json = JSON.parse(`{
    "modules": {
      "top": {
        "ports": {
          "__proto__": { "direction": "input", "bits": [2] },
          "toString": { "direction": "output", "bits": [5] }
        },
        "cells": {
          "c1": {
            "type": "constructor",
            "port_directions": { "A": "input", "toString": "input", "Y": "output" },
            "connections": { "A": [2], "toString": [2], "Y": [3] }
          },
          "$add$1": {
            "type": "$add",
            "port_directions": { "A": "input", "B": "input", "toString": "input", "Y": "output" },
            "connections": { "A": [3], "B": [2], "toString": [2], "Y": [5] }
          }
        }
      }
    }
  }`);
  assert.ok(Object.hasOwn(json.modules.top.ports, '__proto__'));
  const { spec, warnings } = fromYosys(json);
  assert.deepEqual(warnings, []);
  assert.equal(spec.inputs.__proto___, 1);
  assert.ok(!Object.hasOwn(spec.inputs, '__proto__'));
  assert.equal(spec.outputs.toString_, 1);
  assert.deepEqual([...spec.nets].sort(), [
    '__proto___ -> add.B : 1',
    '__proto___ -> add.toString_ : 1',
    '__proto___ -> c1.A : 1',
    '__proto___ -> c1.toString_ : 1',
    'add.Y -> toString_ : 1',
    'c1.Y -> add.A : 1',
  ]);
  const yaml = YAML.stringify(spec);
  assert.ok(!yaml.includes('function toString'));
  const ps = parse(spec);
  assert.deepEqual(ps.errors, []);
  assert.deepEqual(ps.warnings, []);
  const py = parse(yaml);
  assert.deepEqual(py.errors, []);
  assert.deepEqual(py.warnings, []);
  assert.equal(await run(['validate', '--strict', 'proto.yaml'], harness({ 'proto.yaml': yaml }).deps), 0);
  assert.equal(spec.blocks.c1.type, 'box');
  assert.equal(spec.blocks.c1.label, 'constructor');
});

test('C-78: clock input named implicit stays wired instead of emitting clock: implicit', () => {
  const json = {
    modules: {
      top: {
        ports: {
          implicit: { direction: 'input', bits: [2] },
          d: { direction: 'input', bits: [3, 4] },
          q: { direction: 'output', bits: [5, 6] },
        },
        cells: {
          '$dff$1': {
            type: '$dff',
            port_directions: { CLK: 'input', D: 'input', Q: 'output' },
            connections: { CLK: [2], D: [3, 4], Q: [5, 6] },
          },
        },
      },
    },
  };
  const { spec, warnings } = fromYosys(json);
  assert.deepEqual(warnings, []);
  assert.equal(spec.clock, undefined);
  const reg = Object.values(spec.blocks)[0];
  assert.equal(reg.clk, true);
  assert.ok(spec.nets.some((n) => /^implicit -> \w+\.clk : 1$/.test(n)));
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

test('C-69: $pmux slicing (< 16) and large $pmux fallback (>= 16)', async () => {
  const json = {
    modules: {
      pmux_mod: {
        ports: {
          a: { direction: 'input', bits: [2, 3, 4, 5] },
          b: { direction: 'input', bits: [6, 7, 8, 9] },
          c: { direction: 'input', bits: [10, 11, 12, 13] },
          s: { direction: 'input', bits: [14, 15] },
          y: { direction: 'output', bits: [16, 17, 18, 19] },
        },
        cells: {
          '$pmux$1': {
            type: '$pmux',
            port_directions: { A: 'input', B: 'input', S: 'input', Y: 'output' },
            connections: {
              A: [2, 3, 4, 5],
              B: [6, 7, 8, 9, 10, 11, 12, 13],
              S: [14, 15],
              Y: [16, 17, 18, 19],
            },
          },
        },
      },
    },
  };
  const { spec, warnings } = fromYosys(json);
  assert.deepEqual(warnings, []);
  assert.deepEqual(parse(spec).errors, []);
  const m = Object.values(spec.blocks)[0];
  assert.equal(m.type, 'mux');
  assert.equal(m.n, 3);
  assert.ok(spec.nets.some((n) => n.endsWith('-> pmux.in1 : 4')));
  assert.ok(spec.nets.some((n) => n.endsWith('-> pmux.in2 : 4')));
  assert.ok(spec.nets.some((n) => n.endsWith('-> pmux.sel : 2')));
  const rendered = await render(spec);
  assert.deepEqual(rendered.errors, []);

  // S.length === 16 exceeds mux n max (16) -> generic box fallback
  const s16 = Array.from({ length: 16 }, (_, i) => 100 + i);
  const b16 = Array.from({ length: 16 }, (_, i) => 200 + i);
  const big = {
    modules: {
      big_pmux: {
        ports: {
          a: { direction: 'input', bits: [2] },
          b: { direction: 'input', bits: b16 },
          s: { direction: 'input', bits: s16 },
          y: { direction: 'output', bits: [3] },
        },
        cells: {
          '$pmux$big': {
            type: '$pmux',
            port_directions: { A: 'input', B: 'input', S: 'input', Y: 'output' },
            connections: { A: [2], B: b16, S: s16, Y: [3] },
          },
        },
      },
    },
  };
  const { spec: bigSpec } = fromYosys(big);
  assert.deepEqual(parse(bigSpec).errors, []);
  assert.equal(Object.values(bigSpec.blocks)[0].type, 'box');
});

test('C-69: generic $ op fallback, width-group mismatch downgrade, and $mem -> ram', async () => {
  const json = {
    modules: {
      ops: {
        ports: {
          a: { direction: 'input', bits: [2, 3, 4, 5, 6, 7, 8, 9] },
          sh: { direction: 'input', bits: [10, 11, 12] },
          clk: { direction: 'input', bits: [13] },
          we: { direction: 'input', bits: [14] },
          y_neg: { direction: 'output', bits: [20, 21, 22, 23, 24, 25, 26, 27] },
          y_shl: { direction: 'output', bits: [28, 29, 30, 31, 32, 33, 34, 35] },
          y_mem: { direction: 'output', bits: [36, 37, 38, 39, 40, 41, 42, 43] },
        },
        cells: {
          u_neg: {
            type: '$neg',
            port_directions: { A: 'input', Y: 'output' },
            connections: { A: [2, 3, 4, 5, 6, 7, 8, 9], Y: [20, 21, 22, 23, 24, 25, 26, 27] },
          },
          u_shl: {
            type: '$shl',
            port_directions: { A: 'input', B: 'input', Y: 'output' },
            connections: { A: [2, 3, 4, 5, 6, 7, 8, 9], B: [10, 11, 12], Y: [28, 29, 30, 31, 32, 33, 34, 35] },
          },
          u_mem: {
            type: '$mem_v2',
            port_directions: { RD_ADDR: 'input', RD_CLK: 'input', WR_EN: 'input', RD_DATA: 'output' },
            connections: {
              RD_ADDR: [10, 11, 12],
              RD_CLK: [13],
              WR_EN: [14],
              RD_DATA: [36, 37, 38, 39, 40, 41, 42, 43],
            },
          },
        },
      },
    },
  };
  const { spec, warnings } = fromYosys(json);
  assert.deepEqual(warnings, []);
  assert.deepEqual(parse(spec).errors, []);
  assert.equal(spec.blocks.u_neg.type, 'op');
  assert.equal(spec.blocks.u_neg.label, 'neg');
  assert.equal(spec.blocks.u_neg.ports, undefined);
  // $shl has 8-bit A, 3-bit B -> widthGroups mismatch downgrades to op with explicit ports
  assert.equal(spec.blocks.u_shl.type, 'op');
  assert.deepEqual(spec.blocks.u_shl.ports, { W: ['A:8', 'B:3'], E: ['Y:8'] });
  assert.equal(spec.blocks.u_mem.type, 'ram');
  const rendered = await render(spec);
  assert.deepEqual(rendered.errors, []);
});

test('C-69: multi-clock registers, internally-clocked register, inout warning, and undriven bits warning', () => {
  const json = {
    modules: {
      mixed: {
        ports: {
          clk_a: { direction: 'input', bits: [2] },
          clk_b: { direction: 'input', bits: [3] },
          d: { direction: 'input', bits: [4, 5] },
          io: { direction: 'inout', bits: [6, 7] },
          q_a: { direction: 'output', bits: [8, 9] },
          q_b: { direction: 'output', bits: [10, 11] },
          q_int: { direction: 'output', bits: [12, 13] },
          floating: { direction: 'output', bits: [99, 100] },
        },
        cells: {
          inv_clk: {
            type: '$not',
            port_directions: { A: 'input', Y: 'output' },
            connections: { A: [2], Y: [14] },
          },
          r_a: {
            type: '$dff',
            port_directions: { CLK: 'input', D: 'input', Q: 'output' },
            connections: { CLK: [2], D: [4, 5], Q: [8, 9] },
          },
          r_b: {
            type: '$dff',
            port_directions: { CLK: 'input', D: 'input', Q: 'output' },
            connections: { CLK: [3], D: [6, 7], Q: [10, 11] },
          },
          r_int: {
            type: '$dff',
            port_directions: { CLK: 'input', D: 'input', Q: 'output' },
            connections: { CLK: [14], D: [4, 5], Q: [12, 13] },
          },
        },
      },
    },
  };
  const { spec, warnings } = fromYosys(json);
  assert.deepEqual(parse(spec).errors, []);
  assert.equal(spec.clock, undefined);
  assert.equal(spec.blocks.r_a.clk, 'clk_a');
  assert.equal(spec.blocks.r_b.clk, 'clk_b');
  assert.equal(spec.blocks.r_int.clk, true);
  assert.ok(spec.nets.includes('inv_clk.y -> r_int.clk : 1'));
  assert.ok(warnings.some((w) => /port 'io' is inout/.test(w)));
  assert.ok(warnings.some((w) => /floating: 2 undriven bit\(s\)/.test(w)));
});

test('CI-23: real Yosys hierarchy fixture — polarity invert, reset init, netnames, modules, inout bidir', async () => {
  const { spec, warnings } = fromYosys(load('hier'));
  assert.deepEqual(parse(spec).errors, []);
  const rendered = await render(spec);
  assert.deepEqual(rendered.errors, []);

  // Reset value & active-low polarity on async-reset reg, negedge polarity on negedge reg
  assert.equal(spec.blocks.q_rst_reg.init, "8'h5A");
  assert.deepEqual(spec.blocks.q_rst_reg.invert, ['en', 'rst']);
  assert.equal(spec.blocks.q_rst_reg.label, 'q_rst');
  assert.deepEqual(spec.blocks.q_neg_reg.invert, ['clk']);
  assert.equal(spec.blocks.q_neg_reg.label, 'q_neg');

  // Netnames name anonymous cells and label internal wires
  assert.equal(spec.blocks.sum.type, 'add');
  assert.ok(spec.nets.includes('sum.y -> q_rst_reg.d : 8 sum'));
  assert.ok(spec.nets.includes('u_inc.y -> y : 8 inc_out'));

  // Submodule mapped to `modules:` and works both collapsed and expanded
  assert.ok(spec.modules?.inc8);
  assert.equal(spec.blocks.u_inc.type, 'inc8');
  assert.deepEqual(spec.blocks.u_inc.nc, ['ready']);
  const expanded = structuredClone(spec);
  expanded.blocks.u_inc.expand = true;
  assert.deepEqual(parse(expanded).errors, []);
  assert.deepEqual((await render(expanded)).errors, []);

  // Tri-state inout mapped to buf + {bidir} output with warning
  assert.equal(spec.blocks.buf.type, 'buf');
  assert.equal(spec.blocks.buf.en, true);
  assert.equal(spec.outputs.bus, 8);
  assert.ok(spec.nets.includes('buf.y -> bus : 8 {bidir}'));
  assert.ok(spec.nets.includes('buf.y -> bus_rd : 8'));
  assert.ok(warnings.some((w) => /port 'bus' is inout; drawn as a bidirectional output/.test(w)));
});

test('CI-23: $sdffce warning, active-low tri-state mux, $tribuf, $mem clocks, and built-in submodule name clash', () => {
  const json = {
    modules: {
      add: {
        ports: {
          a: { direction: 'input', bits: [2, 3] },
          y: { direction: 'output', bits: [2, 3] },
        },
        cells: {},
      },
      top: {
        attributes: { top: '00000000000000000000000000000001' },
        ports: {
          clk: { direction: 'input', bits: [2] },
          rst: { direction: 'input', bits: [3] },
          en_n: { direction: 'input', bits: [4] },
          d: { direction: 'input', bits: [5, 6] },
          q: { direction: 'output', bits: [7, 8] },
          tri_out: { direction: 'inout', bits: [9, 10] },
          tri_out2: { direction: 'output', bits: [11, 12] },
          sub_y: { direction: 'output', bits: [13, 14] },
          mem_q: { direction: 'output', bits: [15, 16] },
        },
        cells: {
          '$sdffce$1': {
            type: '$sdffce',
            parameters: { CLK_POLARITY: '1', EN_POLARITY: '0', SRST_POLARITY: '1', SRST_VALUE: '00' },
            port_directions: { CLK: 'input', EN: 'input', SRST: 'input', D: 'input', Q: 'output' },
            connections: { CLK: [2], EN: [4], SRST: [3], D: [5, 6], Q: [7, 8] },
          },
          '$mux$inv_tri': {
            type: '$mux',
            port_directions: { A: 'input', B: 'input', S: 'input', Y: 'output' },
            connections: { A: [5, 6], B: ['z', 'z'], S: [4], Y: [9, 10] },
          },
          u_tri: {
            type: '$tribuf',
            port_directions: { A: 'input', EN: 'input', Y: 'output' },
            connections: { A: [5, 6], EN: [4], Y: [11, 12] },
          },
          u_sub: {
            type: 'add',
            port_directions: { a: 'input', y: 'output' },
            connections: { a: [5, 6], y: [13, 14] },
          },
          u_mem: {
            type: '$mem_v2',
            parameters: { RD_CLK_POLARITY: '0' },
            port_directions: { RD_ADDR: 'input', RD_CLK: 'input', RD_DATA: 'output' },
            connections: { RD_ADDR: [5, 6], RD_CLK: [2], RD_DATA: [15, 16] },
          },
        },
        netnames: {
          cnt: { hide_name: 0, bits: [7, 8] },
        },
      },
    },
  };
  const { spec, warnings } = fromYosys(json);
  assert.deepEqual(parse(spec).errors, []);
  assert.equal(spec.blocks.cnt.type, 'reg');
  assert.equal(spec.blocks.cnt.init, 0);
  assert.deepEqual(spec.blocks.cnt.invert, ['en']);
  assert.ok(warnings.some((w) => /cell 'cnt': \$sdffce enable also gates synchronous reset/.test(w)));
  assert.equal(spec.blocks.buf.type, 'buf');
  assert.deepEqual(spec.blocks.buf.invert, ['en']);
  assert.equal(spec.blocks.u_tri.type, 'buf');
  assert.equal(spec.blocks.u_tri.en, true);
  assert.deepEqual(spec.blocks.u_mem.clocks, ['RD_CLK']);
  assert.deepEqual(spec.blocks.u_mem.invert, ['RD_CLK']);
  // Submodule named 'add' clashes with built-in type 'add' -> renamed to 'add_2'
  assert.equal(spec.blocks.u_sub.type, 'add_2');
  assert.ok(spec.modules.add_2);
});

test('CI-26: preserve offset/upto source bit ranges and full widths on sliced-only cells', async () => {
  const { spec, warnings } = fromYosys(load('ranges'));
  assert.deepEqual(warnings, []);
  const parsed = parse(spec);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(spec.inputs.x, { width: 4, label: 'x[7:4]' });
  assert.deepEqual(spec.inputs.u, { width: 4, label: 'u[1:4]' });
  assert.ok(spec.nets.includes('x[3:2] -> hi_out : 2 x[7:6]'));
  assert.ok(spec.nets.includes('x[1] -> bit5 : 1 x[5]'));
  assert.ok(spec.nets.includes('u[3:2] -> u_out : 2 u[1:2]'));
  // Sliced-only adder and register retain their full 8-bit port widths in the parsed model
  assert.deepEqual(parsed.model.blocks.s.widths, { a: 8, b: 8, y: 8 });
  assert.deepEqual(parsed.model.blocks.r.widths, { d: 8, q: 8, clk: 1 });
  const rendered = await render(spec);
  assert.deepEqual(rendered.errors, []);

  // Also test offset on destination output (including constant + source range)
  const dstOff = {
    modules: {
      off_dst: {
        ports: {
          x: { direction: 'input', offset: 4, bits: [2, 3, 4, 5] },
          y: { direction: 'output', offset: 8, bits: [4, 5, '0', '1'] },
        },
        cells: {},
      },
    },
  };
  const { spec: s2 } = fromYosys(dstOff);
  assert.deepEqual(parse(s2).errors, []);
  assert.deepEqual(s2.outputs.y, { width: 4, label: 'y[11:8]' });
  assert.ok(s2.nets.includes('x[3:2] -> y[1:0] : 2 x[7:6], y[9:8]'));
  assert.ok(s2.nets.includes('k2_10.y -> y[3:2] : 2 y[11:10]'));
});

test('CI-23: mixed-direction inout bus preserves both driven output and external input slices', async () => {
  const { spec, warnings } = fromYosys(load('inout_mixed'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /port 'pad' is inout with mixed bit directions/);
  assert.deepEqual(spec.inputs.pad_1, { width: 1, label: 'pad[1]' });
  assert.deepEqual(spec.outputs.pad_0, { width: 1, label: 'pad[0]' });
  assert.ok(spec.nets.includes('not.y -> pad_0 : 1 {bidir}'));
  assert.ok(spec.nets.includes('pad_1 -> sense : 1 {bidir}'));
  assert.ok(spec.nets.includes('d -> not.a : 1'));

  const yaml = YAML.stringify(spec);
  const parsed = parse(yaml);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.warnings, []);
  const h = harness({ 'inout.yaml': yaml });
  assert.equal(await run(['validate', '--strict', 'inout.yaml'], h.deps), 0);
  const rendered = await render(spec);
  assert.deepEqual(rendered.errors, []);

  // Multi-bit contiguous slices with non-zero offset preserve range labels and sub-slicing
  const multi = {
    modules: {
      top: {
        ports: {
          d: { direction: 'input', bits: [2, 3] },
          pad: { direction: 'inout', offset: 4, bits: [4, 5, 6, 7] },
          sense_hi: { direction: 'output', bits: [7] },
          sense_lo: { direction: 'output', bits: [6] },
        },
        cells: {
          inv: { type: '$not', port_directions: { A: 'input', Y: 'output' }, connections: { A: [2, 3], Y: [4, 5] } },
        },
      },
    },
  };
  const { spec: ms, warnings: mw } = fromYosys(multi);
  assert.equal(mw.length, 1);
  assert.deepEqual(ms.outputs.pad_5_4, { width: 2, label: 'pad[5:4]' });
  assert.deepEqual(ms.inputs.pad_7_6, { width: 2, label: 'pad[7:6]' });
  assert.ok(ms.nets.includes('inv.y -> pad_5_4 : 2 {bidir}'));
  assert.ok(ms.nets.includes('pad_7_6[1] -> sense_hi : 1 pad[7] {bidir}'));
  assert.ok(ms.nets.includes('pad_7_6[0] -> sense_lo : 1 pad[6] {bidir}'));
  const mp = parse(ms);
  assert.deepEqual(mp.errors, []);
  assert.deepEqual(mp.warnings, []);
});

test('CI-23: cached submodule reuse respects parser MAX_DEPTH in both instance orders', async () => {
  const makeChain = (order) => {
    const modules = {};
    for (let i = 1; i <= 8; i++) {
      modules[`l${i}`] = {
        ports: { a: { direction: 'input', bits: [2] }, y: { direction: 'output', bits: [3] } },
        cells: {
          [`u${i + 1}`]: {
            type: `l${i + 1}`,
            port_directions: { a: 'input', y: 'output' },
            connections: { a: [2], y: [3] },
          },
        },
      };
    }
    modules.l9 = {
      ports: { a: { direction: 'input', bits: [2] }, y: { direction: 'output', bits: [3] } },
      cells: {
        inv: { type: '$not', port_directions: { A: 'input', Y: 'output' }, connections: { A: [2], Y: [3] } },
      },
    };
    const cells = {};
    for (const [inst, mod, outBit] of order) {
      cells[inst] = { type: mod, port_directions: { a: 'input', y: 'output' }, connections: { a: [2], y: [outBit] } };
    }
    modules.top = {
      attributes: { top: '00000000000000000000000000000001' },
      ports: {
        a: { direction: 'input', bits: [2] },
        y_short: { direction: 'output', bits: [3] },
        y_long: { direction: 'output', bits: [4] },
      },
      cells,
    };
    return { modules };
  };

  // Order 1: shallow l5 first (caches l5..l9 of height 5), then deep l1 (l4 has budget 4 -> l5 falls back to box)
  const shallowFirst = fromYosys(makeChain([['u_short', 'l5', 3], ['u_long', 'l1', 4]]));
  assert.deepEqual(shallowFirst.warnings, []);
  assert.equal(shallowFirst.spec.blocks.u_short.type, 'l5');
  assert.equal(shallowFirst.spec.blocks.u_long.type, 'l1');
  assert.equal(shallowFirst.spec.modules.l4.blocks.u5.type, 'box');
  assert.equal(shallowFirst.spec.modules.l4.blocks.u5.label, 'l5');
  assert.ok(shallowFirst.spec.modules.l9);
  const yaml1 = YAML.stringify(shallowFirst.spec);
  assert.deepEqual(parse(yaml1).errors, []);
  assert.deepEqual(parse(yaml1).warnings, []);
  assert.equal(await run(['validate', '--strict', 's1.yaml'], harness({ 's1.yaml': yaml1 }).deps), 0);

  // Order 2: deep l1 first (caches l1..l8 with l9 as box), then shallow l5 (reuses cached l5 of height 4)
  const deepFirst = fromYosys(makeChain([['u_long', 'l1', 4], ['u_short', 'l5', 3]]));
  assert.deepEqual(deepFirst.warnings, []);
  assert.equal(deepFirst.spec.blocks.u_long.type, 'l1');
  assert.equal(deepFirst.spec.blocks.u_short.type, 'l5');
  assert.equal(deepFirst.spec.modules.l8.blocks.u9.type, 'box');
  assert.equal(deepFirst.spec.modules.l9, undefined);
  const yaml2 = YAML.stringify(deepFirst.spec);
  assert.deepEqual(parse(yaml2).errors, []);
  assert.deepEqual(parse(yaml2).warnings, []);
  assert.equal(await run(['validate', '--strict', 's2.yaml'], harness({ 's2.yaml': yaml2 }).deps), 0);
});

test('CI-23: memory clock polarities decode per-port bits for mixed and uniform vectors', async () => {
  // Real Yosys memory_collect fixture: posedge clk0 (bit 1) + negedge clk1 (bit 0), WR_CLK_POLARITY = "10"
  const { spec, warnings } = fromYosys(load('mem_mixed'));
  assert.deepEqual(warnings, []);
  const mem = spec.blocks.mem;
  assert.equal(mem.type, 'ram');
  assert.deepEqual(mem.clocks, ['WR_CLK_0', 'WR_CLK_1']);
  assert.deepEqual(mem.invert, ['WR_CLK_0']);
  assert.ok(mem.ports.W.includes('WR_CLK_0:1'));
  assert.ok(mem.ports.W.includes('WR_CLK_1:1'));
  assert.ok(spec.nets.includes('clk1 -> mem.WR_CLK_0 : 1'));
  assert.ok(spec.nets.includes('clk0 -> mem.WR_CLK_1 : 1'));
  const yaml = YAML.stringify(spec);
  assert.deepEqual(parse(yaml).errors, []);
  assert.deepEqual(parse(yaml).warnings, []);
  assert.equal(await run(['validate', '--strict', 'mem.yaml'], harness({ 'mem.yaml': yaml }).deps), 0);
  assert.deepEqual((await render(spec)).errors, []);

  // Uniform vectors keep a single clock port; mixed enable/disabled splits; unknown polarity warns with bit index
  const makeMem = (params, wrClk = [2, 3]) => fromYosys({
    modules: {
      m: {
        ports: {
          c0: { direction: 'input', bits: [2] },
          c1: { direction: 'input', bits: [3] },
          q: { direction: 'output', bits: [4] },
        },
        cells: {
          u_ram: {
            type: '$mem_v2',
            parameters: params,
            port_directions: { WR_CLK: 'input', RD_DATA: 'output' },
            connections: { WR_CLK: wrClk, RD_DATA: [4] },
          },
        },
      },
    },
  });

  const uniNeg = makeMem({ WR_CLK_ENABLE: '11', WR_CLK_POLARITY: '00' });
  assert.deepEqual(uniNeg.warnings, []);
  assert.deepEqual(uniNeg.spec.blocks.u_ram.clocks, ['WR_CLK']);
  assert.deepEqual(uniNeg.spec.blocks.u_ram.invert, ['WR_CLK']);
  assert.ok(uniNeg.spec.blocks.u_ram.ports.W.includes('WR_CLK:2'));

  const uniPos = makeMem({ WR_CLK_ENABLE: '11', WR_CLK_POLARITY: '11' });
  assert.deepEqual(uniPos.warnings, []);
  assert.deepEqual(uniPos.spec.blocks.u_ram.clocks, ['WR_CLK']);
  assert.equal(uniPos.spec.blocks.u_ram.invert, undefined);
  assert.ok(uniPos.spec.blocks.u_ram.ports.W.includes('WR_CLK:2'));

  const halfSync = makeMem({ WR_CLK_ENABLE: '10', WR_CLK_POLARITY: '00' }, ['x', 3]);
  assert.deepEqual(halfSync.warnings, []);
  assert.deepEqual(halfSync.spec.blocks.u_ram.clocks, ['WR_CLK_1']);
  assert.deepEqual(halfSync.spec.blocks.u_ram.invert, ['WR_CLK_1']);
  assert.ok(halfSync.spec.blocks.u_ram.ports.W.includes('WR_CLK_0:1'));

  const unkPol = makeMem({ WR_CLK_ENABLE: '11', WR_CLK_POLARITY: '1x' });
  assert.ok(unkPol.warnings.some((w) => /u_ram.*WR_CLK.*bit\(s\) 0/.test(w)));
});

test('CI-23: parameterized $paramod modules with A/Y ports map to modules instead of generic op', async () => {
  const { spec, warnings } = fromYosys(load('paramod'));
  assert.deepEqual(warnings, []);
  assert.equal(spec.blocks.u_inv.type, 'param_leaf');
  assert.equal(spec.blocks.u_pass.type, 'param_leaf_2');
  assert.equal(spec.modules.param_leaf.blocks.not.type, 'not');
  assert.deepEqual(spec.modules.param_leaf_2.nets, ['A -> Y : 1']);
  assert.ok(spec.nets.includes('a -> u_inv.A : 1'));
  assert.ok(spec.nets.includes('u_inv.Y -> y_inv : 1'));

  const yaml = YAML.stringify(spec);
  assert.deepEqual(parse(yaml).errors, []);
  assert.deepEqual(parse(yaml).warnings, []);
  assert.equal(await run(['validate', '--strict', 'p.yaml'], harness({ 'p.yaml': yaml }).deps), 0);

  // Expanding u_inv reveals the inverter inside the parameterized module
  const expanded = structuredClone(spec);
  expanded.blocks.u_inv.expand = true;
  const ep = parse(expanded);
  assert.deepEqual(ep.errors, []);
  assert.deepEqual(ep.warnings, []);
  assert.ok(Object.values(ep.model.blocks).some((b) => b.type === 'not'));
  assert.deepEqual((await render(expanded)).errors, []);

  // A blackbox $paramod with A/Y ports falls back to a generic box (not an op)
  const bb = fromYosys({
    modules: {
      '$paramod\\ext\\W=1': {
        attributes: { blackbox: '1', hdlname: 'ext' },
        ports: { A: { direction: 'input', bits: [2] }, Y: { direction: 'output', bits: [3] } },
      },
      top: {
        attributes: { top: '1' },
        ports: { a: { direction: 'input', bits: [2] }, y: { direction: 'output', bits: [3] } },
        cells: {
          u0: { type: '$paramod\\ext\\W=1', port_directions: { A: 'input', Y: 'output' }, connections: { A: [2], Y: [3] } },
        },
      },
    },
  });
  assert.equal(bb.spec.blocks.u0.type, 'box');
  assert.equal(bb.spec.blocks.u0.label, 'ext');
  assert.deepEqual(parse(bb.spec).errors, []);
});
