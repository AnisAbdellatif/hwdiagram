import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, linkSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import path from 'node:path';
import { run } from '../src/cli.mjs';

const wire = 'inputs: {a: 1}\noutputs: {q: 1}\nnets: ["a -> q"]\n';
const warning = wire.replace('q: 1', 'q: 1, unused: 1');
const typo = 'blocks: {f: {type: box, labl: Hello}}';
const netlist = (bits = [1]) => JSON.stringify({ modules: { m: { ports: {
  a: { direction: 'input', bits }, q: { direction: 'output', bits },
} } } });

function workspace(t) {
  const dir = mkdtempSync('.io-test-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name) => path.join(dir, name);
}

async function cli(args, deps = {}) {
  let out = '', err = '';
  const exit = await run(args, {
    stdout: { write(s) { out += s; } }, stderr: { write(s) { err += s; } }, ...deps,
  });
  return { exit, out, err, json: () => JSON.parse(out) };
}

test('import protects input, linked aliases and previous output on failure', async (t) => {
  const p = workspace(t);
  writeFileSync(p('a.json'), netlist());
  linkSync(p('a.json'), p('b'));
  symlinkSync('a.json', p('c'));
  for (const dest of ['a.json', 'b', 'c']) {
    const r = await cli(['import', p('a.json'), '-o', p(dest), '--json']);
    assert.equal(r.json().errors[0].code, 'output-collision');
  }
  assert.equal(readFileSync(p('a.json'), 'utf8'), netlist());
  writeFileSync(p('prev.yaml'), 'old');
  const r = await cli(['import', '-', '-o', p('prev.yaml')], { stdin: async () => netlist([]) });
  assert.equal(r.exit, 1);
  assert.match(r.err, /empty-spec/);
  assert.match(r.out, /title: m/);
  assert.equal(readFileSync(p('prev.yaml'), 'utf8'), 'old');
});

test('import resolves bundled schema and JSON-only validation uses object paths', async (t) => {
  const p = workspace(t);
  const target = p('spec.yaml');
  const r = await cli(['import', '-', '-o', target], { stdin: async () => netlist() });
  assert.equal(r.exit, 0);
  const header = readFileSync(target, 'utf8').match(/^# yaml-language-server: \$schema=(.*)/)[1];
  assert.equal(path.resolve(path.dirname(target), header), path.resolve('schema/hwdiagram.schema.json'));
  const bad = await cli(['import', '-', '--json'], { stdin: async () => netlist([]) });
  assert.equal(bad.json().errors[0].line, null);
});

test('render and watch reject aliases of spec or config before writing', async (t) => {
  const p = workspace(t);
  writeFileSync(p('a.yaml'), wire);
  writeFileSync(p('config'), 'theme: dark');
  linkSync(p('config'), p('config.svg'));
  symlinkSync('a.yaml', p('a.svg'));
  for (const cmd of ['render', 'watch']) for (const dest of ['a.svg', 'config.svg']) {
    const r = await cli([cmd, p('a.yaml'), '--config', p('config'), '-o', p(dest), '--json'], { signal: AbortSignal.abort() });
    assert.equal(r.exit, 2);
    assert.equal(r.json().errors[0].code, 'output-collision');
  }
  assert.equal(readFileSync(p('a.yaml'), 'utf8'), wire);
  assert.equal(readFileSync(p('config'), 'utf8'), 'theme: dark');
});

test('fmt replaces atomically through a symlink and init refuses dangling links', async (t) => {
  const p = workspace(t);
  writeFileSync(p('a'), wire, { mode: 0o600 });
  linkSync(p('a'), p('old'));
  symlinkSync('a', p('alias'));
  assert.equal((await cli(['fmt', p('alias'), '-w'])).exit, 0);
  assert.ok(lstatSync(p('alias')).isSymbolicLink());
  assert.equal(readFileSync(p('old'), 'utf8'), wire);
  assert.notEqual(statSync(p('old')).ino, statSync(p('a')).ino);
  assert.equal(statSync(p('a')).mode & 0o777, 0o600);
  symlinkSync('absent', p('dangling'));
  const init = await cli(['init', '-o', p('dangling'), '--json']);
  assert.equal(init.json().errors[0].code, 'file-exists');
  assert.ok(!existsSync(p('absent')));
  assert.equal((await cli(['init', '-o', p('design.yaml')])).exit, 0);
  assert.ok(existsSync(p('design.yaml')));
  assert.ok(!readdirSync(p('')).some((name) => name.endsWith('.tmp')));
});

test('command-specific flags are rejected before writes', async () => {
  let writes = 0;
  for (const args of [
    ['init', '--png'], ['init', '--debounce', '1'], ['init', '-o', 'a', 'b'], ['init', '--list', '-f'],
    ['fmt', 'a', '-w', '--check'], ['render', 'a', '--fix'], ['validate', 'a', '--debug'], ['inspect', 'a', '--scale', '2'],
  ]) {
    const r = await cli([...args, '--json'], { writeFile() { writes++; } });
    assert.equal(r.exit, 2);
    assert.equal(r.json().errors[0].code, 'usage');
  }
  assert.equal(writes, 0);
});

test('PNG-only conversion pipes SVG on stdin with no filename or width override', async () => {
  const writes = [], calls = [];
  const r = await cli(['render', '--output=-f.png', '--', '-f.yaml'], {
    readFile: (p) => p === '-f.yaml' ? wire : '',
    exec: async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: 0, stdout: Buffer.from('png') }; },
    writeFile: (file, bytes) => writes.push([file, bytes.toString()]),
  });
  assert.equal(r.exit, 0, r.err);
  assert.deepEqual(writes, [['-f.png', 'png']]);
  assert.equal(calls[0].cmd, 'rsvg-convert');
  assert.deepEqual(calls[0].args, ['-f', 'png']);
  assert.match(calls[0].opts.input, /^<svg/);
});

