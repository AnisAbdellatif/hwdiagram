import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as api from '../src/index.mjs';
import { run } from '../src/cli.mjs';

const GOOD = { inputs: { x: 8 }, outputs: { y: 8 }, blocks: { f: { type: 'box', ports: { W: ['x'], E: ['y'] } } }, nets: ['x -> f.x : 8', 'f.y -> y : 8'] };

test('index exports', () => {
  for (const k of ['parse', 'layout', 'renderSvg', 'render', 'validate', 'describe', 'inspect', 'schema', 'REGISTRY', 'TYPES', 'THEMES', 'DEFAULT_THEME']) assert.ok(api[k], k);
});

test('render object spec', async () => {
  const r = await api.render(GOOD);
  assert.match(r.svg, /^<svg/);
  assert.equal(r.errors.length, 0);
  assert.ok(r.model && r.metrics.canvas.width > 0);
});

test('render yaml text with errors -> svg null', async () => {
  const r = await api.render('blocks: nope');
  assert.equal(r.svg, null);
  assert.ok(r.errors.length);
});

test('validate', () => {
  assert.equal(api.validate(GOOD).ok, true);
  assert.equal(api.validate('nets: [a -> b]').ok, false);
});

test('committed schema equals schema()', () => {
  assert.equal(readFileSync(new URL('../schema/hwdiagram.schema.json', import.meta.url), 'utf8'), JSON.stringify(api.schema(), null, 2) + '\n');
});

test('schema covers every type and shape', () => {
  const s = api.schema(), t = s.properties.blocks.additionalProperties.properties.type.anyOf[0].enum;
  assert.deepEqual(t, api.TYPES);
  assert.deepEqual(s.properties.blocks.additionalProperties.properties.shape.enum, ['rect', 'rounded', 'ellipse', 'diamond', 'hexagon', 'cylinder']);
});

test('describe is compact and lists every type', () => {
  const d = api.describe();
  for (const t of api.TYPES) assert.ok(d.includes(`- ${t} `), t);
  assert.ok(d.length < 4500);
});

test('CLI types/describe/schema/inspect and render --json metrics', async () => {
  const mk = (files = {}) => { const o = { out: '', err: '' }; return { o, deps: { stdout: { write: (s) => (o.out += s) }, stderr: { write: (s) => (o.err += s) }, readFile: (p) => files[p] ?? (() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); })(), writeFile() {}, spawn: () => ({ status: 0 }) } }; };
  let h = mk();
  assert.equal(await run(['types'], h.deps), 0);
  const t = JSON.parse(h.o.out);
  assert.deepEqual(t.types.map((x) => x.name), api.TYPES);
  assert.deepEqual(t.types.find((x) => x.name === 'box').ports, { W: [], E: [], N: [], S: [] });
  h = mk(); assert.equal(await run(['describe'], h.deps), 0); assert.match(h.o.out, /^hwdiagram:/);
  h = mk(); await run(['describe', '--json'], h.deps); assert.ok(JSON.parse(h.o.out).types);
  h = mk(); await run(['schema'], h.deps); assert.equal(JSON.parse(h.o.out).$schema, api.schema().$schema);
  const files = { 'a.yaml': JSON.stringify(GOOD) };
  h = mk(files); assert.equal(await run(['inspect', 'a.yaml'], h.deps), 0); assert.ok(JSON.parse(h.o.out).metrics);
  h = mk(files); assert.equal(await run(['render', 'a.yaml', '-o', 'out.svg', '--json'], h.deps), 0); assert.ok(JSON.parse(h.o.out).metrics.canvas);
});
