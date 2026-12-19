import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { edgeCrossings, labelCollisions, overlap, auditGeometry } from '../src/metrics.mjs';
import { render, inspect } from '../src/index.mjs';
import { debugOverlay } from '../src/debug.mjs';

// brute-force reference: the pre-sweep pairwise definitions
const EPS = 0.5, orient = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
const axis = (a, b) => Math.abs(a.y - b.y) < EPS || Math.abs(a.x - b.x) < EPS;
const segs = (pl) => pl.points.slice(1).map((b, i) => [pl.points[i], b]);
function refCrossings(pls) {
  let n = 0;
  for (let i = 0; i < pls.length; i++) for (let j = i + 1; j < pls.length; j++) {
    if (pls[i].group === pls[j].group) continue;
    for (const [a, b] of segs(pls[i])) for (const [c, d] of segs(pls[j])) {
      if (!axis(a, b) || !axis(c, d)) { if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) n++; continue; }
      const ah = Math.abs(a.y - b.y) < EPS, ch = Math.abs(c.y - d.y) < EPS;
      if (ah === ch) continue;
      const [h0, h1, v0, v1] = ah ? [a, b, c, d] : [c, d, a, b];
      const inside = (v, lo, hi) => v > Math.min(lo, hi) + EPS && v < Math.max(lo, hi) - EPS;
      if (inside(v0.x, h0.x, h1.x) && inside(h0.y, v0.y, v1.y)) n++;
    }
  }
  return n;
}
const refLabels = (ls, bs) => ls.reduce((n, l, i) => n + ls.slice(i + 1).filter((o) => overlap(l, o)).length + bs.filter((b) => overlap(l, b)).length, 0);

test('swept crossing and label metrics equal the pairwise definitions', () => {
  let seed = 7;
  const rnd = (m) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return Math.floor((seed / 2 ** 31) * m); };
  for (let k = 0; k < 40; k++) {
    const pls = Array.from({ length: 12 }, () => {
      let p = { x: rnd(200), y: rnd(200) };
      const pts = [p];
      for (let i = 0; i < 4; i++) { p = rnd(3) ? (i % 2 ? { x: p.x, y: rnd(200) } : { x: rnd(200), y: p.y }) : { x: rnd(200), y: rnd(200) }; pts.push(p); }
      return { group: rnd(5), points: pts };
    });
    assert.equal(edgeCrossings(pls), refCrossings(pls));
    const box = () => { const x = rnd(200), y = rnd(200); return { x0: x, y0: y, x1: x + rnd(40), y1: y + rnd(20) }; };
    const ls = Array.from({ length: 15 }, box), bs = Array.from({ length: 8 }, box);
    assert.equal(labelCollisions(ls, bs), refLabels(ls, bs));
  }
});

test('metrics on a 200-state ring stay fast', async () => {
  const n = 200, states = Array.from({ length: n }, (_, i) => `s${i}: {${i ? '' : 'initial: true'}}`).join(', ');
  const tr = Array.from({ length: n }, (_, i) => `"s${i} -> s${(i + 1) % n}: t${i}"`).join(', ');
  const t0 = performance.now();
  const { metrics } = await render(`states: {${states}}\ntransitions: [${tr}]\nlayout: {engine: elk}\n`);
  assert.ok(metrics.edgeCrossings >= 0);
  assert.ok(performance.now() - t0 < 20000);
});

test('debug overlay draws dot curve geometry: control polygon, points, label anchor', async () => {
  const { svg } = await render('states: {A: {initial: true}, B: {}}\ntransitions: ["A -> B: go", B -> A]\n', { debug: true });
  const dbg = svg.slice(svg.indexOf('class="hwdiagram-debug"'));
  assert.equal((dbg.match(/<polyline /g) ?? []).length, 2);
  assert.ok((dbg.match(/<rect [^>]*width="4" height="4" fill="#16a34a"/g) ?? []).length >= 4);
  assert.equal((dbg.match(/<path d="M[^"]*h6M/g) ?? []).length, 1);
});

