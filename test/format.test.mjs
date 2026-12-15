import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatSpec } from '../src/format.mjs';
import * as api from '../src/index.mjs';
import { parse } from '../src/spec.mjs';
import { run } from '../src/cli.mjs';

function harness(files = {}) {
  const w = {}, o = { out: '', err: '' };
  const deps = {
    stdin: async () => files['-'] ?? '',
    stdout: { write: (s) => (o.out += s) },
    stderr: { write: (s) => (o.err += s) },
    readFile: (p) => { if (p in files) return files[p]; throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' }); },
    writeFile: (p, d) => { w[p] = d; files[p] = d; },
    spawn: () => ({ status: 0 }),
  };
  return { deps, w, o };
}

test('formatSpec and format are exported from api/index', () => {
  assert.equal(api.formatSpec, formatSpec);
  assert.equal(api.format, formatSpec);
});

test('canonical key ordering, unknown keys preserved, comments kept, idempotent', () => {
  const input = [
    '# net section',
    'nets:',
    '  - x  ->  f.x , g.x :  8  # bus',
    'custom_a: 1',
    '# block section',
    'blocks:',
    '  f: {type: box, ports: {S: [s], E: [y], W: [x]}}',
    'outputs: {y: 8}',
    'inputs: {x: 8}',
    '# title comment',
    'title: demo',
    'custom_b: 2',
    '',
  ].join('\n');

  const r1 = formatSpec(input);
  assert.equal(r1.ok, true);
  assert.equal(r1.changed, true);
  assert.deepEqual(r1.fixes, []);

  // Top-level order: title, inputs, outputs, blocks, nets, custom_a, custom_b
  const keys = r1.text.split('\n').filter((l) => /^[a-z_]+:/.test(l)).map((l) => l.split(':')[0]);
  assert.deepEqual(keys, ['title', 'inputs', 'outputs', 'blocks', 'nets', 'custom_a', 'custom_b']);

  // Comments preserved
  assert.ok(r1.text.includes('# title comment'));
  assert.ok(r1.text.includes('# block section'));
  assert.ok(r1.text.includes('# net section'));
  assert.ok(r1.text.includes('# bus'));

  // Port sides ordered W, E, S and net whitespace normalized
  assert.match(r1.text, /ports: \{ W: \[ x \], E: \[ y \], S: \[ s \] \}/);
  assert.ok(r1.text.includes('"x -> f.x, g.x : 8"'));

  // Idempotent
  const r2 = formatSpec(r1.text);
  assert.equal(r2.ok, true);
  assert.equal(r2.changed, false);
  assert.equal(r2.text, r1.text);
});

test('invalid YAML and non-map YAML handling', () => {
  const bad = formatSpec('inputs: [1, 2\n');
  assert.equal(bad.ok, false);
  assert.equal(bad.changed, false);
  assert.equal(bad.text, 'inputs: [1, 2\n');
  assert.ok(bad.errors.length > 0);
  assert.equal(bad.errors[0].code, 'yaml');

  const nonMap = formatSpec('- 1\n- 2\n');
  assert.equal(nonMap.ok, true);
  assert.equal(nonMap.changed, false);
  assert.equal(nonMap.text, '- 1\n- 2\n');
});

test('formats examples/gain_control.yaml and examples/fsm.yaml without breaking validation', () => {
  for (const rel of ['../examples/gain_control.yaml', '../examples/fsm.yaml']) {
    const raw = readFileSync(new URL(rel, import.meta.url), 'utf8');
    const r1 = formatSpec(raw);
    assert.equal(r1.ok, true, rel);
    const p = parse(r1.text);
    assert.deepEqual(p.errors, [], rel);
    // Idempotency
    const r2 = formatSpec(r1.text);
    assert.equal(r2.changed, false, `${rel} second pass should be unchanged`);
  }
});

test('FSM transition whitespace and style normalization keeps labels and styles intact', () => {
  const input = [
    'transitions:',
    '  - IDLE  ->  START :  rx == 0   { dashed , color=#888 }',
    '  - "START -> DATA : a, b { color = #c00 , thick }"',
    'states:',
    '  IDLE: {initial: true}',
    '  START: {}',
    '  DATA: {}',
    'mode: fsm',
    '',
  ].join('\n');

  const r = formatSpec(input, { fix: true });
  assert.equal(r.ok, true);
  assert.ok(r.fixes.some((f) => f.code === 'quote-net' && f.path === 'transitions[0]'));
  assert.ok(r.text.includes('"IDLE -> START : rx == 0 {dashed, color=#888}"'));
  assert.ok(r.text.includes('"START -> DATA : a, b {color=#c00, thick}"'));
  assert.deepEqual(parse(r.text).errors, []);
  assert.equal(formatSpec(r.text, { fix: true }).changed, false);
});

test('--fix transforms: wrap-port-list, normalize-side, quote-net, dedupe-port, fix-key-typo', () => {
  const input = [
    'bloks:',
    '  b:',
    '    type: box',
    '    labe: MyBox',
    '    ports:',
    '      east: [out, out]',
    '      west: clk',
    '  o:',
    '    type: op',
    '    binar: true',
    'types:',
    '  mybox:',
    '    ports:',
    '      south: [rst, rst]',
    '      n: en',
    'layout:',
    '  directon: right',
    'groups:',
    '  g1:',
    '    member: [b]',
    'inputs: {clk: 1, x: 8}',
    'outputs: {y: 8}',
    'nets:',
    '  - clk -> b.clk : 1',
    '',
  ].join('\n');

  // Without fix: only formatting (no wrap-port-list, no dedupe-port, no fix-key-typo, fixes empty)
  const noFix = formatSpec(input, { fix: false });
  assert.equal(noFix.ok, true);
  assert.deepEqual(noFix.fixes, []);
  assert.ok(noFix.text.includes('bloks:'));

  // With fix: all unambiguous transforms apply
  const r = formatSpec(input, { fix: true });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);

  const codes = new Set(r.fixes.map((f) => f.code));
  assert.ok(codes.has('fix-key-typo'));
  assert.ok(codes.has('normalize-side'));
  assert.ok(codes.has('wrap-port-list'));
  assert.ok(codes.has('dedupe-port'));
  assert.ok(codes.has('quote-net'));

  assert.ok(r.text.includes('blocks:'));
  assert.ok(r.text.includes('label: MyBox'));
  assert.ok(r.text.includes('binary: true'));
  assert.ok(r.text.includes('direction: right'));
  assert.ok(r.text.includes('members: [ b ]'));
  assert.ok(r.text.includes('W: [ clk ]'));
  assert.ok(r.text.includes('E: [ out ]'));
  assert.ok(r.text.includes('N: [ en ]'));
  assert.ok(r.text.includes('S: [ rst ]'));
  assert.ok(r.text.includes('"clk -> b.clk : 1"'));

  // Idempotent on second pass
  const r2 = formatSpec(r.text, { fix: true });
  assert.equal(r2.changed, false);
  assert.deepEqual(r2.fixes, []);
});

