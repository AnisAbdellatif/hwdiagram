import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