test('auditGeometry detects wire-hits-arrow, short-arrow-stem, short-bubble-stub, wire-hits-node, and label-collision', () => {
  const g = {
    children: [
      { id: 'D-FF', x: 128, y: 35, width: 92, height: 110, ports: [] },
      { id: 'OBS', x: 260, y: 120, width: 40, height: 40, ports: [] },
    ],
    groups: [],
    edges: [],
  };
  const info = {
    labels: [
      { x0: 10, y0: 10, x1: 50, y1: 22 },
      { x0: 30, y0: 15, x1: 70, y1: 27 },
    ],
    audit: {
      anchors: [{ x: 226.4, y: 108.3, rawX: 220, rawY: 108.3, side: 'E', bubble: 3.2 }],
      edges: [
        { net: { from: '/RESET', to: 'D-FF.R' }, sections: [{ startPoint: { x: 62, y: 21 }, bendPoints: [{ x: 174, y: 21 }], endPoint: { x: 174, y: 28.6 } }] },
        { net: { from: '+UB', to: 'D-FF.S' }, sections: [{ startPoint: { x: 62, y: 169 }, bendPoints: [{ x: 174, y: 169 }], endPoint: { x: 174, y: 151.4 } }] },
        { net: { from: 'D-FF.nQ', to: 'D-FF.D' }, sections: [{ startPoint: { x: 226.4, y: 108.3 }, bendPoints: [{ x: 230, y: 108.3 }, { x: 230, y: 155 }, { x: 118, y: 155 }, { x: 118, y: 71.7 }], endPoint: { x: 128, y: 71.7 } }] },
        { net: { from: 'A', to: 'B' }, sections: [{ startPoint: { x: 240, y: 140 }, endPoint: { x: 320, y: 140 } }] },
      ],
      arrows: [
        { net: '/RESET -> D-FF.R', source: '/RESET', end: 'to', from: { x: 174, y: 21 }, tip: { x: 174, y: 28.6 }, size: 9, arrowLen: 8, stemLen: 7.6, hasBend: true, x0: 170.5, y0: 20.6, x1: 177.5, y1: 28.6 },
        { net: '+UB -> D-FF.S', source: '+UB', end: 'to', from: { x: 174, y: 169 }, tip: { x: 174, y: 151.4 }, size: 9, arrowLen: 8, stemLen: 17.6, hasBend: true, x0: 170.5, y0: 151.4, x1: 177.5, y1: 159.4 },
        { net: 'D-FF.nQ -> D-FF.D', source: 'D-FF.nQ', end: 'to', from: { x: 118, y: 71.7 }, tip: { x: 128, y: 71.7 }, size: 9, arrowLen: 8, stemLen: 10, hasBend: true, x0: 120, y0: 68.2, x1: 128, y1: 75.2 },
      ],
    },
  };
  const issues = auditGeometry(g, info);
  const codes = new Set(issues.map((i) => i.code));
  for (const c of ['wire-hits-arrow', 'short-arrow-stem', 'short-bubble-stub', 'wire-hits-node', 'label-collision']) {
    assert.ok(codes.has(c), `expected ${c} in ${JSON.stringify(issues)}`);
  }
  const hit = issues.find((i) => i.code === 'wire-hits-arrow');
  assert.deepEqual(hit.items, ['D-FF.nQ -> D-FF.D', '+UB -> D-FF.S']);
  assert.deepEqual(hit.at, { x: 174, y: 155 });

  // debugOverlay renders arrowhead boxes and numbered issue pins
  const S = (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? v[i] : ''), '');
  const dbg = debugOverlay(g, info, { debug: true }, S, (x) => String(x));
  assert.ok(dbg.includes('class="hwdiagram-debug-issue"'));
  assert.equal((dbg.match(/class="hwdiagram-debug-issue"/g) ?? []).length, issues.length);
  assert.ok(dbg.includes('stroke="#ef4444"'));
});

