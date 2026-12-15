import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';

const codes = (r) => r.errors.map((e) => e.code);

test('review #13: 2,200-deep module chain reports module-depth without stack overflow', () => {
  const N = 2200;
  const modules = {};
  for (let i = 0; i < N; i++) {
    modules[`A${i}`] = {
      inputs: { a: 1 },
      outputs: { y: 1 },
      blocks: { b: { type: i + 1 < N ? `A${i + 1}` : 'not' } },
      nets: ['a -> b.a', 'b.y -> y'],
    };
  }
  const r = parse({
    modules,
    inputs: { x: 1 },
    outputs: { z: 1 },
    blocks: { u: { type: 'A0' } },
    nets: ['x -> u.a', 'u.y -> z'],
  });
  assert.ok(!codes(r).includes('internal'), `must not stack-overflow: ${JSON.stringify(r.errors.slice(0, 3))}`);
  assert.ok(codes(r).includes('module-depth'));
});

test('review #14: module interface summaries are cached across all 150 referencing sub-validations', () => {
  let enumerations = 0;
  const pInputs = new Proxy({ a: 8 }, {
    ownKeys(target) {
      enumerations++;
      return Reflect.ownKeys(target);
    },
  });
  const modules = {
    P: { inputs: pInputs, outputs: { y: 8 }, blocks: { r: { type: 'reg' } }, nets: ['a -> r.d', 'r.q -> y'] },
  };
  for (let i = 0; i < 150; i++) {
    modules[`M${i}`] = {
      inputs: { a: 8 },
      outputs: { y: 8 },
      blocks: { p: { type: 'P' } },
      nets: ['a -> p.a', 'p.y -> y'],
    };
  }
  const r = parse({
    modules,
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: { u: { type: 'M0' } },
    nets: ['x -> u.a', 'u.y -> z'],
  });
  assert.deepEqual(r.errors, []);
  // P.inputs should only be enumerated a constant number of times (top-level scan + P validation + 1 iface() build + root),
  // NOT once per referencing module (was 154 before sharing _skip)
  assert.ok(enumerations < 20, `expected shared IFACES cache (<20 enumerations), got ${enumerations}`);
});
