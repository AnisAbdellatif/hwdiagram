import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';
import { expandModules, EXPANSION } from '../src/modules.mjs';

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

const P8 = { inputs: { a: 8 }, outputs: { y: 8 }, nets: ['a -> y'] };
const P1 = { inputs: { a: 1 }, outputs: { y: 1 }, nets: ['a -> y'] };
const netsOf = (r) => r.model.nets.map((n) => `${n.from}${n.fromSlice ?? ''} -> ${n.to}${n.toSlice ?? ''}:${n.width}`).sort();

test('review #1: nested slice fan-out and doubling pass-through both abort at module-size budget', () => {
  // Repro 1: 100 slice drivers x 100 nets = 10,000 nets inside nested module
  const rows = (fn) => Array.from({ length: 100 }, (_, i) => fn(i));
  const P = {
    outputs: { y: 100 },
    blocks: { d: { type: 'box', ports: { E: ['q:100'] } } },
    nets: rows((i) => `d.q[${i}] -> y[${i}]`),
  };
  const M = {
    blocks: {
      p: { type: 'P', expand: true },
      ...Object.fromEntries(rows((i) => [`b${i}`, { type: 'box', ports: { W: ['a:100'] } }])),
    },
    nets: rows((i) => `p.y -> b${i}.a`),
  };
  const r1 = parse({ modules: { M, P }, blocks: { u: { type: 'M', expand: true } } });
  assert.deepEqual(codes(r1), ['module-size']);
  assert.equal(r1.errors[0].path, 'blocks.u');

  // Repro 2: 15-stage doubling pass-through (2^14 = 16,384 drivers if unbounded)
  const inputs = {}, outputs = {}, modNets = [], rootNets = ['x -> u.a0'];
  for (let i = 0; i <= 14; i++) {
    const w = 1 << i;
    inputs[`a${i}`] = w;
    outputs[`y${i}`] = w;
    modNets.push(`a${i} -> y${i}`);
    if (i < 14) {
      rootNets.push(`u.y${i} -> u.a${i + 1}[${w - 1}:0]`);
      rootNets.push(`u.y${i} -> u.a${i + 1}[${2 * w - 1}:${w}]`);
    }
  }
  rootNets.push('u.y14 -> z');
  const t0 = performance.now();
  const r2 = parse({
    modules: { D: { inputs, outputs, nets: modNets } },
    inputs: { x: 1 },
    outputs: { z: 1 << 14 },
    blocks: { u: { type: 'D', expand: true } },
    nets: rootNets,
  });
  const dt = performance.now() - t0;
  assert.deepEqual(codes(r2), ['module-size']);
  assert.equal(r2.errors[0].path, 'blocks.u');
  assert.ok(dt < 500, `doubling pass-through should abort fast, took ${dt.toFixed(1)} ms`);
});

