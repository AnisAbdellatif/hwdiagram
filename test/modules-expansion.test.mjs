import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/spec.mjs';
import { expandModules, EXPANSION } from '../src/modules.mjs';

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
  const { netOrigins } = res[EXPANSION];
  assert.equal(res.nets.length, netOrigins.length);
  // index 0 vanished, so net 0 in output came from original index 1, net 1 from original index 2, the internal net from p's nets[1]
  assert.deepEqual(netOrigins, [['nets', 1], ['nets', 2], ['modules', 'p', 'nets', 1]]);
  assert.equal(Object.keys(res).includes('netOrigins'), false);
  assert.equal(res.nets[0], 'x -> z : 8');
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

test('C-13: module-local types survive expansion when enclosing spec has no root types', () => {
  const spec = [
    'modules:',
    '  m:',
    '    types:',
    '      cell: {extends: box, fill: "#eef", ports: {W: [a], E: [y]}}',
    '      fast: {extends: cell, stroke: "#c00"}',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {c: {type: fast}}',
    '    nets: [a -> c.a, c.y -> y]',
    'inputs: {x: 8}',
    'outputs: {z: 8}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: [x -> u.a, u.y -> z]',
  ].join('\n');
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.equal(r.model.blocks['u/c'].fill, '#eef');
  assert.equal(r.model.blocks['u/c'].stroke, '#c00');
});

test('CI-22: same-named local types in different modules and root stay scoped without hijacking', () => {
  const spec = [
    'types:',
    '  cell: {extends: reg, fill: "#0f0"}',
    'modules:',
    '  m1:',
    '    types: {cell: {extends: box, fill: "#f00", ports: {W: [a], E: [y]}}}',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {c: {type: cell}}',
    '    nets: [a -> c.a, c.y -> y]',
    '  m2:',
    '    types: {cell: {extends: box, fill: "#00f", ports: {W: [a], E: [y]}}}',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {c: {type: cell}}',
    '    nets: [a -> c.a, c.y -> y]',
    'inputs: {x: 8}',
    'outputs: {z: 8}',
    'blocks:',
    '  top_r: {type: cell}',
    '  u1: {type: m1, expand: true}',
    '  u2: {type: m2, expand: true}',
    'nets: [x -> top_r.d, top_r.q -> u1.a, u1.y -> u2.a, u2.y -> z]',
  ].join('\n');
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.equal(r.model.blocks.top_r.type, 'reg');
  assert.equal(r.model.blocks.top_r.fill, '#0f0');
  assert.equal(r.model.blocks['u1/c'].type, 'box');
  assert.equal(r.model.blocks['u1/c'].fill, '#f00');
  assert.equal(r.model.blocks['u2/c'].type, 'box');
  assert.equal(r.model.blocks['u2/c'].fill, '#00f');
});

test('CI-21: groups inside module definitions are validated and preserved renamed on expansion', () => {
  const spec = [
    'modules:',
    '  m:',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks:',
    '      r1: {type: reg}',
    '      r2: {type: reg}',
    '      n: {type: not}',
    '    groups:',
    '      pipe: {label: Pipeline, fill: "#eef", members: [r1, r2]}',
    '      io_only: {members: [a]}',
    '    nets: [a -> r1.d, r1.q -> r2.d, r2.q -> n.a, n.y -> y]',
    'inputs: {x: 8}',
    'outputs: {z: 8}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: [x -> u.a, u.y -> z]',
  ].join('\n');
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.model.groups['u/pipe'], {
    name: 'u/pipe',
    label: 'Pipeline',
    members: ['u/r1', 'u/r2'],
    fill: '#eef',
  });
  assert.deepEqual(r.model.groups.u.members.sort(), ['u/n', 'u/pipe']);
  assert.equal(r.model.groups['u/io_only'], undefined);

  // Invalid group inside a module is reported at modules.<mn>.groups...
  const bad = parse([
    'modules:',
    '  m:',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {r: {type: reg}}',
    '    groups: {g: {members: [ghost]}}',
    '    nets: [a -> r.d, r.q -> y]',
    'inputs: {x: 8}',
    'outputs: {z: 8}',
    'blocks: {u: {type: m}}',
    'nets: [x -> u.a, u.y -> z]',
  ].join('\n'));
  assert.ok(codes(bad).includes('unknown-member'));
  assert.equal(bad.errors[0].path, 'modules.m.groups.g.members[0]');
});

