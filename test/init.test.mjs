import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { TEMPLATES, TEMPLATE_NAMES } from '../src/templates.mjs';
import { parse, render } from '../src/index.mjs';
import { run } from '../src/cli.mjs';

function harness(files = {}) {
  const w = {}, o = { out: '', err: '' };
  const deps = {
    stdin: async () => '',
    stdout: { write: (s) => (o.out += s) },
    stderr: { write: (s) => (o.err += s) },
    readFile: (p) => { if (p in files) return files[p]; throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' }); },
    writeFile: (p, d) => { w[p] = d; files[p] = d; },
    exists: (p) => p in files,
    spawn: () => ({ status: 0 }),
  };
  return { deps, w, o };
}

test('every diagram template parses with 0 errors and 0 warnings and renders valid SVG', async () => {
  const diagramNames = TEMPLATE_NAMES.filter((n) => n !== 'config');
  assert.deepEqual(diagramNames.sort(), ['bitfield', 'datapath', 'fsm', 'pipeline', 'system', 'timing']);

  for (const name of diagramNames) {
    const tpl = TEMPLATES[name];
    assert.ok(tpl.description && tpl.defaultFile && tpl.content, `${name} metadata`);
    const parsed = parse(tpl.content);
    assert.deepEqual(parsed.errors, [], `${name} errors: ${JSON.stringify(parsed.errors)}`);
    assert.deepEqual(parsed.warnings, [], `${name} warnings: ${JSON.stringify(parsed.warnings)}`);

    const res = await render(tpl.content);
    assert.deepEqual(res.errors, [], `${name} render errors`);
    assert.match(res.svg, /^<svg /);
    assert.match(res.svg, /<\/svg>\s*$/);
  }
});

test('config template parses as valid config with only types and theme keys', () => {
  const tpl = TEMPLATES.config;
  assert.equal(tpl.defaultFile, 'hwdiagram.config.yaml');
  const parsed = YAML.parse(tpl.content);
  assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  assert.deepEqual(Object.keys(parsed).sort(), ['theme', 'types']);
  assert.equal(typeof parsed.theme, 'string');
  assert.ok(Object.keys(parsed.types).length >= 2);
});

test('CLI init --list (text and --json)', async () => {
  const { deps, o } = harness();
  assert.equal(await run(['init', '--list'], deps), 0);
  for (const name of TEMPLATE_NAMES) {
    assert.match(o.out, new RegExp(`\\b${name}\\b`));
  }

  const h2 = harness();
  assert.equal(await run(['init', '--list', '--json'], h2.deps), 0);
  const res = JSON.parse(h2.o.out);
  assert.equal(res.ok, true);
  assert.deepEqual(res.templates.map((t) => t.name), TEMPLATE_NAMES);
  assert.ok(res.templates.every((t) => t.defaultFile && t.description));
});

test('CLI init - writes template to stdout (text and --json)', async () => {
  const { deps, w, o } = harness();
  assert.equal(await run(['init', '-', '--template', 'fsm'], deps), 0);
  assert.equal(o.out, TEMPLATES.fsm.content);
  assert.deepEqual(w, {});

  const h2 = harness();
  assert.equal(await run(['init', '-', '-t', 'pipeline', '--json'], h2.deps), 0);
  const res = JSON.parse(h2.o.out);
  assert.equal(res.ok, true);
  assert.equal(res.template, 'pipeline');
  assert.equal(res.content, TEMPLATES.pipeline.content);
});

test('CLI init <temp-file>, overwrite refusal without --force, overwrite success with --force', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hwdiagram-init-'));
  const target = path.join(dir, 'my-diagram.yaml');
  try {
    const out1 = { out: '', err: '' };
    const io = (buf) => ({ stdout: { write: (s) => (buf.out += s) }, stderr: { write: (s) => (buf.err += s) } });

    // Create file with default template (datapath)
    assert.equal(await run(['init', target], io(out1)), 0);
    assert.equal(out1.out, target + '\n');
    assert.equal(readFileSync(target, 'utf8'), TEMPLATES.datapath.content);

    // Refuse overwrite without --force
    const out2 = { out: '', err: '' };
    assert.equal(await run(['init', target, '-t', 'fsm', '--json'], io(out2)), 2);
    const errRes = JSON.parse(out2.out);
    assert.equal(errRes.ok, false);
    assert.equal(errRes.errors[0].code, 'file-exists');
    assert.equal(readFileSync(target, 'utf8'), TEMPLATES.datapath.content);

    // Overwrite with --force
    const out3 = { out: '', err: '' };
    assert.equal(await run(['init', target, '-t', 'fsm', '--force', '--json'], io(out3)), 0);
    const okRes = JSON.parse(out3.out);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.file, target);
    assert.equal(okRes.template, 'fsm');
    assert.equal(readFileSync(target, 'utf8'), TEMPLATES.fsm.content);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI init unknown --template exits 2', async () => {
  const { deps, o } = harness();
  assert.equal(await run(['init', '--template', 'nonexistent', '--json'], deps), 2);
  const res = JSON.parse(o.out);
  assert.equal(res.ok, false);
  assert.equal(res.errors[0].code, 'unknown-template');
  assert.match(res.errors[0].message, /datapath/);

  const h2 = harness();
  assert.equal(await run(['init', '-t', 'toString'], h2.deps), 2);
  assert.match(h2.o.err, /unknown template 'toString'/);
});

test('prompts/agent-prompt.md few-shot YAML examples all parse cleanly', () => {
  const md = readFileSync(new URL('../prompts/agent-prompt.md', import.meta.url), 'utf8');
  const blocks = [...md.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.equal(blocks.length, 4);
  for (const [i, yaml] of blocks.entries()) {
    const r = parse(yaml);
    assert.deepEqual(r.errors, [], `example ${i + 1} errors: ${JSON.stringify(r.errors)}`);
    assert.deepEqual(r.warnings, [], `example ${i + 1} warnings: ${JSON.stringify(r.warnings)}`);
  }
});