test('all examples and inverted-port D-FF stress fixture pass geometry audit with 0 issues', async () => {
  const dir = new URL('../examples/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.yaml')).sort()) {
    const r = await render(readFileSync(new URL(f, dir), 'utf8'));
    assert.equal(r.ok, true, f);
    assert.equal(r.metrics.labelCollisions, r.metrics.issues.filter((i) => i.code === 'label-collision').length, f);
    assert.deepEqual(r.metrics.issues, [], `${f}: ${JSON.stringify(r.metrics.issues)}`);
  }
  const dff = {
    inputs: { '/RESET': 1, CLK: 1, '+UB': 1 },
    outputs: { Q: 1 },
    blocks: {
      'D-FF': {
        type: 'box', shape: 'rect',
        ports: { N: ['R'], W: ['D', 'CLK'], E: ['Q', 'nQ'], S: ['S'] },
        invert: ['R', 'nQ', 'S'], clocks: ['CLK'],
      },
    },
    nets: ['/RESET -> D-FF.R', 'CLK -> D-FF.CLK', '+UB -> D-FF.S', 'D-FF.Q -> Q', 'D-FF.nQ -> D-FF.D'],
  };
  const ins = await inspect(dff);
  assert.equal(ins.ok, true);
  assert.deepEqual(ins.metrics.issues, []);
});

test('stress fixtures, audit CLI, crop rendering, stable-ids, and MCP summary', async () => {
  const { run } = await import('../src/cli.mjs');
  const { handleRequest } = await import('../src/mcp.mjs');
  const stressDir = new URL('./fixtures/stress/', import.meta.url);
  for (const f of readdirSync(stressDir).filter((x) => x.endsWith('.yaml')).sort()) {
    const r = await render(readFileSync(new URL(f, stressDir), 'utf8'));
    assert.equal(r.ok, true, `${f}: ${JSON.stringify(r.errors)}`);
    assert.deepEqual(r.metrics.issues, [], `${f}: ${JSON.stringify(r.metrics.issues)}`);
  }

  // CLI audit exits 0 on valid stress fixture, 1 on invalid spec
  const sink = () => {
    let s = '';
    return { write: (c) => { s += c; return true; }, text: () => s };
  };
  const out1 = sink(), err1 = sink();
  const c1 = await run(['audit', 'test/fixtures/stress/dff_feedback.yaml', '--json'], { stdout: out1, stderr: err1 });
  assert.equal(c1, 0);
  assert.equal(JSON.parse(out1.text()).ok, true);

  const out2 = sink(), err2 = sink();
  const c2 = await run(['audit', '-', '--json'], {
    stdin: async () => 'blocks: { bad: { type: nope } }', stdout: out2, stderr: err2,
  });
  assert.equal(c2, 1);
  assert.equal(JSON.parse(out2.text()).ok, false);

  // crop zooms viewBox around a named block while keeping full metrics
  const dffText = readFileSync(new URL('dff_feedback.yaml', stressDir), 'utf8');
  const full = await render(dffText);
  const cropped = await render(dffText, { crop: 'D-FF', scale: 4 });
  assert.equal(cropped.ok, true, JSON.stringify(cropped.errors));
  assert.ok(cropped.svg.includes('viewBox="'));
  const vbW = Number(/viewBox="[\d.-]+ [\d.-]+ ([\d.-]+) /.exec(cropped.svg)[1]);
  assert.ok(vbW < full.metrics.canvas.width, `expected cropped width ${vbW} < full ${full.metrics.canvas.width}`);
  assert.equal(cropped.metrics.canvas.width, full.metrics.canvas.width);

  // invalid crop target produces bad-option error
  const badCrop = await render(dffText, { crop: 'NO_SUCH_BLOCK' });
  assert.equal(badCrop.ok, false);
  assert.equal(badCrop.errors[0].code, 'bad-option');

  // MCP hwdiagram_render returns compact summary and supports crop
  const res = await handleRequest({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'hwdiagram_render', arguments: { spec: dffText, crop: 'D-FF', image: false } },
  });
  const payload = JSON.parse(res.result.content[0].text);
  assert.deepEqual(payload.summary, { ok: true, issueCount: 0 });
});

