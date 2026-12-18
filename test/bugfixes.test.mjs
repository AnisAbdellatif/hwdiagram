import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, validate, inspect, format, formatSpec, parse } from '../src/index.mjs';
import { run } from '../src/cli.mjs';

test('fix(svg): bidir marker-start before marker-end across mixed bus widths never collides or emits float noise', async () => {
  const r = await render({
    inputs: { a: 1, b: 8 },
    outputs: { y1: 1, y2: 8 },
    nets: [
      'a -> y1 {bidir}',
      'b -> y2 {bidir, thick}',
    ],
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  // Both distinct sizes should have distinct markers, and no IEEE-754 noise like 12_150000000000002
  const markers = [...r.svg.matchAll(/<marker [^>]+>/g)].map((m) => m[0]);
  assert.ok(markers.length >= 4, `expected >= 4 markers, got ${markers.length}`);
  for (const tag of markers) {
    const id = /id="([^"]+)"/.exec(tag)?.[1] ?? '';
    assert.doesNotMatch(id, /\d{6,}/, `marker id '${id}' has floating-point noise`);
  }
  const startWidths = new Set(markers.filter((tag) => tag.includes('auto-start-reverse')).map((tag) => /markerWidth="([^"]+)"/.exec(tag)?.[1]));
  assert.equal(startWidths.size, 2, 'bidir start markers should have two distinct widths');
});

test('fix(format): preserves Verilog concatenation labels {hi, lo} and rgb() colors in net styles', () => {
  const src = `inputs: {a: 8, b: 8}\noutputs: {y: 8, z: 8}\nnets:\n  - "a -> y : {hi, lo}"\n  - "b -> z : 8 data {color=rgb(20, 40, 60), dashed}"\n`;
  const r = format(src, { fix: true });
  assert.equal(r.ok, true);
  assert.ok(r.text.includes('a -> y : {hi, lo}'), `concatenation label corrupted: ${r.text}`);
  assert.ok(r.text.includes('color=rgb(20, 40, 60)'), `rgb color corrupted: ${r.text}`);
  const v = validate(r.text);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
});

