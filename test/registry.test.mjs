import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGISTRY, SHAPES, TYPES } from '../src/registry.mjs';
import { THEMES } from '../src/themes.mjs';
import { parse } from '../src/spec.mjs';
import { layout } from '../src/layout.mjs';
import { renderSvg } from '../src/render.mjs';
import { run } from '../src/cli.mjs';

test('every built-in has options/ports/dirs/size/draw/example/doc and its example parses clean', () => {
  assert.deepEqual(TYPES, Object.keys(REGISTRY));
  for (const [t, e] of Object.entries(REGISTRY)) {
    assert.equal(typeof e.options, 'object', t);
    for (const k of ['ports', 'dirs', 'size', 'draw']) assert.equal(typeof e[k], 'function', `${t}.${k}`);
    assert.ok(typeof e.example === 'string' && !e.example.includes('\n'), `${t}.example`);
    assert.ok(typeof e.doc === 'string' && e.doc, `${t}.doc`);
    assert.deepEqual(parse(e.example).errors, [], `${t}: ${e.example}`);
  }
});

const T = `types:
  base: {extends: box, shape: cylinder, fill: '#eef', label: QUEUE, ports: {W: [din], E: [dout]}}
  queue: {extends: base, stroke: '#00f'}
  myreg: {extends: reg, fill: '#fff'}
`;
test('custom type inheritance; block fields override; built-in base keeps directions', () => {
  const { model, errors } = parse(T + 'blocks:\n  a: {type: queue}\n  b: {type: queue, label: B, shape: hexagon}\n  r: {type: myreg, en: true}\nnets: [a.dout -> b.din]');
  assert.deepEqual(errors, []);
  const { a, b, r } = model.blocks;
  assert.deepEqual([a.type, a.utype, a.shape, a.fill, a.stroke, a.label, a.ports.W], ['box', 'queue', 'cylinder', '#eef', '#00f', 'QUEUE', ['din']]);
  assert.deepEqual([b.label, b.shape], ['B', 'hexagon']);
  assert.deepEqual([r.type, r.fill, r.ports.W], ['reg', '#fff', ['d', 'en']]);
  assert.ok(parse(T + 'blocks:\n  r: {type: myreg}\n  s: {type: myreg}\nnets: [r.d -> s.d]').errors.some((e) => e.code === 'direction'));
});

test('type-def diagnostics: unknown extends, cycles, built-in redefinition, unknown shape', () => {
  const codes = (s) => parse(s).errors;
  let e = codes('types:\n  f: {extends: bxo}\nblocks:\n  a: {type: f}').find((x) => x.code === 'bad-type-def');
  assert.equal(e.suggestion, 'box');
  assert.ok(e.valid.includes('reg') && e.path === 'types.f.extends' && e.line === 2);
  e = codes('types:\n  a: {extends: b}\n  b: {extends: a}\nblocks:\n  x: {type: a}');
  assert.ok(e.some((x) => x.code === 'bad-type-def' && /cycle a -> b -> a/.test(x.message)));
  assert.ok(!e.some((x) => x.code === 'block-type'), 'broken type reported once, on its definition');
  assert.ok(codes('types:\n  box: {shape: rect}').some((x) => x.code === 'bad-type-def'));
  e = codes('types:\n  f: {shape: cylindr}').find((x) => x.code === 'unknown-shape');
  assert.deepEqual([e.suggestion, e.valid], ['cylinder', Object.keys(SHAPES)]);
  assert.ok(codes('blocks:\n  b: {type: box, shape: circle}').some((x) => x.code === 'unknown-shape'));
  assert.ok(codes('blocks:\n  b: {type: box, fill: "a<b"}').some((x) => x.code === 'bad-option'));
  e = parse('types:\n  queue: {}\nblocks:\n  b: {type: queu}').errors.find((x) => x.code === 'block-type');
  assert.equal(e.suggestion, 'queue');
  assert.ok(parse('blocks:\n  r: {type: reg, shape: rect}').warnings.some((x) => x.code === 'unknown-key'), 'shape is a box option');
});

test('theme presets: string, mapping with overrides, forced preset, unknown preset', () => {
  const B = 'blocks:\n  b: {type: box}\n';
  assert.deepEqual(parse(B + 'theme: dark').model.theme, THEMES.dark);
  assert.deepEqual(parse(B + 'theme: {preset: mono, box: "#123"}').model.theme, { ...THEMES.mono, box: '#123' });
  assert.equal(parse(B + 'theme: {box: "#123"}', { theme: 'blueprint' }).model.theme.bg, THEMES.blueprint.bg);
  for (const s of [B + 'theme: drak', B + 'theme: {preset: drak}']) {
    const e = parse(s).errors.find((x) => x.code === 'bad-theme');
    assert.deepEqual([e.suggestion, e.valid], ['dark', Object.keys(THEMES)]);
  }
  assert.equal(Object.keys(THEMES).join(), 'light,dark,mono,print,blueprint');
});

