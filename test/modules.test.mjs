import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/spec.mjs';
import { render } from '../src/api.mjs';

const MOD = `modules:
  m:
    inputs: {a: 8, en: 1}
    outputs: {y: 8, t: 8}
    blocks:
      r: {type: reg, en: true}
      n: {type: not}
    nets:
      - a -> r.d, n.a
      - en -> r.en
      - r.q -> y
      - a -> t
`;
const codes = (r) => r.errors.map((e) => e.code);
const nets = (r) => r.model.nets.map((n) => `${n.from}${n.fromSlice ?? ''} -> ${n.to}${n.toSlice ?? ''}:${n.width}`).sort();

test('collapsed instance: box with module ports, widths and directions', () => {
  const r = parse(`${MOD}inputs: {x: 8, e: 1}\noutputs: {z: 8}\nblocks: {u: {type: m}}\nnets: [x -> u.a, e -> u.en, u.y -> z]\n`);
  assert.deepEqual(r.errors, []);
  const u = r.model.blocks.u;
  assert.equal(u.type, 'box'); assert.equal(u.utype, 'm'); assert.equal(u.label, 'm');
  assert.deepEqual(u.ports, { W: ['a', 'en'], E: ['y', 't'], N: [], S: [] });
  assert.deepEqual(u.widths, { a: 8, en: 1, y: 8, t: 8 });
  assert.deepEqual(u.portDirs, { a: 'in', en: 'in', y: 'out', t: 'out' });
  const bad = parse(`${MOD}inputs: {x: 8}\noutputs: {z: 8}\nblocks: {u: {type: m}}\nnets: [u.a -> z, x -> u.y]\n`);
  assert.deepEqual(codes(bad), ['direction', 'direction']);
});

test('expanded instance: renamed blocks, group, fan-out and pass-through rewiring, width inference', () => {
  const r = parse(`${MOD}inputs: {x: 8, e: 1}\noutputs: {z: 8, w: 8}\nblocks:\n  u: {type: m, expand: true}\n  k: {type: op}\ngroups: {top: {members: [u, k]}}\nnets: ["x -> u.a, k.a", e -> u.en, u.y -> z, u.t -> w]\n`);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(Object.keys(r.model.blocks).sort(), ['k', 'u/n', 'u/r']);
  assert.deepEqual(r.model.groups.u, { name: 'u', label: 'u: m', members: ['u/r', 'u/n'] });
  assert.equal(r.model.parent.u, 'top');
  assert.deepEqual(nets(r), ['e -> u/r.en:1', 'u/r.q -> z:8', 'x -> k.a:8', 'x -> u/n.a:8', 'x -> u/r.d:8', 'x -> w:8']);
  assert.equal(r.model.blocks['u/r'].widths.q, 8);   // inferred through the expanded module
});

test('nested and slice-carrying expansion', () => {
  const spec = `${MOD}  w:\n    inputs: {i: 8}\n    outputs: {o: 8}\n    blocks: {v: {type: m, expand: true}}\n    nets: [i -> v.a, v.y -> o]\n` +
    `inputs: {x: 16}\noutputs: {z: 4}\nblocks: {u: {type: w, expand: true}}\nnets: ["x[7:0] -> u.i", "u.o[3:0] -> z"]\n`;
  const r = parse(spec);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(nets(r).filter((n) => n.startsWith('x') || n.includes('z')), ['u/v/r.q[3:0] -> z:4', 'x[7:0] -> u/v/n.a:8', 'x[7:0] -> u/v/r.d:8']);
  assert.deepEqual(r.model.groups['u/v'].members, ['u/v/r', 'u/v/n']);
  assert.deepEqual(r.model.groups.u.members, ['u/v']);
});

test('module errors', () => {
  const io = 'inputs: {x: 8}\noutputs: {z: 8}\n';
  assert.deepEqual(codes(parse(`${MOD}${io}blocks: {u: {type: m, expand: true}}\nnets: [x -> u.nope, u.y -> z]\n`)), ['unknown-port']);
  const cyc = parse('modules:\n  p: {inputs: {a: 1}, blocks: {q: {type: q}}, nets: [a -> q.a]}\n  q: {inputs: {a: 1}, blocks: {p: {type: p}}}\nblocks: {u: {type: p}}\n');
  assert.ok(codes(cyc).includes('module-cycle'));
  const sl = parse(`modules:\n  s:\n    inputs: {a: 8}\n    outputs: {y: 4}\n    blocks: {n: {type: not}}\n    nets: ["a[3:0] -> n.a", n.y -> y]\n${io}blocks: {u: {type: s, expand: true}}\nnets: ["x -> u.a[7:0]", "u.y -> z[3:0]"]\n`);
  assert.deepEqual(sl.errors, []);
  assert.deepEqual(nets(sl), ['u/n.y -> z[3:0]:4', 'x[3:0] -> u/n.a:4']);
  const inner = parse(`modules:\n  b:\n    inputs: {a: 8}\n    outputs: {y: 8}\n    blocks: {n: {type: nope}}\n    nets: [a -> n.a, n.y -> y]\n${io}blocks: {u: {type: b, expand: true}}\nnets: [x -> u.a, u.y -> z]\n`);
  const e = inner.errors.find((d) => d.code === 'block-type');
  assert.equal(e.path, 'modules.b.blocks.n.type'); assert.equal(e.line, 5);
  assert.equal(inner.errors.filter((d) => d.code === 'block-type').length, 1);   // a broken module stays collapsed
  assert.deepEqual(codes(parse('types: {m: {}}\nmodules: {m: {inputs: {a: 1}}, reg: {inputs: {a: 1}}}\nblocks: {u: {type: m}}\n')), ['duplicate', 'bad-type-def']);
  assert.deepEqual(codes(parse('modules: {m: {theme: dark}}\nblocks: {u: {type: m}}\n')), ['bad-module']);
  assert.ok(codes(parse(`${MOD}states: {A: null}\n`)).includes('mixed-mode'));
});

test('examples/modules.yaml renders clean', async () => {
  const r = await render(readFileSync(new URL('../examples/modules.yaml', import.meta.url), 'utf8'));
  assert.deepEqual([r.errors, r.warnings], [[], []]);
  assert.ok(r.svg.includes('fa1: fa'));
});