test('auditGeometry detects collinear-overlap, wire-hits-label, edge-hits-state, and text-clip', () => {
  const g = { children: [], groups: [], edges: [] };
  const info = {
    viewBox: { x0: 0, y0: 0, x1: 100, y1: 100 },
    labels: [
      { x0: 20, y0: 20, x1: 60, y1: 36 },
      { x0: 90, y0: 10, x1: 120, y1: 24 },
    ],
    clipChecks: [
      { name: 'R:RESET', box: { x0: 10, y0: 5, x1: 22, y1: 45 }, bounds: { x0: 10, y0: 10, x1: 24, y1: 40 } },
    ],
    audit: {
      anchors: [], arrows: [],
      edges: [
        { net: { from: 'A', to: 'B' }, sections: [{ startPoint: { x: 0, y: 28 }, endPoint: { x: 80, y: 28 } }] },
        { net: { from: 'C', to: 'D' }, sections: [{ startPoint: { x: 10, y: 28 }, endPoint: { x: 50, y: 28 } }] },
      ],
    },
    auditFsm: {
      nodes: [{ id: 'MID', shape: 'ellipse', x: 40, y: 40, width: 40, height: 30 }],
      paths: [{ tr: { from: 'S0', to: 'S1' }, pts: [{ x: 0, y: 55 }, { x: 60, y: 55 }, { x: 120, y: 55 }] }],
    },
  };
  const codes = new Set(auditGeometry(g, info).map((i) => i.code));
  for (const c of ['collinear-overlap', 'wire-hits-label', 'edge-hits-state', 'text-clip']) {
    assert.ok(codes.has(c), `expected ${c}, got ${[...codes].join(', ')}`);
  }
});

test('auditGeometry merges collinear splits and allows sliced-bus merges into a shared target port', async () => {
  const g = { children: [], groups: [], edges: [] };
  const info = {
    labels: [],
    audit: {
      anchors: [{ x: 0, y: 10, bubble: 3.2 }],
      edges: [
        // straight horizontal run split into 3 collinear pieces (no actual bend)
        { net: { from: 'X', to: 'Y' }, sections: [{ startPoint: { x: 0, y: 10 }, bendPoints: [{ x: 2, y: 10 }, { x: 50, y: 10 }], endPoint: { x: 56, y: 10 } }] },
        // two different sources merging onto the same target port segment (sliced bus)
        { net: { from: 'a', fromSlice: '', to: 'r.d', toSlice: '[3:0]' }, sections: [{ startPoint: { x: 0, y: 40 }, bendPoints: [{ x: 20, y: 40 }], endPoint: { x: 60, y: 40 } }] },
        { net: { from: 'b', fromSlice: '', to: 'r.d', toSlice: '[7:4]' }, sections: [{ startPoint: { x: 10, y: 40 }, endPoint: { x: 60, y: 40 } }] },
      ],
      arrows: [
        { net: 'X -> Y', source: 'X', end: 'to', from: { x: 50, y: 10 }, tip: { x: 56, y: 10 }, size: 9, arrowLen: 8, x0: 48, y0: 6.5, x1: 56, y1: 13.5 },
      ],
    },
  };
  assert.deepEqual(auditGeometry(g, info), []);

  // bidir debug highlight marks only the hit arrowhead box red (not both ends)
  const bidirInfo = {
    labels: [],
    audit: {
      anchors: [],
      edges: [
        { net: { from: 'A', to: 'B', style: { bidir: true } }, sections: [{ startPoint: { x: 20, y: 50 }, endPoint: { x: 100, y: 50 } }] },
        { net: { from: 'C', to: 'D' }, sections: [{ startPoint: { x: 24, y: 20 }, endPoint: { x: 24, y: 80 } }] },
      ],
      arrows: [
        { net: 'A -> B', source: 'A', end: 'from', from: { x: 100, y: 50 }, tip: { x: 20, y: 50 }, size: 9, arrowLen: 8, x0: 20, y0: 46.5, x1: 28, y1: 53.5 },
        { net: 'A -> B', source: 'A', end: 'to', from: { x: 20, y: 50 }, tip: { x: 100, y: 50 }, size: 9, arrowLen: 8, x0: 92, y0: 46.5, x1: 100, y1: 53.5 },
      ],
    },
  };
  const S = (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? v[i] : ''), '');
  const dbg = debugOverlay(g, bidirInfo, { debug: true }, S, (x) => String(x));
  assert.ok(dbg.includes('x="20" y="46.5" width="8" height="7" fill="none" stroke="#ef4444"'));
  assert.ok(dbg.includes('x="92" y="46.5" width="8" height="7" fill="none" stroke="#64748b"'));
});