test('--fix state key typo correction', () => {
  const input = 'mode: fsm\nstates:\n  S0:\n    initia: true\n    acceptin: true\ntransitions:\n  - S0 -> S0\n';
  const r = formatSpec(input, { fix: true });
  assert.equal(r.ok, true);
  assert.ok(r.text.includes('initial: true'));
  assert.ok(r.text.includes('accepting: true'));
  assert.deepEqual(parse(r.text).errors, []);
});

test('--fix does NOT rewrite distance>=2 typos, ambiguous typos, existing targets, or user names', () => {
  const input = [
    'inputs: {clkk: 8}',
    'outputs: {outp: 8}',
    'blocks:',
    '  my_blk:',
    '    type: split',
    '    label: ok',
    '    labe: duplicate_target',
    '    labxx: dist2',
    '    prts: [4, 4]',
    '    ports:',
    '      W: [in_port]',
    'nets:',
    '  - "clkk -> my_blk.in_port : 8"',
    '',
  ].join('\n');

  const r = formatSpec(input, { fix: true });
  assert.equal(r.ok, true);
  // None of the unsafe/ambiguous keys or user names should be rewritten
  assert.deepEqual(r.fixes, []);
  assert.ok(r.text.includes('clkk: 8'));
  assert.ok(r.text.includes('outp: 8'));
  assert.ok(r.text.includes('my_blk:'));
  assert.ok(r.text.includes('in_port'));
  assert.ok(r.text.includes('labe: duplicate_target'));
  assert.ok(r.text.includes('labxx: dist2'));
  assert.ok(r.text.includes('prts: [ 4, 4 ]'));
});