test('C-53: expanded instance forwards label/fill/stroke/dash/layer and validates options', () => {
  const mod = [
    'modules:',
    '  m:',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {r: {type: reg}}',
    '    nets: [a -> r.d, r.q -> y]',
    'inputs: {x: 8}',
    'outputs: {z: 8}',
  ].join('\n');

  const ok = parse(`${mod}\nblocks:\n  u: {type: m, expand: true, label: "Stage 1", fill: "#eef", stroke: "#336", dash: "4 2", layer: 1, invert: [a], clocks: [], nc: []}\nnets: [x -> u.a, u.y -> z]\n`);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.model.groups.u.label, 'Stage 1');
  assert.equal(ok.model.groups.u.fill, '#eef');
  assert.equal(ok.model.groups.u.stroke, '#336');
  assert.equal(ok.model.groups.u.dash, '4 2');

  const bad = parse(`${mod}\nblocks:\n  u: {type: m, expand: true, fill: 123, lable: "typo"}\nnets: [x -> u.a, u.y -> z]\n`);
  assert.deepEqual(codes(bad), ['bad-option']);
  assert.equal(bad.errors[0].path, 'blocks.u.fill');
  assert.ok(bad.warnings.some((w) => w.code === 'unknown-key' && w.path === 'blocks.u.lable' && w.suggestion === 'label'));
});

const netsOf = (r) => r.model.nets.map((n) => `${n.from}${n.fromSlice ?? ''} -> ${n.to}${n.toSlice ?? ''}:${n.width}`).sort();

test('C-14: expanded module input checks width mismatches and infers untyped drivers on all branches', () => {
  const mod = [
    'modules:',
    '  m:',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {r: {type: reg}}',
    '    nets: [a -> r.d, r.q -> y]',
  ].join('\n');

  // 4-bit input into 8-bit module input fails on fast path (no style/label)
  const fastBad = parse(`${mod}\ninputs: {x: 4}\noutputs: {z: 8}\nblocks: {u: {type: m, expand: true}}\nnets: [x -> u.a, u.y -> z]\n`);
  assert.deepEqual(codes(fastBad), ['width-mismatch']);

  // Explicit wrong width fails on styled/labelled slow path too
  const slowBad = parse(`${mod}\ninputs: {x: 4}\noutputs: {z: 8}\nblocks: {u: {type: m, expand: true}}\nnets: ["x -> u.a : 4 din {dashed}", u.y -> z]\n`);
  assert.deepEqual(codes(slowBad), ['width-mismatch']);

  // Untyped box driver infers 8-bit width across expanded boundary with 0 warnings
  const inferred = parse(`${mod}\noutputs: {z: 8}\nblocks:\n  src: {type: box, ports: {E: [o]}}\n  u: {type: m, expand: true}\nnets: [src.o -> u.a, u.y -> z]\n`);
  assert.deepEqual(inferred.errors, []);
  assert.deepEqual(inferred.warnings, []);
  assert.equal(inferred.model.blocks.src.widths.o, 8);
  assert.equal(inferred.model.blocks['u/r'].widths.d, 8);

  // 4-bit input into 8-bit module input that slices a[3:0] inside still reports width-mismatch
  const slicedIn = parse([
    'modules:',
    '  s: {inputs: {a: 8}, outputs: {y: 4}, blocks: {n: {type: not}}, nets: ["a[3:0] -> n.a", n.y -> y]}',
    'inputs: {x: 4}',
    'outputs: {z: 4}',
    'blocks: {u: {type: s, expand: true}}',
    'nets: [x -> u.a, u.y -> z]',
  ].join('\n'));
  assert.deepEqual(codes(slicedIn), ['width-mismatch']);
});

test('C-15: clk: <module_input> on clocked blocks wires through expanded (and nested) modules', () => {
  const spec = [
    'modules:',
    '  leaf:',
    '    types: {myreg: {extends: reg, clk: myclk}}',
    '    inputs: {myclk: 1, d: 8}',
    '    outputs: {q: 8}',
    '    blocks:',
    '      r1: {type: reg, clk: myclk}',
    '      r2: {type: myreg}',
    '    nets: [d -> r1.d, r1.q -> r2.d, r2.q -> q]',
    '  wrap:',
    '    inputs: {wclk: 1, i: 8}',
    '    outputs: {o: 8}',
    '    blocks: {v: {type: leaf, expand: true}}',
    '    nets: [wclk -> v.myclk, i -> v.d, v.q -> o]',
    'inputs: {sysclk: 1, myclk: 1, x: 8}',
    'outputs: {z: 8}',
    'blocks:',
    '  u: {type: wrap, expand: true}',
    '  top_r: {type: reg, clk: myclk}',
    'nets: [sysclk -> u.wclk, x -> u.i, u.o -> top_r.d, top_r.q -> z]',
  ].join('\n');
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  // sysclk must drive u/v/r1.clk and u/v/r2.clk (NOT top-level myclk!)
  const clkNets = r.model.nets.filter((n) => n.to.endsWith('.clk')).map((n) => `${n.from} -> ${n.to}`).sort();
  assert.deepEqual(clkNets, ['myclk -> top_r.clk', 'sysclk -> u/v/r1.clk', 'sysclk -> u/v/r2.clk']);
});