test('CLI stable-ids, id-prefix, crop issue-1, and visual-diff flag validation', async () => {
  const { run } = await import('../src/cli.mjs');
  const { execFileSync } = await import('node:child_process');
  const sink = () => { let s = ''; return { write: (c) => { s += c; return true; }, text: () => s }; };

  // --id-prefix on stdin render
  const out1 = sink(), err1 = sink();
  const c1 = await run(['render', '-', '--id-prefix', 'mypfx-'], {
    stdin: async () => 'inputs: {a: 1}\noutputs: {y: 1}\nnets: [a -> y]',
    stdout: out1, stderr: err1,
  });
  assert.equal(c1, 0);
  assert.ok(out1.text().includes('id="mypfx-hwdiagram-title"'));

  // --stable-ids derives <basename>- prefix
  const out2 = sink(), err2 = sink();
  const c2 = await run(['render', 'test/fixtures/stress/dff_feedback.yaml', '--stable-ids', '-o', '-'], {
    stdout: out2, stderr: err2,
  });
  assert.equal(c2, 0);
  assert.ok(out2.text().includes('id="dff_5f_feedback-hwdiagram-title"'));

  // --crop issue-1 reports clean error when diagram has 0 issues
  const out3 = sink(), err3 = sink();
  const c3 = await run(['render', 'test/fixtures/stress/dff_feedback.yaml', '--crop', 'issue-1', '-o', '-'], {
    stdout: out3, stderr: err3,
  });
  assert.equal(c3, 1);
  assert.ok(err3.text().includes("crop 'issue-1' out of range"));

  // audit CLI exits 1 on a valid spec that triggers a geometry issue (tight forced ELK edgeNode spacing on inverted port)
  const out4 = sink(), err4 = sink();
  const compactIssueSpec = [
    'layout: {elk: {"elk.spacing.edgeNode": "10"}}',
    'inputs: {r: 1, clk: 1, s: 1}',
    'outputs: {q: 1}',
    'blocks:',
    '  ff: {type: box, shape: rect, ports: {N: [r], W: [d, clk], E: [q, nq], S: [s]}, invert: [r, nq, s], clocks: [clk]}',
    'nets: [r -> ff.r, clk -> ff.clk, s -> ff.s, ff.q -> q, ff.nq -> ff.d]',
  ].join('\n');
  const c4 = await run(['audit', '-', '--json'], { stdin: async () => compactIssueSpec, stdout: out4, stderr: err4 });
  assert.equal(c4, 1);
  const a4 = JSON.parse(out4.text());
  assert.equal(a4.ok, false);
  assert.ok(a4.issues.length > 0, `expected geometry issues, got ${out4.text()}`);

  // crop issue-1 succeeds and shrinks viewBox on a diagram with an issue
  const out5 = sink(), err5 = sink();
  const c5 = await run(['render', '-', '--crop', 'issue-1', '--scale', '4'], {
    stdin: async () => compactIssueSpec, stdout: out5, stderr: err5,
  });
  assert.equal(c5, 0, err5.text());
  assert.ok(out5.text().includes('viewBox="'));

  // visual-diff.mjs exits 2 on invalid --threshold / --scale
  assert.throws(() => execFileSync('node', ['scripts/visual-diff.mjs', 'examples/pipeline.yaml', '--threshold', 'nope'], { stdio: 'pipe' }), (e) => e.status === 2);
  assert.throws(() => execFileSync('node', ['scripts/visual-diff.mjs', 'examples/pipeline.yaml', '--scale', '0'], { stdio: 'pipe' }), (e) => e.status === 2);
});

