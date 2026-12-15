import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { run } from '../src/cli.mjs';

const GOOD = 'inputs: {x: 8}\noutputs: {y: 8}\nblocks:\n  f: {type: box, label: F, ports: {W: [x], E: [y]}}\nnets:\n  - x -> f.x : 8\n  - f.y -> y : 8\n';
const BAD = 'blocks: nope\n';

function harness(files = {}, spawn) {
  const w = {}, o = { out: '', err: '' };
  const deps = {
    stdin: async () => files['-'] ?? '',
    stdout: { write: (s) => (o.out += s) },
    stderr: { write: (s) => (o.err += s) },
    readFile: (p) => { if (p in files) return files[p]; throw new Error('ENOENT: ' + p); },
    writeFile: (p, d) => { w[p] = d; },
    spawn: spawn ?? (() => ({ status: 0 })),
  };
  return { deps, w, o };
}

test('validate ok', async () => {
  const { deps, o } = harness({ 'a.yaml': GOOD });
  assert.equal(await run(['validate', 'a.yaml'], deps), 0);
  assert.equal(JSON.parse(o.out).ok, true);
});

test('validate errors -> 1, stdin supported', async () => {
  const { deps, o } = harness({ '-': BAD });
  assert.equal(await run(['validate', '-'], deps), 1);
  const r = JSON.parse(o.out);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length);
});

test('validate --strict fails on warnings only', async () => {
  const { parse } = await import('../src/spec.mjs');
  const specs = ['a.yaml'].map(() => GOOD);
  const { warnings } = parse(specs[0]);
  const { deps } = harness({ 'a.yaml': GOOD });
  assert.equal(await run(['validate', 'a.yaml', '--strict'], deps), warnings.length ? 1 : 0);
});

test('render stdin to stdout', async () => {
  const { deps, o } = harness({ '-': GOOD });
  assert.equal(await run(['render', '-'], deps), 0);
  assert.match(o.out, /<svg/);
});

test('render --json shape, default path', async () => {
  const { deps, o, w } = harness({ 'dir/a.yaml': GOOD });
  assert.equal(await run(['render', 'dir/a.yaml', '--json', '--png'], deps), 0);
  const r = JSON.parse(o.out);
  assert.deepEqual(r.outputs, { svg: 'dir/a.svg', png: 'dir/a.png', pdf: null });
  assert.ok(w['dir/a.svg']);
});

test('-o x.png writes no svg, uses temp', async () => {
  const { deps, o, w } = harness({ 'a.yaml': GOOD });
  assert.equal(await run(['render', 'a.yaml', '-o', 'x.png'], deps), 0);
  assert.equal(o.out, 'x.png\n');
  assert.deepEqual(Object.keys(w).filter((k) => k.endsWith('.svg') && !k.includes('rtldraw-')), []);
});

test('missing file -> 2', async () => {
  const { deps, o } = harness();
  assert.equal(await run(['render', 'nope.yaml', '--json'], deps), 2);
  assert.equal(JSON.parse(o.out).ok, false);
});

test('unknown command / bad args -> 2', async () => {
  const { deps } = harness();
  assert.equal(await run(['frob', 'a'], deps), 2);
  assert.equal(await run(['render', 'a', '--bogus'], deps), 2);
});

test('output == input refused, collisions refused', async () => {
  const { deps, w } = harness({ 'a.svg': GOOD, 'a.yaml': GOOD });
  assert.equal(await run(['render', 'a.svg', '-o', 'a.svg'], deps), 2);
  assert.equal(await run(['render', 'a.svg', '--png'], deps), 2);
  assert.deepEqual(w, {});
});

test('convert failure -> 3, not listed', async () => {
  for (const spawn of [() => ({ error: { code: 'ENOENT' }, status: null }), () => ({ status: 1, stderr: 'boom' })]) {
    const { deps, o } = harness({ 'a.yaml': GOOD }, spawn);
    assert.equal(await run(['render', 'a.yaml', '--png', '--json'], deps), 3);
    const r = JSON.parse(o.out);
    assert.equal(r.ok, false);
    assert.equal(r.errors[0].code, 'convert-failed');
    assert.match(r.errors[0].message, /install librsvg \(rsvg-convert\)/);
  }
});

test('bin --version', () => {
  assert.match(execFileSync('node', ['bin/rtldraw.mjs', '--version'], { encoding: 'utf8' }), /^\d+\.\d+\.\d+/);
});