test('PNG pixel dimensions follow CLI scale', { skip: spawnSync('rsvg-convert', ['--version']).status !== 0 }, async () => {
  const widths = [];
  for (const scale of [1, 3]) {
    const r = await cli(['render', '-', '--scale', String(scale), '-o', 'out.png'], {
      stdin: async () => wire, writeFile: (_p, png) => widths.push(png.readUInt32BE(16)),
    });
    assert.equal(r.exit, 0, r.err);
  }
  assert.ok(Math.abs(widths[1] - widths[0] * 3) < 3);
});

test('late PDF failure preserves all siblings and reports cause and published paths', async (t) => {
  const p = workspace(t);
  for (const ext of ['svg', 'png', 'pdf']) writeFileSync(p('a.' + ext), 'old');
  const r = await cli(['render', '-', '-o', p('a.svg'), '--png', '--pdf', '--json'], {
    stdin: async () => wire,
    exec: async (_, args) => args[1] === 'png' ? { status: 0, stdout: 'png' } : { status: 1, stderr: 'bad PDF' },
  });
  assert.equal(r.exit, 3);
  assert.equal(r.json().errors[0].format, 'pdf');
  assert.deepEqual(r.json().errors[0].prepared, ['svg', 'png']);
  assert.match(r.json().errors[0].message, /bad PDF/);
  assert.doesNotMatch(r.json().errors[0].message, /install/);
  assert.deepEqual(r.json().outputs, { svg: null, png: null, pdf: null });
  for (const ext of ['svg', 'png', 'pdf']) assert.equal(readFileSync(p('a.' + ext), 'utf8'), 'old');
});

test('stdout render delivers SVG, metrics and warnings in one JSON envelope or separate streams', async () => {
  for (const input of [['-'], ['a.yaml', '-o', '-']]) {
    const deps = { stdin: async () => warning, readFile: (p) => p === 'a.yaml' ? warning : '' };
    const plain = await cli(['render', ...input], deps);
    assert.match(plain.out, /^<svg/);
    assert.match(plain.err, /unused-io/);
    const r = (await cli(['render', ...input, '--json'], deps)).json();
    assert.ok(r.ok && r.metrics.canvas && r.warnings.length);
    assert.equal(r.svg, plain.out);
  }
});

test('strict validate, inspect and render agree on warnings and clean controls', async () => {
  for (const cmd of ['validate', 'inspect', 'render']) {
    for (const [spec, strict, exit] of [[warning, false, 0], [warning, true, 1], [wire, true, 0]]) {
      const r = await cli([cmd, '-', '--json', ...(strict ? ['--strict'] : [])], { stdin: async () => spec });
      assert.equal(r.exit, exit);
      assert.equal(r.json().ok, !exit);
      assert.equal(!!r.json().warnings.length, spec === warning);
    }
  }
});

test('inspect parses once and CLI layout errors exit 1', async () => {
  let reads = 0;
  const obj = { inputs: { a: 1 }, outputs: { q: 1 }, nets: ['a -> q'] };
  const proxy = new Proxy(obj, { ownKeys(o) { reads++; return Reflect.ownKeys(o); } });
  const deps = { stdin: async () => proxy };
  await cli(['validate', '-'], deps);
  const once = reads;
  await cli(['inspect', '-'], deps);
  assert.ok(once && reads === 2 * once);
  for (const cmd of ['render', 'inspect']) {
    const r = await cli([cmd, '-', '--json'], { stdin: async () => wire + 'layout: {elk: {algorithm: nope}}' });
    assert.equal(r.exit, 1);
    assert.equal(r.json().errors[0].code, 'layout-failed');
  }
});