test('C-52: chained pass-throughs on the same expanded instance resolve cleanly and guard cycles', () => {
  const spec = [
    'modules:',
    '  m:',
    '    inputs: {a1: 8, a2: 8}',
    '    outputs: {y1: 8, y2: 8}',
    '    blocks: {r: {type: reg}}',
    '    nets: [a1 -> r.d, r.q -> y1, a2 -> y2]',
    'inputs: {x: 8}',
    'outputs: {z: 8}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: [x -> u.a1, u.y1 -> u.a2, u.y2 -> z]',
  ].join('\n');
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(netsOf(r), ['u/r.q -> z:8', 'x -> u/r.d:8']);

  // Pure pass-through self-loop terminates cleanly with module-cycle instead of infinite recursion
  const cyc = parse([
    'modules:',
    '  pt: {inputs: {a: 8}, outputs: {y: 8}, nets: [a -> y]}',
    'outputs: {z: 8}',
    'blocks: {u: {type: pt, expand: true}}',
    'nets: [u.y -> u.a, u.y -> z]',
  ].join('\n'));
  assert.ok(codes(cyc).includes('module-cycle'));
});

test('C-54: multi-driver on pass-through module input is caught on expansion; disjoint slices pass', () => {
  const ptMod = [
    'modules:',
    '  pt: {inputs: {a: 8}, outputs: {y: 8}, nets: [a -> y]}',
  ].join('\n');

  const multi = parse(`${ptMod}\ninputs: {x1: 8, x2: 8}\noutputs: {z: 8}\nblocks: {u: {type: pt, expand: true}}\nnets: [x1 -> u.a, x2 -> u.a, u.y -> z]\n`);
  assert.ok(codes(multi).includes('multi-driver'));

  const overlap = parse(`${ptMod}\ninputs: {x1: 8, x2: 4}\noutputs: {z: 8}\nblocks: {u: {type: pt, expand: true}}\nnets: ["x1 -> u.a[7:0]", "x2 -> u.a[3:0]", u.y -> z]\n`);
  assert.ok(codes(overlap).includes('multi-driver'));

  const disjoint = parse(`${ptMod}\ninputs: {lo: 4, hi: 4}\noutputs: {z: 8}\nblocks: {u: {type: pt, expand: true}}\nnets: ["lo -> u.a[3:0]", "hi -> u.a[7:4]", u.y -> z]\n`);
  assert.deepEqual(disjoint.errors, []);
  assert.deepEqual(netsOf(disjoint), ['hi -> z[7:4]:4', 'lo -> z[3:0]:4']);
});

test('vGPT-2: explicit outer width disagreeing with declared module output width fails on expansion', () => {
  const spec = [
    'modules:',
    '  m:',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {b: {type: box, ports: {W: [i], E: [o]}}}',
    '    nets: [a -> b.i, b.o -> y]',
    'inputs: {x: 8}',
    'outputs: {z: 4}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: [x -> u.a, "u.y -> z : 4"]',
  ].join('\n');
  const r = parse(spec);
  assert.deepEqual(codes(r), ['width-mismatch']);
});

test('vGPT-3: out-of-range slices on expanded module outputs and inputs report bad-slice', () => {
  const mod = [
    'modules:',
    '  m:',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {b: {type: box, ports: {W: [i], E: [o]}}}',
    '    nets: [a -> b.i, b.o -> y]',
  ].join('\n');
  const badOut = parse(`${mod}\ninputs: {x: 8}\noutputs: {z: 4}\nblocks: {u: {type: m, expand: true}}\nnets: [x -> u.a, "u.y[11:8] -> z"]\n`);
  assert.deepEqual(codes(badOut), ['bad-slice']);

  const badIn = parse(`${mod}\ninputs: {x: 4}\noutputs: {z: 8}\nblocks: {u: {type: m, expand: true}}\nnets: ["x -> u.a[11:8]", u.y -> z]\n`);
  assert.deepEqual(codes(badIn), ['bad-slice']);
});

test('vGPT-4: malformed outer fan-out with empty target is rejected on expansion', () => {
  const spec = [
    'modules:',
    '  m:',
    '    inputs: {a: 8}',
    '    outputs: {y: 8}',
    '    blocks: {b: {type: box, ports: {W: [i], E: [o]}}}',
    '    nets: [a -> b.i, b.o -> y]',
    'inputs: {x: 8}',
    'outputs: {z: 8}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: ["x -> u.a,", u.y -> z]',
  ].join('\n');
  const r = parse(spec);
  assert.deepEqual(codes(r), ['bad-ref']);
});

