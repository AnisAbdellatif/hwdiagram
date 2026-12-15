import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';
import { expandModules } from '../src/modules.mjs';

const codes = (r) => r.errors.map((e) => e.code);

test('C-43: __proto__ block and Object.prototype module/port names are not silently dropped', () => {
  // __proto__ in blocks with modules present must survive expandModules and be reported as bad-name
  const protoSpec = [
    'modules:',
    '  m: {inputs: {a: 1}, outputs: {y: 1}, blocks: {n: {type: not}}, nets: [a -> n.a, n.y -> y]}',
    'inputs: {x: 1}',
    'outputs: {z: 1}',
    'blocks:',
    '  __proto__: {type: not}',
    '  u: {type: m, expand: true}',
    'nets: [x -> u.a, u.y -> z]',
  ].join('\n');
  const r = parse(protoSpec);
  assert.ok(codes(r).includes('bad-name'), `expected bad-name, got ${JSON.stringify(codes(r))}`);

  // Module named constructor or port named toString should not crash or pick up Object.prototype
  const ctorSpec = [
    'modules:',
    '  constructor: {inputs: {toString: 1}, outputs: {valueOf: 1}, nets: [toString -> valueOf]}',
    'inputs: {x: 1}',
    'outputs: {z: 1}',
    'blocks: {u: {type: constructor, expand: true}}',
    'nets: [x -> u.toString, u.valueOf -> z]',
  ].join('\n');
  const r2 = parse(ctorSpec);
  assert.ok(codes(r2).includes('bad-name'));
});

test('C-51: 400 expanded sibling instances rewire cleanly without quadratic net reparsing', () => {
  const N = 400;
  const blocks = {};
  const nets = [];
  for (let i = 0; i < N; i++) {
    blocks[`u${i}`] = { type: 'stage', expand: true };
    nets.push(i === 0 ? 'x -> u0.a' : `u${i - 1}.y -> u${i}.a`);
  }
  nets.push(`u${N - 1}.y -> z`);
  const spec = {
    modules: {
      stage: {
        inputs: { a: 8 },
        outputs: { y: 8 },
        blocks: { r: { type: 'reg' } },
        nets: ['a -> r.d', 'r.q -> y'],
      },
    },
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks,
    nets,
  };
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.equal(Object.keys(r.model.blocks).length, N);
  assert.equal(r.model.nets.length, N + 1);
  assert.equal(r.model.nets[0].from, 'x');
  assert.equal(r.model.nets[0].to, 'u0/r.d');
  assert.equal(r.model.nets[N].from, `u${N - 1}/r.q`);
  assert.equal(r.model.nets[N].to, 'z');
});

test('C-55: expandModules preserves original net indices in netOrigins across vanished, split, and internal nets', () => {
  const root = {
    modules: {
      p: {
        inputs: { a: 8 },
        outputs: { y: 8 },
        blocks: { r: { type: 'reg' }, n: { type: 'not' } },
        nets: ['a -> y', 'r.q -> n.a'],
      },
    },
    inputs: { x: 8, k: 8 },
    outputs: { z: 8, w: 8 },
    blocks: { u: { type: 'p', expand: true } },
    nets: [
      'x -> u.a',    // index 0: vanishes (pass-through only)
      'u.y -> z',    // index 1: rewritten to x -> z
      'k -> w',      // index 2: untouched
    ],
  };
  const errs = [];
  const res = expandModules(root, (...args) => errs.push(args));
  assert.equal(res.nets.length, res.netOrigins.length);
  // index 0 vanished, so net 0 in output came from original index 1, net 1 from original index 2, internal net has null
  assert.deepEqual(res.netOrigins, [1, 2, null]);
  assert.equal(res.nets[0], 'x -> z');
  assert.equal(res.nets[1], 'k -> w');
  assert.equal(res.nets[2], 'u/r.q -> u/n.a');
});

