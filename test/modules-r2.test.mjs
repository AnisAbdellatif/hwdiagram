// Regression tests for the second module-expansion review (R1–R13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';
import { inspect } from '../src/api.mjs';

const codes = (r) => r.errors.map((e) => e.code);
const diags = (r) => [...r.errors, ...r.warnings].map((d) => `${d.code} ${d.path}`).sort();
const netsOf = (r) => r.model.nets.map((n) => `${n.from}${n.fromSlice ?? ''} -> ${n.to}${n.toSlice ?? ''}:${n.width}`).sort();
const P1 = { inputs: { a: 1 }, outputs: { y: 1 }, nets: ['a -> y'] };
const P8 = { inputs: { a: 8 }, outputs: { y: 8 }, nets: ['a -> y'] };
const SLICED = { inputs: { a: 8 }, blocks: { r: { type: 'box', ports: { W: ['p'] } } }, nets: ['a[3:0] -> r.p'] };
// the same spec with every instance collapsed: the expanded spec must report exactly what this reports
const collapse = (spec) => ({ ...spec, blocks: Object.fromEntries(Object.entries(spec.blocks).map(([k, b]) => [k, b.expand ? { ...b, expand: false } : b])) });
const assertParity = (spec) => assert.deepEqual(diags(parse(spec)), diags(parse(collapse(spec))));

const rows = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const P100 = { outputs: { y: 100 }, blocks: { d: { type: 'box', ports: { E: ['q:100'] } } }, nets: rows(100, (i) => `d.q[${i}] -> y[${i}]`) };
const sinks = Object.fromEntries(rows(100, (i) => [`b${i}`, { type: 'box', ports: { W: ['a:100'] } }]));
const fanLine = `p.y -> ${rows(100, (i) => `b${i}.a`).join(', ')}`;

test('R1: a merged fan-out line is charged per target, in a module and at the root', () => {
  const inModule = parse({ modules: { P: P100, M: { blocks: { p: { type: 'P', expand: true }, ...sinks }, nets: [fanLine] } }, blocks: { u: { type: 'M', expand: true } } });
  assert.deepEqual(codes(inModule), ['module-size']);
  assert.equal(inModule.errors[0].path, 'blocks.u');
  const atRoot = parse({ modules: { P: P100 }, blocks: { p: { type: 'P', expand: true }, ...sinks }, nets: [fanLine] });
  assert.deepEqual(codes(atRoot), ['module-size']);
  assert.equal(atRoot.errors[0].path, 'blocks.p');
});

const chain = (n, reversed) => {
  const nets = ['x -> u0.a', ...rows(n - 1, (i) => `u${i}.y -> u${i + 1}.a`), `u${n - 1}.y -> z`];
  return { modules: { P: P1 }, inputs: { x: 1 }, outputs: { z: 1 }, blocks: Object.fromEntries(rows(n, (i) => [`u${i}`, { type: 'P', expand: true }])), nets: reversed ? nets.reverse() : nets };
};

test('R2: long pass-through sibling chains resolve in linear work, in either line order', () => {
  for (const [n, reversed] of [[103, false], [1900, false], [1900, true]]) {
    const t0 = performance.now();
    const r = parse(chain(n, reversed));
    const dt = performance.now() - t0;
    assert.deepEqual(r.errors, [], `N=${n} reversed=${reversed}`);
    assert.deepEqual(netsOf(r), ['x -> z:1']);
    assert.ok(dt < 1000, `N=${n} took ${dt.toFixed(0)} ms`);
  }
});

test('R3: authored-net errors that a neighbouring net reports survive expansion', () => {
  const b = { type: 'box', ports: { E: ['q'] } };
  const widthOnNeighbour = { modules: { M: SLICED }, outputs: { z: 4 }, blocks: { b, u: { type: 'M', expand: true } }, nets: ['b.q -> u.a', 'b.q -> z'] };
  assert.deepEqual(diags(parse(widthOnNeighbour)).filter((d) => d.startsWith('width')), ['width-mismatch nets[1]']);
  assertParity(widthOnNeighbour);
  const viaOutput = { modules: { M: P8 }, inputs: { x: 4 }, outputs: { z: 4 }, blocks: { b, u: { type: 'M', expand: true } }, nets: ['x -> u.a[3:0]', 'u.y -> b.q', 'b.q -> z'] };
  assert.ok(diags(parse(viaOutput)).includes('width-mismatch nets[2]'));
  assertParity(viaOutput);
  const outOfRange = { ...viaOutput, outputs: { z: 8 }, nets: ['x -> u.a[3:0]', 'u.y -> b.q', 'b.q[8] -> z[0]'] };
  assert.ok(diags(parse(outOfRange)).includes('bad-slice nets[2]'));
  assertParity(outOfRange);
  const twoDrivers = { modules: { M: P8 }, inputs: { x: 8 }, outputs: { z: 8 }, blocks: { u: { type: 'M', expand: true } }, nets: ['u.y -> z', 'x -> z'] };
  assert.ok(diags(parse(twoDrivers)).includes('multi-driver nets[1]'));
  assertParity(twoDrivers);
});