test('CI-28: slices compose across expanded module inputs, outputs, targets, and pass-throughs', () => {
  // Source-side input composition: x[15:8] -> u.a with inner a[3:0] -> n.a => x[11:8] -> u/n.a
  const inComp = parse([
    'modules:',
    '  m: {inputs: {a: 8}, outputs: {y: 4}, blocks: {n: {type: not}}, nets: ["a[3:0] -> n.a", n.y -> y]}',
    'inputs: {x: 16}',
    'outputs: {z: 4}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: ["x[15:8] -> u.a", u.y -> z]',
  ].join('\n'));
  assert.deepEqual(inComp.errors, []);
  assert.deepEqual(netsOf(inComp), ['u/n.y -> z:4', 'x[11:8] -> u/n.a:4']);

  // Output-side source composition: inner r.q[15:8] -> y + outer u.y[3:0] -> z => u/r.q[11:8] -> z
  const outComp = parse([
    'modules:',
    '  m: {inputs: {a: 16}, outputs: {y: 8}, blocks: {r: {type: reg}}, nets: [a -> r.d, "r.q[15:8] -> y"]}',
    'inputs: {x: 16}',
    'outputs: {z: 4}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: [x -> u.a, "u.y[3:0] -> z"]',
  ].join('\n'));
  assert.deepEqual(outComp.errors, []);
  assert.deepEqual(netsOf(outComp), ['u/r.q[11:8] -> z:4', 'x -> u/r.d:16']);

  // Target-side output composition: inner lo -> y[3:0], hi -> y[7:4] + outer u.y -> z[15:8]
  const tgtComp = parse([
    'modules:',
    '  m:',
    '    inputs: {a: 4, b: 4}',
    '    outputs: {y: 8}',
    '    blocks: {n1: {type: not}, n2: {type: not}}',
    '    nets: [a -> n1.a, b -> n2.a, "n1.y -> y[3:0]", "n2.y -> y[7:4]"]',
    'inputs: {lo: 4, hi: 4}',
    'outputs: {z: 16}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: [lo -> u.a, hi -> u.b, "u.y -> z[15:8]"]',
  ].join('\n'));
  assert.deepEqual(tgtComp.errors, []);
  assert.deepEqual(netsOf(tgtComp), ['hi -> u/n2.a:4', 'lo -> u/n1.a:4', 'u/n1.y -> z[11:8]:4', 'u/n2.y -> z[15:12]:4']);

  // Split input drivers meeting inner sub-slice: lo -> u.a[3:0], hi -> u.a[7:4] with inner a[5:4] -> n.a => hi[1:0] -> u/n.a
  const splitIn = parse([
    'modules:',
    '  m: {inputs: {a: 8}, outputs: {y: 2}, blocks: {n: {type: not}}, nets: ["a[5:4] -> n.a", n.y -> y]}',
    'inputs: {lo: 4, hi: 4}',
    'outputs: {z: 2}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: ["lo -> u.a[3:0]", "hi -> u.a[7:4]", u.y -> z]',
  ].join('\n'));
  assert.deepEqual(splitIn.errors, []);
  assert.deepEqual(netsOf(splitIn), ['hi[1:0] -> u/n.a:2', 'u/n.y -> z:2']);

  // Pass-through slice composition: x[15:8] -> u.a, inner a[7:4] -> y, outer u.y[1:0] -> z => x[13:12] -> z
  const ptComp = parse([
    'modules:',
    '  m: {inputs: {a: 8}, outputs: {y: 4}, nets: ["a[7:4] -> y"]}',
    'inputs: {x: 16}',
    'outputs: {z: 2}',
    'blocks: {u: {type: m, expand: true}}',
    'nets: ["x[15:8] -> u.a", "u.y[1:0] -> z"]',
  ].join('\n'));
  assert.deepEqual(ptComp.errors, []);
  assert.deepEqual(netsOf(ptComp), ['x[13:12] -> z:2']);
});

test('C-55: spec diagnostics after expanded nets point at the authored net line', () => {
  const r = parse([
    'modules:',
    '  m: {inputs: {a: 1}, outputs: {y: 1}, blocks: {g: {type: not}}, nets: [a -> g.a, g.y -> y]}',
    'inputs: {x: 1}',
    'outputs: {z: 1}',
    'blocks: {u: {type: m, expand: true}, k: {type: not}}',
    'nets:',
    '  - x -> u.a',
    '  - u.y -> k.a',
    '  - k.y -> nope.a',
    '  - k.y -> z',
  ].join('\n'));
  const e = r.errors.find((d) => d.code === 'unknown-block');
  assert.ok(e, JSON.stringify(r.errors));
  assert.equal(e.line, 9);
});