test('C-12: collapsed exponential module hierarchy validates via interface summaries without materializing leaves', () => {
  // 7-level 4-way fan-out: 4^6 = 4,096 hidden leaves if expanded
  const modules = {
    m0: { inputs: { a: 8 }, outputs: { y: 8 }, blocks: { r: { type: 'reg' } }, nets: ['a -> r.d', 'r.q -> y'] },
  };
  for (let lvl = 1; lvl <= 6; lvl++) {
    const blocks = {}, nets = [];
    for (let k = 0; k < 4; k++) {
      blocks[`c${k}`] = { type: `m${lvl - 1}`, expand: true };
      nets.push(k === 0 ? 'a -> c0.a' : `c${k - 1}.y -> c${k}.a`);
    }
    nets.push('c3.y -> y');
    modules[`m${lvl}`] = { inputs: { a: 8 }, outputs: { y: 8 }, blocks, nets };
  }
  const spec = {
    modules,
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: { u: { type: 'm6' } }, // collapsed!
    nets: ['x -> u.a', 'u.y -> z'],
  };
  const t0 = performance.now();
  const r = parse(spec);
  const dt = performance.now() - t0;
  assert.deepEqual(r.errors, []);
  assert.ok(dt < 1000, `collapsed hierarchy should validate quickly, took ${dt.toFixed(1)} ms`);
});

test('C-12: expanded exponential fan-out hits module-size budget cleanly instead of OOM', () => {
  // 7-level 8-way fan-out: 8^6 = 262,144 leaves if materialized
  const modules = {
    m0: { inputs: { a: 8 }, outputs: { y: 8 }, blocks: { r: { type: 'reg' } }, nets: ['a -> r.d', 'r.q -> y'] },
  };
  for (let lvl = 1; lvl <= 6; lvl++) {
    const blocks = {}, nets = [];
    for (let k = 0; k < 8; k++) {
      blocks[`c${k}`] = { type: `m${lvl - 1}`, expand: true };
      nets.push(k === 0 ? 'a -> c0.a' : `c${k - 1}.y -> c${k}.a`);
    }
    nets.push('c7.y -> y');
    modules[`m${lvl}`] = { inputs: { a: 8 }, outputs: { y: 8 }, blocks, nets };
  }
  const spec = {
    modules,
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: { u: { type: 'm6', expand: true } },
    nets: ['x -> u.a', 'u.y -> z'],
  };
  const t0 = performance.now();
  const r = parse(spec);
  const dt = performance.now() - t0;
  assert.deepEqual(codes(r), ['module-size']);
  assert.equal(r.errors[0].path, 'blocks.u');
  assert.ok(dt < 1000, `budget rejection should be instant, took ${dt.toFixed(1)} ms`);
});

test('CI-42: many module definitions validate via scoped interface summaries and keep typo suggestions', () => {
  const modules = {};
  for (let i = 0; i < 300; i++) {
    modules[`mod_${i}`] = {
      inputs: { a: 8 },
      outputs: { y: 8 },
      blocks: { r: { type: 'reg' } },
      nets: ['a -> r.d', 'r.q -> y'],
    };
  }
  const r = parse({
    modules,
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: { u: { type: 'mod_0' } },
    nets: ['x -> u.a', 'u.y -> z'],
  });
  assert.deepEqual(r.errors, []);

  // Unknown type inside a module still gets module name suggestion
  const bad = parse({
    modules: {
      alpha: { inputs: { a: 8 }, outputs: { y: 8 }, blocks: { r: { type: 'reg' } }, nets: ['a -> r.d', 'r.q -> y'] },
      wrap: { inputs: { a: 8 }, outputs: { y: 8 }, blocks: { u: { type: 'alph' } }, nets: ['a -> u.a', 'u.y -> y'] },
    },
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: { w: { type: 'wrap' } },
    nets: ['x -> w.a', 'w.y -> z'],
  });
  const e = bad.errors.find((d) => d.code === 'block-type');
  assert.ok(e, 'expected block-type error');
  assert.equal(e.suggestion, 'alpha');
});