test('review #2: sliced/unused consumers preserve original input width, slice, bad-width, and source checks', () => {
  const M = {
    inputs: { a: 8 },
    blocks: { r: { type: 'box', ports: { W: ['p'] } } },
    nets: ['a[3:0] -> r.p'],
  };

  // 4-bit block output into 8-bit module input with inner a[3:0]
  const r1 = parse({
    modules: { M },
    blocks: { b: { type: 'box', ports: { E: ['q:4'] } }, u: { type: 'M', expand: true } },
    nets: ['b.q -> u.a'],
  });
  assert.deepEqual(codes(r1), ['width-mismatch']);

  // Out-of-range outer slice x[11:4] on 8-bit x
  const r2 = parse({
    modules: { M },
    inputs: { x: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x[11:4] -> u.a'],
  });
  assert.deepEqual(codes(r2), ['bad-slice']);

  // Negative explicit width : -3
  const r3 = parse({
    modules: { M },
    inputs: { x: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a : -3'],
  });
  assert.deepEqual(codes(r3), ['bad-width']);

  // Unused module input must not erase unknown source endpoint
  const U = { inputs: { a: 8 }, outputs: { y: 8 }, blocks: { c: { type: 'const' } }, nets: ['c.y -> y : 8'] };
  const r4 = parse({
    modules: { U },
    outputs: { z: 8 },
    blocks: { u: { type: 'U', expand: true } },
    nets: ['ghost -> u.a', 'u.y -> z'],
  });
  assert.deepEqual(codes(r4), ['unknown-endpoint']);
  assert.equal(r4.errors[0].path, 'nets[0]');
});

test('review #3: split or partially driven outputs validate full declared port width against destination', () => {
  // Partially driven 8-bit output -> 4-bit z
  const r1 = parse({
    modules: { M: P8 },
    inputs: { x: 4 },
    outputs: { z: 4 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a[3:0]', 'u.y -> z'],
  });
  assert.deepEqual(codes(r1), ['width-mismatch']);
  assert.equal(r1.errors[0].path, 'nets[1]');

  // Fully driven split 8-bit output (y[3:0] + y[7:4]) -> 16-bit z
  const S = {
    inputs: { lo: 4, hi: 4 },
    outputs: { y: 8 },
    blocks: { n1: { type: 'not' }, n2: { type: 'not' } },
    nets: ['lo -> n1.a', 'hi -> n2.a', 'n1.y -> y[3:0]', 'n2.y -> y[7:4]'],
  };
  const r2 = parse({
    modules: { S },
    inputs: { lo: 4, hi: 4 },
    outputs: { z: 16 },
    blocks: { u: { type: 'S', expand: true } },
    nets: ['lo -> u.lo', 'hi -> u.hi', 'u.y -> z'],
  });
  assert.deepEqual(codes(r2), ['width-mismatch']);
  assert.equal(r2.errors[0].path, 'nets[2]');
});

test('review #4: multi-driver detection is independent of expanded block declaration order', () => {
  const mk = (blocks) => parse({
    modules: { M: P1 },
    inputs: { x: 1 },
    outputs: { z: 1 },
    blocks,
    nets: ['d.y -> u.a', 'x -> u.a', 'u.y -> z'],
  });
  const du = mk({ d: { type: 'M', expand: true }, u: { type: 'M', expand: true } });
  const ud = mk({ u: { type: 'M', expand: true }, d: { type: 'M', expand: true } });
  assert.deepEqual(codes(du), ['multi-driver']);
  assert.deepEqual(codes(ud), ['multi-driver']);
});

test('review #5: acyclic disjoint bit routing through the same pass-through port succeeds', () => {
  const r = parse({
    modules: { M: P8 },
    inputs: { x: 4 },
    outputs: { z: 4 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a[3:0]', 'u.y[3:0] -> u.a[7:4]', 'u.y[7:4] -> z'],
  });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(netsOf(r), ['x -> z:4']);
});

test('review #6: nested pass-through cycle reports module-cycle at module definition path', () => {
  const M = {
    outputs: { y: 1 },
    blocks: { d: { type: 'P', expand: true } },
    nets: ['d.y -> d.a', 'd.y -> y'],
  };
  const r = parse({
    modules: { P: P1, M },
    outputs: { z: 1 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['u.y -> z'],
  });
  assert.deepEqual(codes(r), ['module-cycle']);
  assert.equal(r.errors[0].path, 'modules.M.nets[0]');
});

test('review #7: slash-containing block inside a module is not silently overwritten by nested expansion', () => {
  const P = { blocks: { b: { type: 'box', label: 'win' } } };
  const M = {
    blocks: {
      'n/b': { type: 'box', label: 'lost' },
      n: { type: 'P', expand: true },
    },
  };
  const r = parse({
    modules: { P, M },
    blocks: { u: { type: 'M', expand: true } },
  });
  assert.deepEqual(codes(r), ['duplicate']);
  assert.equal(r.errors[0].path, 'modules.M.blocks.n/b');
});

test('review #11: pass-through source error points at the authored upstream net and line', () => {
  const r = parse([
    'modules:',
    '  M: {inputs: {a: 8}, outputs: {y: 8}, nets: [a -> y]}',
    'outputs: {z: 8}',
    'blocks: {u: {type: M, expand: true}}',
    'nets:',
    '  - bad -> u.a',
    '  - u.y -> z',
  ].join('\n'));
  assert.deepEqual(codes(r), ['unknown-endpoint']);
  assert.equal(r.errors[0].path, 'nets[0]');
  assert.equal(r.errors[0].line, 6);
});

test('review #12: expanded instance matches collapsed block validation, forwards nested warnings, no bogus groups.u errors', () => {
  // Invalid size, notes, ports, stroke, layer on expanded instance
  const r1 = parse({
    modules: { M: P8 },
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: {
      u: { type: 'M', expand: true, size: [5000, 10], notes: 22, ports: { S: 'abc' }, stroke: 'notacolor', layer: 5000 },
    },
    nets: ['x -> u.a', 'u.y -> z'],
  });
  assert.ok(r1.errors.some((e) => e.path === 'blocks.u.size' && e.code === 'bad-option'));
  assert.ok(r1.errors.some((e) => e.path === 'blocks.u.notes' && e.code === 'bad-option'));
  assert.ok(r1.errors.some((e) => e.path === 'blocks.u.ports.S' && e.code === 'bad-structure'));
  assert.ok(r1.errors.some((e) => e.path === 'blocks.u.stroke' && e.code === 'bad-option'));
  assert.ok(r1.errors.some((e) => e.path === 'blocks.u.layer' && e.code === 'bad-layout'));
  assert.ok(!r1.errors.some((e) => e.path.startsWith('groups.u')), `must not leak errors to groups.u: ${JSON.stringify(r1.errors)}`);

  // Expanded child with unknown key warning inside M forwards warning at modules.M.blocks.c.fil
  const r2 = parse({
    modules: {
      P: P8,
      M: {
        inputs: { a: 8 },
        outputs: { y: 8 },
        blocks: { c: { type: 'P', expand: true, fil: 'blue' } },
        nets: ['a -> c.a', 'c.y -> y'],
      },
    },
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a', 'u.y -> z'],
  });
  assert.deepEqual(r2.errors, []);
  assert.ok(r2.warnings.some((w) => w.code === 'unknown-key' && w.path === 'modules.M.blocks.c.fil'));
});

test('review #15: shared fan-out to 1,500 expanded siblings runs linearly in a single pass', () => {
  const N = 1500;
  const blocks = {};
  const targets = [];
  for (let i = 0; i < N; i++) {
    blocks[`u${i}`] = { type: 'M', expand: true };
    targets.push(`u${i}.a`);
  }
  const spec = {
    modules: { M: { inputs: { a: 8 }, blocks: { b: { type: 'box', ports: { W: ['p'] } } }, nets: ['a -> b.p'] } },
    inputs: { x: 8 },
    blocks,
    nets: [`x -> ${targets.join(', ')}`],
  };
  const t0 = performance.now();
  const r = parse(spec);
  const dt = performance.now() - t0;
  assert.deepEqual(r.errors, []);
  assert.equal(r.model.nets.length, N);
  assert.ok(dt < 2000, `shared fan-out to ${N} siblings should be linear, took ${dt.toFixed(1)} ms`);
});

test('review #8: global clock: implicit hides module clk port instead of breaking with unknown-port', () => {
  const M = {
    inputs: { c: 1, d: 8 },
    outputs: { q: 8 },
    blocks: { r: { type: 'reg', clk: 'c' } },
    nets: ['d -> r.d', 'r.q -> q'],
  };
  const r = parse({
    clock: 'implicit',
    modules: { M },
    inputs: { sys: 1, x: 8 },
    outputs: { z: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['sys -> u.c', 'x -> u.d', 'u.q -> z'],
  });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(netsOf(r), ['u/r.q -> z:8', 'x -> u/r.d:8']);
});

test('review #9: module-local types are private, report warnings at module path, and expose original name via expansion metadata', () => {
  // Root block referencing M/T must fail with block-type (not resolve private type)
  const r1 = parse({
    modules: {
      M: {
        types: { T: { label: 'private', fil: 'red' } },
        blocks: { l: { type: 'T' } },
      },
    },
    blocks: {
      u: { type: 'M', expand: true },
      r: { type: 'M/T' },
    },
  });
  assert.deepEqual(codes(r1), ['block-type']);
  assert.equal(r1.errors[0].path, 'blocks.r.type');
  // an error in the authored root stops expansion; without it the private type reaches the expanded block
  assert.equal(r1.model.blocks['u/l'], undefined);
  const ok = parse({ modules: { M: { types: { T: { label: 'private' } }, blocks: { l: { type: 'T' } } } }, blocks: { u: { type: 'M', expand: true } } });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.model.blocks['u/l'].label, 'private');
  // Typo warning must be at modules.M.types.T.fil, NOT types.M/T.fil
  assert.ok(r1.warnings.some((w) => w.code === 'unknown-key' && w.path === 'modules.M.types.T.fil'));
  assert.ok(!r1.warnings.some((w) => w.path.startsWith('types.M/T')));

  // expandModules exposes original local type name via Symbol-keyed metadata without mutating root.types
  const errs = [];
  const expanded = expandModules({
    modules: { M: { types: { T: { label: 'private' } }, blocks: { l: { type: 'T' } } } },
    blocks: { u: { type: 'M', expand: true } },
  }, (...a) => errs.push(a));
  assert.equal(expanded.types, undefined);
  assert.equal(expanded[EXPANSION].utypes.get('u/l'), 'T');
  assert.deepEqual(Object.keys(expanded).filter((k) => k.startsWith('_')), []);
});

test('review #10: numeric-leading labels stay labels across sliced expansion and invalid {style} stays bad-net-style', () => {
  const M = {
    inputs: { a: 8 },
    blocks: { r: { type: 'box', ports: { W: ['p'] } } },
    nets: ['a[3:0] -> r.p'],
  };

  // "8 2026 payload" -> width 4, label "2026 payload" (not width 2026!)
  const r1 = parse({
    modules: { M },
    inputs: { x: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a : 8 2026 payload'],
  });
  assert.deepEqual(r1.errors, []);
  assert.equal(r1.model.nets[0].width, 4);
  assert.equal(r1.model.nets[0].label, '2026 payload');

  // "8 4 bits" -> width 4, label "4 bits" (not "bits"!)
  const r2 = parse({
    modules: { M },
    inputs: { x: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a : 8 4 bits'],
  });
  assert.deepEqual(r2.errors, []);
  assert.equal(r2.model.nets[0].width, 4);
  assert.equal(r2.model.nets[0].label, '4 bits');

  // "x -> u.a {oops}" must still report bad-net-style (not turn into label "{oops}")
  const MPlain = {
    inputs: { a: 8 },
    blocks: { r: { type: 'box', ports: { W: ['p'] } } },
    nets: ['a -> r.p'],
  };
  const r3 = parse({
    modules: { M: MPlain },
    inputs: { x: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a {oops}'],
  });
  assert.deepEqual(codes(r3), ['bad-net-style']);

  // Valid Verilog concatenation label ": 8 {hdr, data}" survives expansion
  const r4 = parse({
    modules: { M: MPlain },
    inputs: { x: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a : 8 {hdr, data}'],
  });
  assert.deepEqual(r4.errors, []);
  assert.equal(r4.model.nets[0].label, '{hdr, data}');
});

test('review #16: pure pass-through expansion omits empty wrapper group and prunes enclosing group references', () => {
  const r1 = parse({
    modules: { M: P8 },
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: { u: { type: 'M', expand: true } },
    nets: ['x -> u.a', 'u.y -> z'],
  });
  assert.deepEqual(r1.errors, []);
  assert.deepEqual(r1.warnings, []);
  assert.equal(r1.model.groups.u, undefined);
  assert.deepEqual(netsOf(r1), ['x -> z:8']);

  // Enclosing group referencing both a real block and a pure pass-through prunes u cleanly
  const r2 = parse({
    modules: { M: P8 },
    inputs: { x: 8 },
    outputs: { z: 8 },
    blocks: { u: { type: 'M', expand: true }, k: { type: 'reg' } },
    groups: { top: { members: ['k'], groups: ['pt_only'] }, pt_only: { members: ['u'] } },
    nets: ['x -> u.a', 'u.y -> k.d', 'k.q -> z'],
  });
  assert.deepEqual(r2.errors, []);
  assert.deepEqual(r2.warnings, []);
  assert.deepEqual(r2.model.groups.top.members, ['k']);
  assert.equal(r2.model.groups.pt_only, undefined);
});