test('R4: reading a whole bus whose high half feeds back from its own low half is no cycle', () => {
  const spec = { modules: { M: P8 }, inputs: { x: 4 }, outputs: { z: 8 }, blocks: { u: { type: 'M', expand: true } }, nets: ['x -> u.a[3:0]', 'u.y[3:0] -> u.a[7:4]', 'u.y -> z'] };
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(netsOf(r), ['x -> z[3:0]:4', 'x -> z[7:4]:4']);
  const self = parse({ ...spec, nets: ['x -> u.a[3:0]', 'u.y[7:4] -> u.a[7:4]', 'u.y -> z'] });
  assert.deepEqual(codes(self), ['module-cycle']);
  assert.equal(self.errors[0].path, 'nets[1]');
});

test('R5: port overrides on an expanded instance may only rearrange the module ports', () => {
  const base = { modules: { M: P8 }, inputs: { x: 8 }, outputs: { z: 8 } };
  const renamed = parse({ ...base, blocks: { u: { type: 'M', expand: true, ports: { W: ['s:8'], E: ['t:8'] } } }, nets: ['x -> u.s', 'u.t -> z'] });
  assert.deepEqual(diags(renamed).filter((d) => !d.startsWith('unused')), ['unknown-port blocks.u.ports.E', 'unknown-port blocks.u.ports.W']);
  const widened = parse({ ...base, blocks: { u: { type: 'M', expand: true, ports: { W: ['a:4'], E: ['y:8'] } } }, nets: ['x[3:0] -> u.a', 'u.y -> z'] });
  assert.deepEqual(codes(widened), ['width-mismatch']);
  assert.equal(widened.errors[0].path, 'blocks.u.ports.W');
  const moved = parse({ ...base, blocks: { u: { type: 'M', expand: true, ports: { E: ['a:8'], W: ['y'] } } }, nets: ['x -> u.a', 'u.y -> z'] });
  assert.deepEqual(diags(moved), []);
  assert.deepEqual(netsOf(moved), ['x -> z:8']);
  const nested = parse({ ...base, modules: { P: P8, M: { inputs: { a: 8 }, outputs: { y: 8 }, blocks: { n: { type: 'P', expand: true, ports: { W: ['s:8'], E: ['y:8'] } } }, nets: ['a -> n.s', 'n.y -> y'] } }, blocks: { u: { type: 'M', expand: true } }, nets: ['x -> u.a', 'u.y -> z'] });
  assert.ok(diags(nested).includes('unknown-port modules.M.blocks.n.ports.W'));
});

test('R6: an implicit global clock keeps the wire to a custom clk port', () => {
  const M = { inputs: { c: 1 }, blocks: { r: { type: 'reg', clk: 'c', ports: { S: ['clk:1'] } } } };
  const r = parse({ modules: { M }, clock: 'implicit', inputs: { sys: 1 }, blocks: { u: { type: 'M', expand: true } }, nets: ['sys -> u.c'] });
  assert.deepEqual(diags(r), []);
  assert.deepEqual(netsOf(r), ['sys -> u/r.clk:1']);
  // default ports: implicit clocking removes the port and its wire, silently
  const dflt = parse({ modules: { M: { inputs: { c: 1, d: 8 }, outputs: { q: 8 }, blocks: { r: { type: 'reg', clk: 'c' } }, nets: ['d -> r.d', 'r.q -> q'] } }, clock: 'implicit', inputs: { sys: 1, x: 8 }, outputs: { z: 8 }, blocks: { u: { type: 'M', expand: true } }, nets: ['sys -> u.c', 'x -> u.d', 'u.q -> z'] });
  assert.deepEqual(codes(dflt), []);
  assert.deepEqual(netsOf(dflt), ['u/r.q -> z:8', 'x -> u/r.d:8']);
});

test('R7: a generated block name does not erase an authored module group', () => {
  const r = parse({ modules: { P: { blocks: { b: { type: 'box' } } }, M: { blocks: { n: { type: 'P', expand: true }, r: { type: 'box' } }, groups: { 'n/b': { members: ['r'] } } } }, blocks: { u: { type: 'M', expand: true } } });
  assert.deepEqual(diags(r).filter((d) => d.startsWith('duplicate')), ['duplicate modules.M.groups.n/b']);
  const atRoot = parse({ modules: { P: { blocks: { b: { type: 'box' } } } }, blocks: { n: { type: 'P', expand: true }, r: { type: 'box' } }, groups: { 'n/b': { members: ['r'] } } });
  assert.deepEqual(diags(atRoot).filter((d) => d.startsWith('duplicate')), ['duplicate groups.n/b']);
});