test('audit regression fixes: fdp determinism, compact inverted ports, dest bubble stub, diagonal hit, timing/bitfield/fsm', async () => {
  const { execFileSync } = await import('node:child_process');
  // 1. fdp (grouped circular FSM) renders with 0 issues across repeated calls and stays deterministic across fresh processes
  const fsmCirc = readFileSync(new URL('../examples/fsm_circular.yaml', import.meta.url), 'utf8');
  const first = await render(fsmCirc);
  assert.deepEqual(first.metrics.issues, []);
  for (let i = 0; i < 4; i++) {
    const again = await render(fsmCirc);
    assert.deepEqual(again.metrics.issues, []);
  }
  const svgA = execFileSync('node', ['bin/hwdiagram.mjs', 'render', 'examples/fsm_circular.yaml', '--stable-ids', '-o', '-'], { encoding: 'utf8' });
  const svgB = execFileSync('node', ['bin/hwdiagram.mjs', 'render', 'examples/fsm_circular.yaml', '--stable-ids', '-o', '-'], { encoding: 'utf8' });
  assert.equal(svgA, svgB);

  // 2. compact density clears inverted ports and thick bidir buses
  const bidirCompact = await render({
    inputs: { a: 8, b: 8, c: 1, d: 1 },
    outputs: { y: 8 },
    blocks: {
      r1: { type: 'reg', en: true, clk: true, rst: 'async', init: 0, invert: ['d', 'q', 'rst'] },
      op1: { type: 'add' },
      op2: { type: 'sub' },
    },
    nets: [
      'a -> op1.a', 'r1.q -> op1.b', 'op1.y -> op2.a', 'b -> op2.b',
      'op2.y -> r1.d {bidir, thick}', 'c -> r1.en', 'd -> r1.clk', 'd -> r1.rst', 'r1.q -> y',
    ],
    layout: { density: 'compact' },
  });
  assert.equal(bidirCompact.ok, true);
  assert.deepEqual(bidirCompact.metrics.issues, []);

  // 3. auditGeometry detects destination-end short-bubble-stub and diagonal wire-hits-node
  const g = { children: [{ id: 'BLK', x: 40, y: 40, width: 40, height: 40, ports: [] }], groups: [], edges: [] };
  const info = {
    labels: [],
    audit: {
      anchors: [{ x: 10, y: 10, bubble: 3.2 }],
      edges: [
        { net: { from: 'SRC', to: 'DST.in' }, sections: [{ startPoint: { x: 10, y: 80 }, bendPoints: [{ x: 12, y: 10 }], endPoint: { x: 10, y: 10 } }] },
        { net: { from: 'P', to: 'Q' }, sections: [{ startPoint: { x: 0, y: 0 }, endPoint: { x: 120, y: 120 } }] },
      ],
      arrows: [],
    },
  };
  const issues = auditGeometry(g, info);
  assert.ok(issues.some((i) => i.code === 'short-bubble-stub' && i.message.includes('(to)')));
  assert.ok(issues.some((i) => i.code === 'wire-hits-node' && i.items.includes('BLK')));

  // 4. duplicate net keys match short-arrow-stem per edgeIdx (not overwritten map key)
  const dupInfo = {
    labels: [],
    audit: {
      anchors: [],
      edges: [
        { net: { from: 'A', to: 'B' }, sections: [{ startPoint: { x: 0, y: 10 }, bendPoints: [{ x: 5, y: 10 }], endPoint: { x: 5, y: 20 } }] },
        { net: { from: 'A', to: 'B' }, sections: [{ startPoint: { x: 0, y: 40 }, bendPoints: [{ x: 5, y: 40 }], endPoint: { x: 40, y: 40 } }] },
      ],
      arrows: [
        { edgeIdx: 0, net: 'A -> B', source: 'A', end: 'to', from: { x: 5, y: 10 }, tip: { x: 5, y: 20 }, size: 9, arrowLen: 8, x0: 1.5, y0: 12, x1: 8.5, y1: 20 },
      ],
    },
  };
  assert.ok(auditGeometry({ children: [], groups: [], edges: [] }, dupInfo).some((i) => i.code === 'short-arrow-stem'));

  // 5. bitfield register crop and multiline clipChecks
  const bf = await render({
    mode: 'bitfield',
    bits: 8,
    legend: true,
    registers: [
      { name: 'CTRL', offset: '0x00', fields: [{ bits: '7:4', name: 'MODE\nSEL' }, { bits: '3:0', name: '/EN' }] },
      { name: 'STAT', offset: '0x04', fields: [{ bits: '7:0', name: 'VAL' }] },
    ],
  }, { crop: 'CTRL' });
  assert.equal(bf.ok, true, JSON.stringify(bf.errors));
  assert.deepEqual(bf.metrics.issues, []);

  // 6. timing negated stress fixture validates cleanly with 0 warnings and 0 issues
  const tm = await render(readFileSync(new URL('./fixtures/stress/timing_negated.yaml', import.meta.url), 'utf8'));
  assert.equal(tm.ok, true);
  assert.deepEqual(tm.warnings, []);
  assert.deepEqual(tm.metrics.issues, []);
});