test('stdin decodes split UTF-8 once', async () => {
  const bytes = Buffer.from('title: A → B\n');
  const i = bytes.indexOf('→') + 1;
  const r = await cli(['fmt', '-'], { input: Readable.from([bytes.subarray(0, i), bytes.subarray(i)]) });
  assert.match(r.out, /A → B/);
});

test('validate and inspect return JSON for unreadable inputs and default config', async () => {
  for (const cmd of ['validate', 'inspect']) for (const code of ['EACCES', 'EISDIR']) {
    const r = await cli([cmd, '-'], { stdin: async () => wire, readFile() { throw Object.assign(new Error(code), { code }); } });
    assert.equal(r.exit, 2);
    assert.equal(r.json().errors[0].file, 'hwdiagram.config.yaml');
    assert.equal((await cli([cmd, 'does-not-exist.yaml'])).json().errors[0].code, 'io-error');
  }
});

test('bad config shapes identify file and offending key', async () => {
  for (const config of ['types: abc', 'types: [x]', 'theme: false', 'theme: 12', 'theme: unknown']) {
    const r = await cli(['validate', '-', '--config', 'defs'], { readFile: () => config, stdin: async () => wire });
    assert.equal(r.exit, 2);
    const d = r.json().errors[0];
    assert.equal(d.code, 'bad-config');
    assert.equal(d.file, 'defs');
    assert.equal(d.path, config.split(':')[0]);
  }
});

test('validate fixes wait for config, skip cosmetic rewrites and return corrected stdin', async (t) => {
  const p = workspace(t);
  writeFileSync(p('a'), typo);
  assert.equal((await cli(['validate', p('a'), '--fix', '--config', p('missing')])).exit, 2);
  assert.equal(readFileSync(p('a'), 'utf8'), typo);
  writeFileSync(p('b'), wire);
  const r = await cli(['validate', p('b'), '--fix']);
  assert.equal(r.json().fixed, false);
  assert.equal(readFileSync(p('b'), 'utf8'), wire);
  const fixed = await cli(['validate', '-', '--fix'], { stdin: async () => typo });
  assert.match(fixed.json().text, /label: Hello/);
});

test('batch render and validate preflight collisions and report each file', async (t) => {
  const p = workspace(t);
  for (const f of ['a.yaml', 'b.yaml', 'a.yml']) writeFileSync(p(f), wire);
  const files = [p('a.yaml'), p('b.yaml')];
  assert.equal((await cli(['render', ...files, '-o', p('x.svg')])).exit, 2);
  assert.equal((await cli(['render', p('a.yaml'), p('a.yml')])).exit, 2);
  assert.ok(!existsSync(p('a.svg')));
  const r = await cli(['render', ...files, '--json']);
  assert.deepEqual(r.json().results.map((s) => s.file), files);
  assert.ok(existsSync(p('a.svg')) && existsSync(p('b.svg')));
  writeFileSync(p('b.yaml'), 'blocks: nope');
  const bad = await cli(['validate', ...files]);
  assert.equal(bad.exit, 1);
  assert.deepEqual(bad.json().results.map((s) => s.ok), [true, false]);
});

test('strict errors are batched instead of one write per diagnostic', async () => {
  const chunks = [];
  const spec = { inputs: Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['x' + i, 1])) };
  const r = await cli(['render', '-', '--strict'], { stdin: async () => JSON.stringify(spec), stderr: { write(s) { chunks.push(s); } } });
  assert.equal(r.exit, 1);
  assert.equal(chunks.join('').match(/unused-io/g).length, 500);
  assert.ok(chunks.length > 1 && chunks.length < 10);
});

test('validate --fix keeps its fixes on disk even when another error remains', async (t) => {
  const p = workspace(t);
  writeFileSync(p('s.yaml'), 'inputs: {a: 1}\noutputs: {q: 1}\nblocks: {r: {typ: reg}}\nnets: ["a -> r.d", "r.q -> zz"]\n');
  const r = await cli(['validate', p('s.yaml'), '--fix', '--json']);
  assert.equal(r.exit, 1);
  assert.equal(r.json().fixed, true);
  assert.match(readFileSync(p('s.yaml'), 'utf8'), /type: reg/);
});

test('import writes a $schema header only inside the package', async (t) => {
  const os = await import('node:os');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hwdiagram-io-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'n.json'), netlist());
  assert.equal((await cli(['import', path.join(dir, 'n.json'), '-o', path.join(dir, 'x.yaml')])).exit, 0);
  assert.doesNotMatch(readFileSync(path.join(dir, 'x.yaml'), 'utf8'), /\$schema/);
  const p = workspace(t);
  writeFileSync(p('n.json'), netlist());
  await cli(['import', p('n.json'), '-o', p('x.yaml')]);
  assert.match(readFileSync(p('x.yaml'), 'utf8'), /^# yaml-language-server: \$schema=\.\.\/schema\/hwdiagram\.schema\.json\n/);
});