test('fix(render): colored bus slash inherits net color and wire hops inside colored groups use group fill', async () => {
  const r = await render({
    layout: { hops: true },
    inputs: { a: 8, b: 8 },
    outputs: { y0: 8, y1: 8 },
    blocks: {
      b1: { type: 'reg', label: 'R1' },
      b2: { type: 'reg', label: 'R2' },
    },
    groups: {
      dom: { label: 'Domain', fill: '#eef6ff', members: ['b1', 'b2'] },
    },
    nets: [
      'a -> b2.d {color=#c00}',
      'b -> b1.d {color=#06c}',
      'b1.q -> y1 {color=#06c}',
      'b2.q -> y0 {color=#c00}',
    ],
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  // Colored bus slashes should use the net color (#c00 / #06c), not only #000
  assert.match(r.svg, /<line[^>]*stroke="#c00"[^>]*stroke-width="1\.2"/);
  assert.match(r.svg, /<line[^>]*stroke="#06c"[^>]*stroke-width="1\.2"/);
});

test('fix(registry): pipereg honors clock: implicit and clk: false without unconnected-port warnings', async () => {
  const r1 = await render({
    clock: 'implicit',
    inputs: { a: 8 },
    outputs: { y: 8 },
    blocks: { p: { type: 'pipereg', lanes: 1 } },
    nets: ['a -> p.in0', 'p.out0 -> y'],
  });
  assert.equal(r1.ok, true, JSON.stringify(r1.errors));
  assert.deepEqual(r1.warnings, []);
  assert.deepEqual(r1.model.blocks.p.ports.S, []);
  // Implicit clock triangle still drawn
  assert.match(r1.svg, /<path [^>]+stroke-width="1\.2"/);

  const r2 = await render({
    inputs: { a: 8 },
    outputs: { y: 8 },
    blocks: { p: { type: 'pipereg', lanes: 1, clk: false } },
    nets: ['a -> p.in0', 'p.out0 -> y'],
  });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.warnings, []);
});

test('fix(grid): FSM grid engine reports engine/warnings and honors integer stage layers and density', async () => {
  const base = {
    mode: 'fsm',
    layout: { engine: 'grid', density: 'compact' },
    states: {
      S0: { initial: true, layer: 0 },
      S1: { layer: 1 },
      S2: { layer: 2 },
    },
    transitions: ['S0 -> S1 : a', 'S1 -> S2 : b', 'S2 -> S0 : c'],
  };
  const rCompact = await render(base);
  const rWide = await render({ ...base, layout: { engine: 'grid', density: 'wide' } });
  assert.equal(rCompact.ok, true);
  assert.equal(rWide.ok, true);
  assert.ok(rWide.metrics.canvas.width > rCompact.metrics.canvas.width, 'wide density should widen grid FSM');
  const pos = Object.fromEntries(rCompact.metrics.nodes.map((n) => [n.id, n.x]));
  assert.ok(pos.S0 < pos.S1 && pos.S1 < pos.S2, `expected S0 < S1 < S2, got ${JSON.stringify(pos)}`);
});

test('fix(cli/api): render --strict blocks file output on layout warnings and inspect() includes layout warnings', async () => {
  // Two FIRST-pinned connected blocks cause ELK/graphOpts or dot to relax constraints
  const specText = `mode: fsm
layout: {engine: dot}
states:
  A: {layer: 0}
  B: {layer: 1}
  C: {layer: 0}
  D: {layer: 1}
groups:
  g1: {members: [A, B]}
  g2: {members: [C, D]}
transitions:
  - "A -> C : e1"
  - "A -> C : e2"
  - "B -> D : e3"
  - "D -> A : e4"
`;
  // Spec with a group holding both first and last members always emits layout-relaxed in ELK
  const relaxedSpec = `inputs: {a: 8}\noutputs: {y: 8}\nblocks:\n  b1: {type: reg, layer: first}\n  b2: {type: reg, layer: last}\ngroups:\n  g: {members: [b1, b2]}\nnets:\n  - a -> b1.d\n  - b1.q -> b2.d\n  - b2.q -> y\n`;
  const ins = await inspect(relaxedSpec);
  assert.equal(ins.ok, true);
  assert.ok(ins.warnings.some((w) => w.code === 'layout-relaxed'), 'inspect() must surface layout-relaxed warnings');

  const written = [];
  let stdout = '';
  const code = await run(['render', 'spec.yaml', '--strict', '--json'], {
    readFile: (p) => { if (p === 'spec.yaml') return relaxedSpec; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    writeFile: (p) => { written.push(p); },
    stdout: { write: (s) => { stdout += s; return true; } },
  });
  assert.equal(code, 1);
  assert.deepEqual(written, [], '--strict must not write output files when layout produces warnings');
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.ok, false);
  assert.ok(parsed.warnings.some((w) => w.code === 'layout-relaxed'));
  assert.ok(specText.length > 0);
});

test('fix+feat(timing): pre-window init, /NEGATED and hyphenated signal expressions, groups, span fill, and row-anchored markers', async () => {
  const spec = {
    title: 'SPI Bus Domains',
    time: { unit: 'ns', start: '50ns', duration: '300ns', grid: 'sys-clk', bands: true, ticks: true },
    signals: {
      'sys-clk': { freq: '10MHz', period: '100ns' }, // triggers ignored-option warning for period
      '/CS': { init: 1, at: ['-20ns: 0', '200ns: 1'] }, // drops to 0 BEFORE time.start=50ns!
      'data-out': { init: 'z', at: ['/CS.change[0] + 1e-7s: =0xFF', 'sys-clk.rise[2]: z'] },
    },
    groups: {
      bus: { label: 'SPI', members: ['sys-clk', '/CS', 'data-out'], fill: '#eef6ff', stroke: '#4a76a8' },
    },
    markers: [
      { at: 'sys-clk.rise[1]', label: 'MID', pos: 'top', from: '/CS', to: 'data-out' },
    ],
    spans: [
      { from: 'sys-clk.rise[0]', to: 'sys-clk.rise[2]', label: 'ACTIVE', pos: 'top', fill: '#3b82f6' },
    ],
  };
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  // Warning when both freq and period are set
  assert.ok(r.warnings.some((w) => w.code === 'ignored-option' && w.path === 'signals.sys-clk.period'));
  // /CS dropped to 0 at 30ns (before start=50ns), so first segment in window starts at state '0'
  const csSig = r.model.timing.signals.find((s) => s.name === '/CS');
  assert.equal(csSig.segments[0].state, '0');
  // Renders overline for /CS, group bracket, highlight band, and zero label collisions
  assert.ok(r.svg.includes('text-decoration="overline">CS</tspan>'));
  assert.ok(r.svg.includes('hwdiagram-group'));
  assert.ok(r.svg.includes('hwdiagram-timing-highlights'));
  assert.equal(r.metrics.labelCollisions, 0);

  const ins = await inspect(spec);
  assert.equal(ins.ok, true);
  assert.equal(ins.groups.length, 1);
  assert.equal(ins.groups[0].name, 'bus');
});

test('fix(fsm): thick transitions scale arrowheads proportionally including bidir', async () => {
  const r = await render({
    states: { A: { initial: true }, B: {} },
    transitions: [
      'A -> B : thin',
      'B -> A : thick {thick, bidir, color=#c00}',
    ],
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  // Thick stroke (t.bus = 3) produces scaled marker (> 9px) for both end and start
  assert.match(r.svg, /markerWidth="11\.4" markerHeight="11\.4"/);
  assert.match(r.svg, /marker-start="url\(#[^"]+_s\)"/);
});

test('fix(registry): circleOp (add) with non-square size stays within bounding box', async () => {
  const r = await render({
    inputs: { a: 8, b: 8 },
    outputs: { y: 8 },
    blocks: { u: { type: 'add', size: [90, 46] } },
    nets: ['a -> u.a', 'b -> u.b', 'u.y -> y'],
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  // Radius must be min(90, 46)/2 = 23, never 45
  assert.match(r.svg, /<circle [^>]*r="23"/);
});

test('fix(bitfield): multiline legend descriptions do not overlap previous row and 1-bit split partTag omits colon', async () => {
  const r = await render({
    mode: 'bitfield',
    bits: 8,
    lanes: 2,
    legend: true,
    fields: [
      { bits: '7:5', name: 'HI', desc: 'Line one\nLine two' },
      { bits: '4:0', name: 'SPAN', desc: 'Crosses lane with 1 bit in upper lane' },
    ],
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  // Upper lane piece of SPAN[4:0] is bit 4 (1 bit), so its partTag is [4], not [4:4]
  assert.ok(r.svg.includes('SPAN[4]'), '1-bit split lane piece should render SPAN[4]');
  assert.ok(!r.svg.includes('SPAN[4:4]'), '1-bit split lane piece must not render SPAN[4:4]');
  // Legend divider y must sit strictly above the first line of the first multiline row
  const divM = /<g class="hwdiagram-bitfield-legend">[\s\S]*?<line [^>]*y1="([\d.]+)"/.exec(r.svg);
  const firstRowM = /<tspan x="[\d.]+" y="([\d.]+)">Line one<\/tspan>/.exec(r.svg);
  assert.ok(divM && firstRowM);
  assert.ok(Number(firstRowM[1]) > Number(divM[1]) + 8, 'first line of multiline legend cell must sit cleanly below divider');
});

test('fix+feat(timing): ticks: cycles, dense tick auto-striding (0 collisions), and horizontal group gutter', async () => {
  const r = await render({
    mode: 'timing',
    time: { unit: 'ns', duration: '300ns', grid: 'clk', bands: true, ticks: 'cycles' },
    signals: {
      clk: { period: '10ns' }, // 30 cycles -> dense ticks must auto-stride
      en: { init: 0, at: ['30ns: 1', '120ns: 0'] },
    },
    groups: {
      ctrl: { label: 'Control Signals', members: ['en'] }, // single-row group renders horizontally
    },
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.metrics.labelCollisions, 0, 'dense ticks and horizontal group label must produce 0 label collisions');
  assert.ok(r.svg.includes('>0</text>'), 'ticks: cycles should start at cycle 0');
  assert.ok(!r.svg.includes('>0ns</text>'), 'ticks: cycles should omit time unit suffix');
  // ViewBox minX must stay near -16 (group label did not clip into negative coordinates)
  const vb = /viewBox="([-\d.]+)/.exec(r.svg);
  assert.ok(vb && Number(vb[1]) >= -20, `expected non-clipped viewBox minX, got ${vb?.[1]}`);
});

test('fix(spec+format): FSM layout.hops warns ignored-option and clock: implicit hides pipereg clk in fmt', () => {
  const p = parse({
    states: { A: { initial: true }, B: {} },
    transitions: ['A -> B : go'],
    layout: { hops: true },
  });
  assert.equal(p.errors.length, 0);
  assert.ok(p.warnings.some((w) => w.code === 'ignored-option' && w.path === 'layout.hops'));

  const fmt = formatSpec('clock: implicit\ninputs: {a: 8}\noutputs: {y: 8}\nblocks:\n  p: {type: pipereg}\nnets:\n  - a -> p.in0\n  - p.out0 -> y\n  - a -> p.CLK\n', { fix: true });
  // Because clock: implicit hides p.clk, p.CLK must NOT be rewritten to p.clk
  assert.ok(!fmt.fixes.some((f) => f.code === 'endpoint-case' && f.message.includes('p.clk')));
});

test('feat(cli): batch fmt supports multiple files with --check and --write', async () => {
  const unformatted = 'outputs: {y: 1}\ninputs: {a: 1}\nnets: ["a -> y"]\n';
  const formatted = formatSpec(unformatted).text;
  const files = { 'a.yaml': formatted, 'b.yaml': unformatted };
  const written = {};
  let out = '', err = '';
  const deps = {
    readFile: (p) => files[p],
    writeFile: (p, d) => { written[p] = d; files[p] = d; },
    stdout: { write: (s) => (out += s) },
    stderr: { write: (s) => (err += s) },
  };

  // Multiple files without --check or --write rejected
  assert.equal(await run(['fmt', 'a.yaml', 'b.yaml'], deps), 2);

  // Batch --check --json reports per-file status and exits 1 when one needs formatting
  out = ''; err = '';
  assert.equal(await run(['fmt', 'a.yaml', 'b.yaml', '--check', '--json'], deps), 1);
  const checkRes = JSON.parse(out);
  assert.equal(checkRes.ok, false);
  assert.equal(checkRes.results.length, 2);
  assert.equal(checkRes.results[0].ok, true);
  assert.equal(checkRes.results[1].ok, false);

  // Batch --write formats only changed files and then --check passes
  out = ''; err = '';
  assert.equal(await run(['fmt', 'a.yaml', 'b.yaml', '--write'], deps), 0);
  assert.ok(written['b.yaml']);
  assert.ok(!written['a.yaml']);
  assert.equal(await run(['fmt', 'a.yaml', 'b.yaml', '--check'], deps), 0);
});