test('R8: internal nets are charged once', () => {
  const M = { blocks: { s: { type: 'box', ports: { E: ['q:80'] } }, d: { type: 'box', ports: { W: ['a:80'] } } }, nets: rows(80, (i) => `s.q[${i}] -> d.a[${i}]`) };
  const r = parse({ modules: { M }, blocks: Object.fromEntries(rows(51, (i) => [`u${i}`, { type: 'M', expand: true }])) });
  assert.deepEqual(r.errors, []);
  assert.equal(Object.keys(r.model.blocks).length, 102);
  assert.equal(r.model.nets.length, 4080);
});

test('R9: wrapper pruning keeps authored group validation and member indices', () => {
  const spec = { modules: { M: P8 }, inputs: { x: 8 }, outputs: { z: 8 }, blocks: { u: { type: 'M', expand: true } }, nets: ['x -> u.a', 'u.y -> z'], groups: { g: { members: ['u'], layer: -1, fil: 'blue' } } };
  assert.deepEqual(diags(parse(spec)), ['bad-layout groups.g.layer', 'unknown-key groups.g.fil']);
  const yml = parse([
    'modules:',
    '  M: {inputs: {a: 8}, outputs: {y: 8}, nets: [a -> y]}',
    'inputs: {x: 8}',
    'outputs: {z: 8}',
    'blocks: {u: {type: M, expand: true}}',
    'nets: [x -> u.a, u.y -> z]',
    'groups:',
    '  g:',
    '    members:',
    '      - u',
    '      - bad',
  ].join('\n'));
  assert.deepEqual(yml.errors.map((e) => [e.code, e.path, e.line]), [['unknown-member', 'groups.g.members[1]', 11]]);
});

test('R10: invalid expanded instance names are reported with their exact path', () => {
  for (const name of ['bad.key', '']) {
    const r = parse({ modules: { M: P8 }, inputs: { x: 8 }, outputs: { z: 8 }, blocks: { [name]: { type: 'M', expand: true, notes: 42 } } });
    assert.ok(codes(r).includes('bad-name'), JSON.stringify(name));
    assert.ok(codes(r).includes('bad-option'), JSON.stringify(name));
  }
});

test('R11: authored keys cannot forge expansion metadata', async () => {
  const spec = { _utypes: { r: { bogus: 42 } }, netOrigins: [['modules', 'X']], blocks: { r: { type: 'box' } }, nets: ['nope -> r.a'] };
  const r = parse(spec);
  assert.equal(r.model.blocks.r.utype, undefined);
  assert.equal(r.errors[0].path, 'nets[0]');
  const info = await inspect({ ...spec, nets: [] }, { metrics: false });
  assert.equal(info.blocks.find((b) => b.name === 'r').userType, undefined);
});

test('R12: one diagnostic per authored field, at its authored location', () => {
  const twice = parse([
    'modules:',
    '  M:',
    '    blocks:',
    '      r: {type: box, fil: blue}',
    'blocks: {u: {type: M, expand: true}, v: {type: M, expand: true}}',
  ].join('\n'));
  assert.deepEqual(twice.warnings.map((w) => [w.code, w.path, w.line, w.col]), [['unknown-key', 'modules.M.blocks.r.fil', 4, 22]]);
  const clash = parse({ modules: { M: { blocks: { r: { type: 'box' } } } }, inputs: { u: 1 }, blocks: { u: { type: 'M', expand: true } } });
  assert.deepEqual(diags(clash).filter((d) => d.startsWith('duplicate')), ['duplicate blocks.u']);
  // budget fallback keeps the authored root, whose diagnostics were already reported once
  const fallback = parse({ modules: { P: P100 }, blocks: { p: { type: 'P', expand: true, fil: 'blue' }, ...sinks }, nets: [fanLine] });
  assert.deepEqual(diags(fallback), ['module-size blocks.p', 'unknown-key blocks.p.fil']);
});

test('R13: a rejected line adds no connectivity warnings', () => {
  const spec = { modules: { M: SLICED }, inputs: { x: 4 }, blocks: { u: { type: 'M', expand: true } }, nets: ['x -> u.a'] };
  assert.deepEqual(diags(parse(spec)), ['width-mismatch nets[0]']);
  const style = { modules: { M: SLICED }, inputs: { x: 8 }, outputs: { z: 8 }, blocks: { u: { type: 'M', expand: true } }, nets: ['x -> u.a, z {oops}'] };
  assert.deepEqual(diags(parse(style)), ['bad-net-style nets[0]']);
  assertParity(style);
});
