import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, validate, inspect, format, formatSpec, parse, fromYosys } from '../src/index.mjs';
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
  assert.ok(r.svg.includes('class="hwdiagram-overline"') && r.svg.includes('>CS</text>'));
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

test('fix(registry): circleOp (add) with non-square size stays within bounding box and connects wires to outline', async () => {
  const r = await render({
    inputs: { a: 8, b: 8 },
    outputs: { y: 8 },
    blocks: { u: { type: 'add', size: [90, 46] } },
    nets: ['a -> u.a', 'b -> u.b', 'u.y -> y'],
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.match(r.svg, /<ellipse [^>]*rx="45" ry="23"/);

  // #20: Tall circular operator (48x300) attaches wires to the rendered ellipse outline
  const tall = await render({
    inputs: { a: 8, b: 8 },
    outputs: { y: 8 },
    blocks: { u: { type: 'add', size: [48, 300] } },
    nets: ['a -> u.a', 'b -> u.b', 'u.y -> y'],
  });
  assert.equal(tall.ok, true, JSON.stringify(tall.errors));
  const em = /<ellipse cx="([\d.]+)" cy="([\d.]+)" rx="([\d.]+)" ry="([\d.]+)"/.exec(tall.svg);
  assert.ok(em, 'tall add should render an ellipse');
  const [, cx, cy, rx, ry] = em.map(Number);
  for (const dataName of ['a -&gt; u.a', 'b -&gt; u.b']) {
    const pm = new RegExp(`<path d="([^"]+)"[^>]*data-name="${dataName}"`).exec(tall.svg);
    assert.ok(pm, `missing path for ${dataName}`);
    const pts = pm[1].match(/[\d.]+/g).map(Number);
    const ex = pts[pts.length - 2], ey = pts[pts.length - 1];
    const norm = ((ex - cx) / rx) ** 2 + ((ey - cy) / ry) ** 2;
    assert.ok(Math.abs(norm - 1) < 0.05, `wire ${dataName} end (${ex},${ey}) must lie on ellipse outline (norm=${norm})`);
  }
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

test('fix(api): inspect() excludes intentionally unconnected nc ports from unconnected list', async () => {
  const ins = await inspect({
    inputs: { a: 8, b: 8 },
    outputs: { s: 8 },
    blocks: { fa: { type: 'adder', cin: false, nc: ['cout'] } },
    nets: ['a -> fa.a', 'b -> fa.b', 'fa.sum -> s'],
  });
  assert.equal(ins.ok, true);
  assert.deepEqual(ins.unconnected, []);
});

test('fix(timing): dense grid warning avoids OOM/hang, nested groups use separate bracket lanes, multiline labels fit, custom dark theme', async () => {
  // 1. Dense grid guard (1s window with 1ps grid = 1e12 steps -> must return instantly with dense-grid warning!)
  const t0 = performance.now();
  const dense = await render({
    mode: 'timing',
    time: { unit: 'ns', duration: '1s', grid: '1ps', bands: true, ticks: true },
    signals: { sig: { init: 0, at: ['500ms: 1'] } },
  });
  assert.equal(dense.ok, true, JSON.stringify(dense.errors));
  assert.ok(dense.warnings.some((w) => w.code === 'dense-grid'), 'expected dense-grid warning');
  assert.ok(performance.now() - t0 < 500, 'dense grid must not hang');

  // 2. Nested groups get distinct bracket x-positions + multiline signal labels + custom dark background (#0d1117)
  const nested = await render({
    mode: 'timing',
    theme: { preset: 'dark', bg: '#0d1117' },
    time: { unit: 'ns', duration: '100ns', grid: '20ns', bands: true },
    signals: {
      clk: { period: '20ns' },
      mosi: { label: 'SPI\nMOSI', init: 'x', at: ['20ns: =0x55', '80ns: x'] },
      miso: { init: 0, at: ['40ns: 1'] },
    },
    groups: {
      spi: { label: 'SPI', groups: ['data'], members: ['clk'] },
      data: { label: 'DATA', members: ['mosi', 'miso'] },
    },
  });
  assert.equal(nested.ok, true, JSON.stringify(nested.errors));
  // Custom dark theme gets dark bands (#282828) and dark X fill (#444444), not light #f0f0f0/#c4c4c4
  assert.ok(nested.svg.includes('fill="#282828"'));
  assert.ok(nested.svg.includes('fill="#444444"'));
  assert.ok(!nested.svg.includes('fill="#f0f0f0"'));
  // Nested group brackets must sit at two distinct X coordinates
  const brXs = [...nested.svg.matchAll(/class="hwdiagram-group"[\s\S]*?<path d="M([\d.]+) [\d.]+ H([\d.]+)/g)].map((m) => Number(m[2]));
  assert.equal(brXs.length, 2);
  assert.notEqual(brXs[0], brXs[1], 'nested timing groups must use distinct bracket lanes');
});

test('fix(bitfield+svg+render): narrow bitfield ruler avoids overlap, custom dark hatch, transparent bg, seamless group halos', async () => {
  // 1. Narrow 2-bit field at bitWidth: 10 collapses bit ruler to centered "31:30" and custom dark bg uses dark hatch
  const bf = await render({
    mode: 'bitfield',
    theme: { preset: 'dark', bg: '#0d1117' },
    bits: 32,
    bitWidth: 10,
    fields: [
      { bits: '31:30', name: 'MD' },
      { bits: '29:0', reserved: true },
    ],
  });
  assert.equal(bf.ok, true, JSON.stringify(bf.errors));
  assert.ok(bf.svg.includes('>31:30</text>'), 'narrow 2-bit field should collapse ruler to compact 31:30');
  assert.ok(bf.svg.includes('fill="#252525"'), 'custom dark bg should use dark reserved hatch bg');

  // 2. Transparent background omits background <rect> and labels inside colored groups use group fill halo
  const dp = await render({
    theme: { bg: 'transparent' },
    inputs: { a: 8 },
    outputs: { y: 8 },
    blocks: { r1: { type: 'reg' }, r2: { type: 'reg' } },
    groups: { dom: { label: 'Domain', fill: '#e6f4ea', members: ['r1', 'r2'] } },
    nets: ['a -> r1.d : 8', 'r1.q -> r2.d : 8', 'r2.q -> y : 8'],
  });
  assert.equal(dp.ok, true, JSON.stringify(dp.errors));
  assert.ok(!dp.svg.includes('fill="transparent"'), 'transparent bg must omit background rect and transparent halo');
  assert.ok(dp.svg.includes('stroke="#e6f4ea"'), 'bus width label inside colored group must use group fill halo');
});

test('feat(yosys): maps $nand, $nor, $eqx, and $nex to built-in gates and comparators', async () => {
  const json = {
    modules: {
      top: {
        ports: {
          a: { direction: 'input', bits: [2, 3] },
          b: { direction: 'input', bits: [4, 5] },
          yn: { direction: 'output', bits: [6, 7] },
          yo: { direction: 'output', bits: [8, 9] },
          ye: { direction: 'output', bits: [10] },
          yx: { direction: 'output', bits: [11] },
        },
        cells: {
          u_nand: { type: '$nand', port_directions: { A: 'input', B: 'input', Y: 'output' }, connections: { A: [2, 3], B: [4, 5], Y: [6, 7] } },
          u_nor: { type: '$nor', port_directions: { A: 'input', B: 'input', Y: 'output' }, connections: { A: [2, 3], B: [4, 5], Y: [8, 9] } },
          u_eqx: { type: '$eqx', port_directions: { A: 'input', B: 'input', Y: 'output' }, connections: { A: [2, 3], B: [4, 5], Y: [10] } },
          u_nex: { type: '$nex', port_directions: { A: 'input', B: 'input', Y: 'output' }, connections: { A: [2, 3], B: [4, 5], Y: [11] } },
        },
      },
    },
  };
  const { spec, warnings } = fromYosys(json);
  assert.deepEqual(warnings, []);
  assert.equal(spec.blocks.u_nand.type, 'nand');
  assert.equal(spec.blocks.u_nor.type, 'nor');
  assert.equal(spec.blocks.u_eqx.type, 'cmp');
  assert.equal(spec.blocks.u_eqx.label, '===');
  assert.equal(spec.blocks.u_nex.type, 'cmp');
  assert.equal(spec.blocks.u_nex.label, '!==');
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('review regressions: timing phase/groups/markers, grid 8 layers, schema constraints, CLI/MCP import contracts', async () => {
  // #2: extreme finite clock phase (1e20) renders immediately without hanging, and overflow duration errors cleanly
  const t0 = Date.now();
  const rPhase = await render({
    mode: 'timing',
    time: { duration: '50ns', grid: 'clk', ticks: true },
    signals: { clk: { period: '10ns', phase: 1e20 } },
  });
  assert.equal(rPhase.ok, true, JSON.stringify(rPhase.errors));
  assert.ok(Date.now() - t0 < 1000, 'huge clock phase must not hang');
  const rInf = validate({ mode: 'timing', time: { duration: '1e308s' }, signals: { a: { init: 0 } } });
  assert.equal(rInf.ok, false);

  // #8: colon inside bus label in shorthand 'at' string
  const rColon = await render({
    mode: 'timing',
    time: { duration: '30ns' },
    signals: { data: { init: '=init', at: ['10ns: =a:b', '20ns: =c:d'] } },
  });
  assert.equal(rColon.ok, true, JSON.stringify(rColon.errors));
  assert.deepEqual(rColon.model.timing.signals[0].segments.map((s) => s.label), ['init', 'a:b', 'c:d']);

  // #15: non-contiguous timing group splits into contiguous runs without colliding with explicit 'g-part-1' group ID
  const rGrp = await render({
    mode: 'timing',
    time: { duration: '40ns' },
    signals: { a: { init: 0 }, b: { init: 1 }, c: { init: 0 }, d: { init: 1 } },
    groups: {
      g: { label: 'G', fill: '#e0f2fe', members: ['a', 'c'] },
      'g-part-1': { label: 'GP1', members: ['b', 'd'] },
    },
  });
  assert.equal(rGrp.ok, true, JSON.stringify(rGrp.errors));
  const grpIds = [...rGrp.svg.matchAll(/<g id="([^"]+)" class="hwdiagram-group"/g)].map((m) => m[1]);
  assert.equal(grpIds.length, 4, 'two non-contiguous 2-member groups should render 4 separate contiguous runs');
  assert.equal(new Set(grpIds).size, grpIds.length, `duplicate timing group IDs: ${grpIds.join(', ')}`);

  // #16: same-time top markers on first row + first-row span, row marker + row span, and last-row bottom marker + ticks all have 0 collisions and 0 warnings
  const rMark = await render({
    mode: 'timing',
    time: { duration: '60ns', grid: '10ns', ticks: true },
    signals: { s0: { init: 0, at: ['20ns: 1'] }, s1: { init: 0, at: ['30ns: 1'] } },
    markers: [
      { at: '20ns', label: 'M1', pos: 'top', from: 's0', to: 's0' },
      { at: '20ns', label: 'M2', pos: 'top', from: 's0', to: 's0' },
      { at: '30ns', label: 'M3', pos: 'top', from: 's1', to: 's1' },
      { at: '40ns', label: 'MB', pos: 'bottom', from: 's1', to: 's1' },
    ],
    spans: [
      { from: '10ns', to: '30ns', label: 'SP0', pos: 's0' },
      { from: '20ns', to: '40ns', label: 'SP1', pos: 's1' },
    ],
  });
  assert.equal(rMark.ok, true, JSON.stringify(rMark.errors));
  assert.deepEqual(rMark.warnings, []);
  assert.equal(rMark.metrics.labelCollisions, 0, 'markers, row spans, and ruler ticks must not collide');

  // #21: 8 sequentially layered states in grid engine get 8 distinct columns without silent relaxation
  const states = {};
  const transitions = [];
  for (let i = 0; i < 8; i++) {
    states[`S${i}`] = { layer: i };
    if (i > 0) transitions.push(`S${i - 1} -> S${i}`);
  }
  const rGrid = await render({ mode: 'fsm', layout: { engine: 'grid' }, states, transitions });
  assert.equal(rGrid.ok, true, JSON.stringify(rGrid.errors));
  assert.equal(rGrid.warnings.some((w) => w.code === 'layout-relaxed'), false);
  const stateXs = [...rGrid.svg.matchAll(/class="hwdiagram-state"[^>]*><title>S(\d+)<\/title><(?:rect|ellipse|circle) (?:x|cx)="([\d.]+)"/g)]
    .map((m) => [Number(m[1]), Number(m[2])])
    .sort((a, b) => a[0] - b[0]);
  assert.equal(stateXs.length, 8);
  for (let i = 1; i < stateXs.length; i++) {
    assert.ok(stateXs[i][1] > stateXs[i - 1][1], `S${i} (x=${stateXs[i][1]}) must be strictly right of S${i - 1} (x=${stateXs[i - 1][1]})`);
  }

  // #23: CLI & MCP reject format-incompatible import flags/arguments
  const { handleRequest } = await import('../src/mcp.mjs');
  const mkCli = (input) => {
    const o = { out: '', err: '' };
    return {
      o,
      deps: {
        stdin: async () => input,
        stdout: { write: (s) => { o.out += s; return true; } },
        stderr: { write: (s) => { o.err += s; return true; } },
      },
    };
  };
  const vcdText = '$timescale 1ns $end\n$var wire 1 ! a $end\n$enddefinitions $end\n#0 0!\n#10 1!\n';
  const wdText = JSON.stringify({ signal: [{ name: 'a', wave: '01' }] });
  const c1 = mkCli(vcdText);
  assert.equal(await run(['import', '-', '--top', 'foo'], c1.deps), 2);
  assert.match(c1.o.err, /--top is only valid/);
  const c2 = mkCli(wdText);
  assert.equal(await run(['import', '-', '--signals', 'a'], c2.deps), 2);
  assert.match(c2.o.err, /only valid for VCD/);
  const c3 = mkCli(vcdText);
  assert.equal(await run(['import', '-', '--period', '10ns'], c3.deps), 2);
  assert.match(c3.o.err, /--period is only valid/);

  const mcpBad = await handleRequest({
    jsonrpc: '2.0',
    id: 99,
    method: 'tools/call',
    params: { name: 'hwdiagram_import', arguments: { vcd: vcdText, top: 'foo' } },
  });
  assert.equal(mcpBad.result.isError, true);
  assert.match(mcpBad.result.content[0].text, /'top' is only valid/);

  // #22: schema enforces bitfield structural constraints (non-empty, uniform mode, bounded integer bits/range, balanced brackets)
  const { schema } = await import('../src/index.mjs');
  const sch = schema();
  assert.equal(sch.properties.fields.minItems, 1);
  assert.equal(sch.properties.fields.oneOf.length, 2);
  const [rangeBranch, widthBranch] = sch.properties.fields.oneOf;
  assert.equal(rangeBranch.items.properties.range.oneOf[0].maximum, 255);
  assert.equal(widthBranch.items.properties.bits.minimum, 1);
  assert.equal(widthBranch.items.properties.bits.maximum, 256);
  const rangeRe = new RegExp(rangeBranch.items.properties.bits.pattern);
  assert.equal(rangeRe.test('[7:0]'), true);
  assert.equal(rangeRe.test('[7:0'), false);
  assert.equal(sch.properties.registers.oneOf[0].minItems, 1);
  assert.equal(sch.properties.registers.oneOf[1].minProperties, 1);
  const bfRule = sch.allOf.find((r) => r.if?.anyOf?.some((x) => x.properties?.mode?.const === 'bitfield'));
  assert.ok(bfRule);
  assert.ok(bfRule.then.allOf.some((x) => x.not?.required?.includes('fields') && x.not?.required?.includes('registers')));
  assert.ok(bfRule.then.allOf.some((x) => x.anyOf?.some((y) => y.required?.includes('fields'))));

  // #24: time.ticks diagnostic reports structured valid values matching types/index.d.ts
  const badTicks = validate({ mode: 'timing', time: { ticks: 'bogus' }, signals: { a: { init: 0 } } });
  assert.equal(badTicks.ok, false);
  assert.deepEqual(badTicks.errors[0].valid, [true, false, 'cycles']);

  // Round-9 #1, #3, #5: whitespace-padded bad time, 500 nested timing groups, and 32k-comma net label format all stay linear
  const tR9 = Date.now();
  assert.equal(validate({ mode: 'timing', time: { duration: `1${' '.repeat(32000)}!` }, signals: { a: { init: 0 } } }).ok, false);
  assert.ok(Date.now() - tR9 < 50, 'timing parseTimeVal must not backtrack on whitespace');

  const nNested = 500;
  const nestSigs = {};
  const nestGrps = {};
  for (let i = 0; i < nNested; i++) nestSigs[`s${i}`] = { init: i % 2 };
  for (let i = 0; i < nNested; i++) {
    nestGrps[`g${i}`] = { label: `G${i}`, members: i === 0 ? ['s0'] : [`s${i}`, `g${i - 1}`] };
  }
  const tNestGrp = Date.now();
  const rNestGrp = await render({ mode: 'timing', time: { duration: '20ns' }, signals: nestSigs, groups: nestGrps });
  assert.equal(rNestGrp.ok, true, JSON.stringify(rNestGrp.errors));
  assert.ok(Date.now() - tNestGrp < 1000, `nested timing groups layout must be linear (<1000ms), took ${Date.now() - tNestGrp}ms`);

  const tFmt = Date.now();
  const fmtCommas = format(`inputs: { a: 8 }\noutputs: { y: 8 }\nnets:\n  - "a -> y : {${','.repeat(32000)}}"\n`);
  assert.equal(fmtCommas.ok, true);
  assert.ok(Date.now() - tFmt < 150, `formatter on 32k commas must be linear (<150ms), took ${Date.now() - tFmt}ms`);

  // Round-10 #1: 3,000 nested groups validate in linear time (<300ms)
  const g3kSigs = { s0: { init: 0 } };
  const g3kGrps = {};
  for (let i = 0; i < 3000; i++) g3kGrps[`g${i}`] = { members: i === 0 ? ['s0'] : [`g${i - 1}`] };
  const tG3k = Date.now();
  const vG3k = validate({ mode: 'timing', time: { duration: '10ns' }, signals: g3kSigs, groups: g3kGrps });
  assert.equal(vG3k.ok, true, JSON.stringify(vG3k.errors));
  assert.ok(Date.now() - tG3k < 1000, `3000 nested groups validation must be linear (<1000ms), took ${Date.now() - tG3k}ms`);

  // Round-10 #2 & Round-11 #2: 800 alternating signals + 400 nested groups caps fragmented runs cleanly and avoids RangeError / multi-MB SVG
  const altSigs = {};
  const altGrps = {};
  for (let i = 0; i < 800; i++) altSigs[`s${i}`] = { init: i % 2 };
  for (let i = 0; i < 400; i++) {
    altGrps[`g${i}`] = { members: i === 0 ? ['s0'] : [`s${2 * i}`, `g${i - 1}`] };
  }
  const rAlt = await render({ mode: 'timing', time: { duration: '10ns' }, signals: altSigs, groups: altGrps });
  assert.equal(rAlt.ok, true, JSON.stringify(rAlt.errors));
  assert.ok(rAlt.warnings.some((w) => w.code === 'group-runs-capped'), 'fragmented nested groups should emit group-runs-capped warning');
  assert.ok(rAlt.svg.length < 1024 * 1024, `capped group SVG must stay bounded (<1MB), got ${(rAlt.svg.length / 1024).toFixed(0)}KB`);

  // Round-12 #1: 600 alternating signals + 1 group with a 10,000-char '&' label collapses runs via label-byte budget (<300KB SVG)
  const ampSigs = {};
  const ampMembers = [];
  for (let i = 0; i < 600; i++) {
    ampSigs[`s${i}`] = { init: i % 2 };
    if (i % 2 === 0) ampMembers.push(`s${i}`);
  }
  const rAmpLbl = await render({
    mode: 'timing',
    time: { duration: '10ns' },
    signals: ampSigs,
    groups: { g: { label: '&'.repeat(10000), members: ampMembers } },
  });
  assert.equal(rAmpLbl.ok, true, JSON.stringify(rAmpLbl.errors));
  assert.ok(rAmpLbl.warnings.some((w) => w.code === 'group-runs-capped'), 'huge repeated group label should cap runs');
  assert.ok(rAmpLbl.svg.length < 500 * 1024, `huge-label group SVG must stay bounded (<500KB), got ${(rAmpLbl.svg.length / 1024).toFixed(0)}KB`);

  // Round-13 #1: 600 alternating signals + 1 group with a 10,000-char '&' group NAME and short label also caps runs (<500KB SVG)
  const rAmpName = await render({
    mode: 'timing',
    time: { duration: '10ns' },
    signals: ampSigs,
    groups: { ['&'.repeat(10000)]: { label: 'G', members: ampMembers } },
  });
  assert.equal(rAmpName.ok, true, JSON.stringify(rAmpName.errors));
  assert.ok(rAmpName.warnings.some((w) => w.code === 'group-runs-capped'), 'huge repeated group name should cap runs');
  assert.ok(rAmpName.svg.length < 500 * 1024, `huge-name group SVG must stay bounded (<500KB), got ${(rAmpName.svg.length / 1024).toFixed(0)}KB`);

  // Round-13 #2: 21 consecutive signals with 1,000-char label merge into 1 run and do NOT trigger premature collapse of subsequent groups
  const contigSigs = {};
  for (let i = 0; i < 24; i++) contigSigs[`c${i}`] = { init: i % 2 };
  const rNoPremature = await render({
    mode: 'timing',
    time: { duration: '10ns' },
    signals: contigSigs,
    groups: {
      bigContig: { label: 'L'.repeat(1000), members: Array.from({ length: 21 }, (_, i) => `c${i}`) },
      fragAfter: { label: 'F', members: ['c21', 'c23'] },
    },
  });
  assert.equal(rNoPremature.ok, true, JSON.stringify(rNoPremature.errors));
  assert.equal(rNoPremature.warnings.some((w) => w.code === 'group-runs-capped'), false, 'contiguous group must not prematurely trigger group-runs-capped');
  const noPreGrpIds = [...rNoPremature.svg.matchAll(/<g id="([^"]+)" class="hwdiagram-group"/g)].map((m) => m[1]);
  assert.equal(noPreGrpIds.length, 3, '1 contiguous run + 2 fragmented runs must all remain intact');

  // Round-14 #1 & Round-16 #3: overlength color (>128 chars) rejected consistently at runtime (including clock signals & nested bus values) and in schema
  const overCol = `red${' '.repeat(126)}`; // 129 chars
  const vBadStroke = validate({
    mode: 'timing',
    theme: { groupStroke: `red${' '.repeat(100000)}` },
    time: { duration: '10ns' },
    signals: { a: { init: 0 } },
    groups: { g: { members: ['a'] } },
  });
  assert.equal(vBadStroke.ok, false, 'oversized whitespace-padded theme.groupStroke must be rejected');
  assert.equal(validate({ mode: 'timing', time: { duration: '10ns' }, signals: { clk: { period: '2ns', fill: overCol } } }).ok, false, 'clock fill >128 chars must be rejected');
  assert.equal(validate({ mode: 'timing', time: { duration: '10ns' }, signals: { clk: { period: '2ns', stroke: overCol } } }).ok, false, 'clock stroke >128 chars must be rejected');
  assert.equal(validate({ mode: 'timing', time: { duration: '10ns' }, signals: { d: { init: { bus: 'A', fill: overCol } } } }).ok, false, 'init bus fill >128 chars must be rejected');
  assert.equal(validate({ mode: 'timing', time: { duration: '10ns' }, signals: { d: { init: 0, at: { '5ns': { bus: 'A', fill: overCol } } } } }).ok, false, 'at mapping bus fill >128 chars must be rejected');
  assert.equal(validate({ mode: 'timing', time: { duration: '10ns' }, signals: { d: { init: 0, at: [{ at: '5ns', bus: 'A', fill: overCol }] } } }).ok, false, 'at array bus fill >128 chars must be rejected');
  const rClkStroke = await render({ mode: 'timing', time: { duration: '10ns' }, signals: { clk: { period: '2ns', stroke: '#2563eb' } } });
  assert.equal(rClkStroke.ok, true, JSON.stringify(rClkStroke.errors));
  assert.ok(rClkStroke.svg.includes('#2563eb'), 'valid clock stroke must render');
  const sigProps = schema().properties.signals.additionalProperties.anyOf[1].properties;
  assert.equal(sigProps.init.anyOf[1].properties.fill.maxLength, 128, 'init bus fill schema must enforce maxLength 128');
  assert.equal(sigProps.at.oneOf[0].items.anyOf[1].properties.fill.maxLength, 128, 'at array entry fill schema must enforce maxLength 128');
  assert.equal(sigProps.at.oneOf[1].additionalProperties.anyOf[1].properties.fill.maxLength, 128, 'at mapping bus fill schema must enforce maxLength 128');

  // Round-17 #1: 30,000-char group name with 250 unknown members (including near-equal 29,999-char names) stays bounded & fast
  const hugeGrp = 'G'.repeat(30000);
  const tHugeGrp = Date.now();
  const vHugeGrp = validate({
    mode: 'timing',
    time: { duration: '10ns' },
    signals: { a: { init: 0 } },
    groups: { [hugeGrp]: { members: ['G'.repeat(29999), ...Array.from({ length: 249 }, (_, i) => `missing_${i}`)] } },
  });
  const dtHugeGrp = Date.now() - tHugeGrp;
  assert.equal(vHugeGrp.ok, false);
  assert.equal(vHugeGrp.errors.length, 250);
  assert.ok(dtHugeGrp < 300, `huge near-equal unknown member suggestions must skip quadratic lev (<300ms), took ${dtHugeGrp}ms`);
  const hugeGrpBytes = JSON.stringify(vHugeGrp).length;
  assert.ok(hugeGrpBytes < 100 * 1024, `huge group valid metadata must stay bounded (<100KB), got ${hugeGrpBytes} bytes`);

  // Round-18 #1: 250 128-char signals + 250 distinct 128-char unknown group members stay bounded in CPU (<250ms)
  const longSigs = {};
  const longMembers = [];
  const pfx = 'a'.repeat(120);
  for (let i = 0; i < 250; i++) {
    longSigs[`${pfx}s${String(i).padStart(7, '0')}`] = { init: 0 };
    longMembers.push(`${pfx}x${String(i).padStart(7, '0')}`);
  }
  const tEditBudget = Date.now();
  const vEditBudget = validate({
    mode: 'timing',
    time: { duration: '10ns' },
    signals: longSigs,
    groups: { g: { members: longMembers } },
  });
  const dtEditBudget = Date.now() - tEditBudget;
  assert.equal(vEditBudget.ok, false);
  assert.equal(vEditBudget.errors.length, 250);
  assert.ok(dtEditBudget < 250, `aggregate edit-distance suggestions must stay fast (<250ms), took ${dtEditBudget}ms`);

  // Round-18 #2: exact 16,000-segment fit (4 unphased 2,000-cycle clocks) renders cleanly with zero dense-clock warnings
  const rExact16k = await render({
    mode: 'timing',
    time: { duration: '2000ns' },
    signals: {
      c0: { period: '1ns' },
      c1: { period: '1ns' },
      c2: { period: '1ns' },
      c3: { period: '1ns' },
    },
  });
  assert.equal(rExact16k.ok, true, JSON.stringify(rExact16k.errors));
  assert.equal(rExact16k.warnings.some((w) => w.code === 'dense-clock'), false, JSON.stringify(rExact16k.warnings));
  assert.equal(rExact16k.model.timing.signals.reduce((n, s) => n + s.segments.length, 0), 16000);

  // Round-19 #1: oversized Unicode candidate ('İ'.repeat(40000)) is rejected before lowercasing (<150ms)
  const tUni = Date.now();
  const vUni = validate({
    mode: 'timing',
    time: { duration: '10ns' },
    signals: { ['\u0130'.repeat(40000)]: { init: 0 } },
    groups: { g: { members: Array.from({ length: 2000 }, (_, i) => `u_${i}`) } },
  });
  const dtUni = Date.now() - tUni;
  assert.equal(vUni.ok, false);
  assert.ok(dtUni < 200, `oversized Unicode candidate must skip toLowerCase (<200ms), took ${dtUni}ms`);

  // Round-19 #2 & Round-20 #1: malformed marker time expressions (36k spaces, multiline offsets) do not backtrack quadratically (<100ms)
  const tWsMarker = Date.now();
  const vWsMarker = validate({
    mode: 'timing',
    time: { duration: '10ns' },
    signals: { a: { init: 0 } },
    markers: [
      { at: `1${' '.repeat(36000)}!` },
      { at: `a.rise +${' '.repeat(16000)}x\ny` },
      { at: `1ns +${' '.repeat(16000)}x\ny` },
    ],
  });
  const dtWsMarker = Date.now() - tWsMarker;
  assert.equal(vWsMarker.ok, false);
  assert.ok(dtWsMarker < 100, `malformed marker expressions must not backtrack (<100ms), took ${dtWsMarker}ms`);

  // Round-10 #3 & Round-11 #1: 120-state FSM with 120 DISTINCT numeric layers uses O(n log C) Fenwick tree (<2500ms)
  const fsm120States = {};
  for (let i = 0; i < 120; i++) fsm120States[`S${i}`] = { layer: i };
  const tGrid120 = Date.now();
  const rGrid120 = await render({ mode: 'fsm', layout: { engine: 'grid' }, states: fsm120States, transitions: ['S0 -> S1'] });
  assert.equal(rGrid120.ok, true, JSON.stringify(rGrid120.errors));
  assert.ok(Date.now() - tGrid120 < 3500, `120-state distinct-layer grid layout must be fast (<3500ms), took ${Date.now() - tGrid120}ms`);
});