test('CLI fmt: stdout, -w, --check, --fix, --json, stdin error', async () => {
  const messy = 'nets:\n  - a -> f.a : 8\ninputs: {a: 8}\nblocks:\n  f: {type: box, labe: F, ports: {west: a}}\n';

  // stdout plain
  {
    const { deps, o } = harness({ 'a.yaml': messy });
    assert.equal(await run(['fmt', 'a.yaml'], deps), 0);
    assert.ok(o.out.startsWith('inputs:'));
  }

  // stdout --json with --fix
  {
    const { deps, o } = harness({ 'a.yaml': messy });
    assert.equal(await run(['fmt', 'a.yaml', '--fix', '--json'], deps), 0);
    const j = JSON.parse(o.out);
    assert.equal(j.ok, true);
    assert.equal(j.changed, true);
    assert.ok(j.fixes.length >= 3);
    assert.ok(j.text.includes('label: F'));
    assert.ok(j.text.includes('W: [ a ]'));
  }

  // --check on unformatted -> exit 1; on formatted -> exit 0
  {
    const { deps, o } = harness({ 'a.yaml': messy });
    assert.equal(await run(['fmt', 'a.yaml', '--check'], deps), 1);
    assert.match(o.err, /needs formatting/);

    const clean = formatSpec(messy).text;
    const h2 = harness({ 'a.yaml': clean });
    assert.equal(await run(['fmt', 'a.yaml', '--check', '--json'], h2.deps), 0);
    assert.deepEqual(JSON.parse(h2.o.out), { ok: true, changed: false, fixes: [] });
  }

  // -w writes file in place and is idempotent
  {
    const { deps, w, o } = harness({ 'a.yaml': messy });
    assert.equal(await run(['fmt', 'a.yaml', '-w', '--fix'], deps), 0);
    assert.equal(o.out, 'a.yaml\n');
    assert.ok(w['a.yaml'].includes('label: F'));

    // Second run with -w --json reports changed: false
    const h2 = harness({ 'a.yaml': w['a.yaml'] });
    assert.equal(await run(['fmt', 'a.yaml', '-w', '--fix', '--json'], h2.deps), 0);
    assert.equal(JSON.parse(h2.o.out).changed, false);
    assert.equal(h2.w['a.yaml'], undefined);
  }

  // -w with stdin '-' -> exit 2
  {
    const { deps, o } = harness({ '-': messy });
    assert.equal(await run(['fmt', '-', '-w'], deps), 2);
    assert.match(o.err, /--write requires a file path/);
  }

  // invalid YAML -> exit 1
  {
    const { deps, o } = harness({ 'bad.yaml': 'inputs: [1\n' });
    assert.equal(await run(['fmt', 'bad.yaml', '--json'], deps), 1);
    const j = JSON.parse(o.out);
    assert.equal(j.ok, false);
    assert.equal(j.errors[0].code, 'yaml');
  }
});

test('CLI validate --fix repairs file in place and passes validation', async () => {
  const broken = [
    'inputs: {x: 8}',
    'outputs: {y: 8}',
    'blocks:',
    '  f:',
    '    type: box',
    '    labe: F',
    '    ports:',
    '      west: x',
    '      east: [y, y]',
    'nets:',
    '  - x -> f.x : 8',
    '  - f.y -> y : 8',
    '',
  ].join('\n');

  // Fails without --fix
  {
    const { deps, o } = harness({ 'a.yaml': broken });
    assert.equal(await run(['validate', 'a.yaml'], deps), 1);
    assert.equal(JSON.parse(o.out).ok, false);
  }

  // Succeeds with --fix and writes back to file
  {
    const { deps, w, o } = harness({ 'a.yaml': broken });
    assert.equal(await run(['validate', 'a.yaml', '--fix'], deps), 0);
    const r = JSON.parse(o.out);
    assert.equal(r.ok, true);
    assert.equal(r.fixed, true);
    assert.ok(r.fixes.length >= 4);
    assert.ok(w['a.yaml']);
    assert.deepEqual(parse(w['a.yaml']).errors, []);
  }

  // Works on stdin without writing
  {
    const { deps, w, o } = harness({ '-': broken });
    assert.equal(await run(['validate', '-', '--fix'], deps), 0);
    assert.equal(JSON.parse(o.out).ok, true);
    assert.deepEqual(w, {});
  }
});