test('config defaults merge under the spec (spec wins); --config and --theme on the CLI', async () => {
  const defaults = { types: { svc: { shape: 'ellipse', fill: '#eee' }, db: { shape: 'cylinder' } }, theme: { preset: 'dark', box: '#111' } };
  const { model, errors } = parse('types:\n  svc: {shape: rect}\ntheme: {box: "#222"}\nblocks:\n  a: {type: svc}\n  d: {type: db}', { defaults });
  assert.deepEqual(errors, []);
  assert.deepEqual([model.blocks.a.shape, model.blocks.a.fill, model.blocks.d.shape], ['rect', undefined, 'cylinder']);
  assert.deepEqual([model.theme.box, model.theme.bg], ['#222', THEMES.dark.bg]);

  const files = { 's.yaml': 'blocks:\n  a: {type: svc}\n', 'hwdiagram.config.yaml': 'types:\n  svc: {shape: hexagon}\ntheme: dark\n', 'c.yaml': 'types:\n  svc: {}\n', 'bad.yaml': 'colour: 1\n' };
  const o = { out: '', err: '' };
  const deps = { stdout: { write: (s) => (o.out += s) }, stderr: { write: (s) => (o.err += s) }, readFile: (p) => { if (p in files) return files[p]; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); } };
  assert.equal(await run(['render', 's.yaml', '-o', '-'], deps), 0);
  assert.match(o.out, /<path d="M[^"]+H[^"]+L[^"]+Z"/);   // hexagon from the cwd config
  assert.match(o.out, new RegExp(`fill="${THEMES.dark.bg}"`));
  o.out = '';
  assert.equal(await run(['render', 's.yaml', '-o', '-', '--config', 'c.yaml', '--theme', 'print'], deps), 0);
  assert.match(o.out, /rx="8"/);
  assert.equal(await run(['render', 's.yaml', '--config', 'nope.yaml'], deps), 2);
  assert.equal(await run(['render', 's.yaml', '--config', 'bad.yaml'], deps), 2);
  assert.equal(await run(['validate', 's.yaml', '--theme', 'neon'], deps), 1);
});

test('each shape (and style overrides) renders well-formed, finite SVG', async () => {
  for (const shape of Object.keys(SHAPES)) {
    const { model, errors } = parse({ inputs: { i: 1 }, outputs: { o: 1 },
      blocks: { b: { type: 'box', shape, fill: '#eef', stroke: '#c00', dash: '4 2', label: shape, ports: { W: ['a', 'c'], E: ['y'], N: ['n'], S: ['s'] } } },
      nets: ['i -> b.a', 'b.y -> o'] });
    assert.deepEqual(errors, []);
    const svg = renderSvg(await layout(model), model);
    assert.ok(!/NaN|Infinity|undefined/.test(svg), shape);
    assert.match(svg, /fill="#eef" stroke="#c00" stroke-width="1.6" stroke-linejoin="round" stroke-dasharray="4 2"/);
    let depth = 0;
    for (const [tag] of svg.matchAll(/<[^>]+>/g)) depth += tag.startsWith('</') ? -1 : tag.endsWith('/>') ? 0 : 1;
    assert.equal(depth, 0, shape);
  }
});

test('registry bounds raw counts even during width inference', () => {
  for (const entry of Object.values(REGISTRY).filter((e) => e.options.n)) {
    for (const n of [17, Number.MAX_SAFE_INTEGER, Infinity, -1, 0, '5', 2.5]) {
      for (const method of ['ports', 'widths', 'widthGroups']) {
        assert.deepEqual(entry[method]?.({ n }), entry[method]?.({}), method);
      }
    }
  }
});

test('split and concat reject non-collections and invalid part widths without inventing character ports', () => {
  for (const type of ['split', 'concat']) {
    const entry = REGISTRY[type];
    for (const parts of ['8,8', [8, 0], { hi: '8' }, [], [1.5]]) {
      assert.ok(parse({ blocks: { u: { type, parts } } }).errors.some(e => e.code === 'bad-option'));
      assert.deepEqual(entry.ports({ parts }), entry.ports({}));
      assert.deepEqual(entry.widths({ parts }), entry.widths({}));
    }
  }
});

test('cmp infers equal input widths and a one-bit result', () => {
  const { model, errors, warnings } = parse({
    inputs: { a: 12 }, blocks: { k: { type: 'const' }, c: { type: 'cmp' }, r: { type: 'reg' } },
    nets: ['a -> c.a', 'k.y -> c.b', 'c.y -> r.d'],
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(model.nets.map(n => n.width), [12, 12, 1]);
  assert.ok(!warnings.some(w => w.code === 'width-unknown'));
});
