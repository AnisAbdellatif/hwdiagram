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
      readFile: (p) => { if (p in files) return files[p]; throw new Error('ENOENT: ' + p); },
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

test('C-43: Object.prototype keys (__proto__, constructor, toString) do not collide or corrupt output', () => {
  const json = {
    modules: {
      top: {
        ports: {
          __proto__: { direction: 'input', bits: [2] },
          toString: { direction: 'output', bits: [5] },
        },
        cells: {
          c1: {
            type: 'constructor',
            port_directions: { A: 'input', toString: 'input', Y: 'output' },
            connections: { A: [2], toString: [2], Y: [3] },
          },
          '$add$1': {
            type: '$add',
            port_directions: { A: 'input', B: 'input', toString: 'input', Y: 'output' },
            connections: { A: [3], B: [2], toString: [2], Y: [5] },
          },
        },
      },
    },
  };
  const { spec } = fromYosys(json);
  const yaml = YAML.stringify(spec);
  assert.ok(!yaml.includes('function toString'));
  assert.deepEqual(parse(spec).errors, []);
  assert.deepEqual(parse(yaml).errors, []);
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
