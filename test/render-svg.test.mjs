import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../src/index.mjs';
import { esc, num } from '../src/svg.mjs';
import { parse } from '../src/spec.mjs';
import { layout } from '../src/layout.mjs';
import { renderSvg } from '../src/render.mjs';

const DP = 'inputs: {a: 8}\noutputs: {y: 8}\nblocks: {r: {type: reg}}\nnets: [a -> r.d, r.q -> y]\n';
const FSM = 'states: {A: {initial: true}, B: {}}\ntransitions: [A -> B, B -> A]\n';
const ids = (svg) => [...svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);

test('esc strips XML-illegal control characters and lone surrogates; num never prints Infinity', async () => {
  assert.equal(esc('a\u0007b\u0000c\td￿\ud800<'), 'abc\td�&lt;');
  assert.throws(() => num(1e308), /non-finite/);
  assert.equal(num(1.25), '1.3');
  const { errors } = await render('title: "bad\\a title"\n' + DP);
  assert.deepEqual(errors.map((e) => e.code), ['bad-char']);   // the parser rejects them; esc is the second line of defence
});

test('multi-line title sits above the diagram (last baseline 10px over the top)', async () => {
  const { svg } = await render('title: "one\\ntwo\\nthree"\n' + DP);
  const ys = [...svg.matchAll(/<tspan x="[^"]+" y="([^"]+)">/g)].slice(0, 3).map((m) => +m[1]);
  assert.equal(ys.length, 3);
  const reg = /<g id="[^"]+block-r"[^>]*>.*?<rect x="[^"]+" y="([^"]+)"/.exec(svg);
  assert.ok(reg, 'block group present');
  assert.ok(ys[2] <= +reg[1] - 9.9, `last title line ${ys[2]} above block top ${reg[1]}`);
});

test('ids: per-diagram default prefix, opts.idPrefix, unique ids, no unused FSM marker', async () => {
  const a = (await render(DP)).svg, b = (await render(DP.replace('a: 8', 'a: 4'))).svg, f = (await render(FSM)).svg;
  const pa = /aria-labelledby="(\w+)-hwdiagram-title"/.exec(a)[1], pb = /aria-labelledby="(\w+)-hwdiagram-title"/.exec(b)[1];
  assert.notEqual(pa, pb);
  assert.equal(/aria-labelledby="(\w+)-hwdiagram-title"/.exec((await render(DP)).svg)[1], pa, 'stable for the same input');
  for (const svg of [a, b, f]) {
    const all = ids(svg);
    assert.equal(new Set(all).size, all.length, 'ids unique within a diagram');
    for (const [, ref] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(all.includes(ref), `dangling url(#${ref})`);
  }
  assert.ok(!ids(a).some((i) => ids(f).includes(i)), 'datapath and fsm ids never collide');
  assert.ok(!f.includes('arrm'), 'FSM svg has no unused muted marker');
  const own = (await render(DP, { idPrefix: 'x1-' })).svg;
  assert.match(own, /aria-labelledby="x1-hwdiagram-title"/);
  assert.match(own, /<marker id="x1-arr"/);
  assert.match((await render(DP, { idPrefix: '' })).svg, /<title id="hwdiagram-title">/);
});

test('ids: wide default digest and injective idPrefix encoding (C-62 review #11)', async () => {
  const pre = async (spec, o) => /aria-labelledby="([^"]+)hwdiagram-title"/.exec((await render(spec, o)).svg)[1];
  const io = 'inputs: {i: 1}\noutputs: {o: 1}\nnets: [i -> o]\n';
  // these two collided under the old 32-bit FNV digest
  assert.notEqual(await pre(io + 'theme: {stroke: "#0003f8"}\n'), await pre(io + 'theme: {stroke: "#00a7a1"}\n'));
  assert.match(await pre(io), /^r[0-9a-z]{21}-$/);
  const ps = await Promise.all(['page 1-', 'page/1-', 'page_1-'].map((p) => pre(io, { idPrefix: p })));
  assert.equal(new Set(ps).size, 3, ps.join(' '));
  for (const p of ps) assert.match(p, /^[A-Za-z0-9._-]+$/);
});

test('per-element id/class/data-name and <title> tooltips', async () => {
  const { svg } = await render('inputs: {"a_b": 8}\noutputs: {y: 8}\nblocks: {r1: {type: reg}}\ngroups: {g: {label: Stage, members: [r1]}}\nnets: [a_b -> r1.d, r1.q -> y]\n', { idPrefix: 'p-' });
  assert.match(svg, /<g id="p-block-r1" class="hwdiagram-block" data-name="r1" data-type="reg"><title>r1<\/title>/);
  assert.match(svg, /<g id="p-io-a_5f_b" class="hwdiagram-io" data-name="a_b"><title>a_b<\/title>/);
  assert.match(svg, /<g id="p-group-g" class="hwdiagram-group" data-name="g"><title>Stage<\/title>/);
  assert.match(svg, /class="hwdiagram-net" data-name="a_b -&gt; r1.d"><title>a_b -&gt; r1.d<\/title><\/path>/);
  const f = (await render(FSM.replace('A -> B,', 'A -> B: go,'), { idPrefix: 'q-' })).svg;
  assert.match(f, /<g id="q-state-A" class="hwdiagram-state" data-name="A"><title>A<\/title>/);
  assert.match(f, /id="q-transition-1" class="hwdiagram-transition" data-name="A -&gt; B: go"/);
});

test('tiny scale keeps a positive root size', async () => {
  const { svg } = await render(DP, { scale: 0.00001 });
  const [, w, h] = /<svg [^>]*width="([^"]+)" height="([^"]+)"/.exec(svg);
  assert.ok(+w > 0 && +h > 0, `${w}x${h}`);
});

test('ELK direction down: initial arrow of a self-looping state comes from the left, clear of the loop', async () => {
  const { svg } = await render('states: {A: {initial: true}, B: {}}\ntransitions: [A -> A, A -> B]\nlayout: {engine: elk, direction: down}\n');
  const st = /<g id="[^"]+state-A"[^>]*>.*?<ellipse cx="([^"]+)" cy="([^"]+)" rx="([^"]+)"/.exec(svg);
  const dot = /<circle cx="([^"]+)" cy="([^"]+)" r="3"/.exec(svg);
  assert.equal(+dot[2], +st[2], 'arrow at the state centre line');
  assert.ok(+dot[1] < +st[1] - +st[3], 'arrow starts left of the state');
});

test('huge blocks render quickly: the label grid scales its cells with the drawing (C-10)', async () => {
  const t0 = performance.now();
  const { svg, errors } = await render('inputs: {a: 8}\noutputs: {y: 8}\nblocks: {b: {type: box, size: [4000, 4000], ports: {W: [i:8], E: [o:8]}}}\nnets: [a -> b.i, b.o -> y]\n');
  assert.deepEqual(errors, []);
  assert.match(svg, /<svg /);
  assert.ok(performance.now() - t0 < 3000, `${performance.now() - t0} ms`);
});

test('a huge multi-line net label costs bounded grid work (C-10 review #1)', async () => {
  const { parse } = await import('../src/spec.mjs'), { layout } = await import('../src/layout.mjs'), { renderSvg } = await import('../src/render.mjs');
  const { model } = parse('inputs: {a: 1}\noutputs: {b: 1}\nnets: ["a -> b: ' + 'W'.repeat(3000) + '\\nx'.repeat(3000) + '"]\n');
  const g = await layout(model), get = Map.prototype.get;
  let calls = 0;
  Map.prototype.get = function (k) { calls++; return get.call(this, k); };
  try { renderSvg(g, model, {}); } finally { Map.prototype.get = get; }
  assert.ok(calls < 10000, `${calls} Map.get calls`);   // was ~11M
});

test('several slice labels on one bus endpoint are stacked, a repeated slice is labelled once (C-63)', async () => {
  for (const spec of [
    'inputs: {a: 4, b: 4, c: 4}\noutputs: {y: 12}\nnets: ["a -> y[3:0]", "b -> y[7:4]", "c -> y[11:8]"]\n',
    'inputs: {instr: 32}\noutputs: {o1: 7, o2: 4, o3: 5}\nnets: ["instr[6:0] -> o1", "instr[11:8] -> o2", "instr[19:15] -> o3"]\n',
  ]) {
    const { metrics, svg } = await render(spec);
    assert.equal(metrics.labelCollisions, 0);
    for (const s of spec.match(/\[\d+:\d+\]/g)) assert.equal(svg.split(`>${s}<`).length - 1, 1, s);
  }
  const { svg } = await render('inputs: {a: 2}\noutputs: {x: 1, y: 1}\nnets: ["a[1] -> x", "a[1] -> y"]\n');
  assert.equal(svg.split('>[1]<').length - 1, 1);
});

const sliceTexts = (svg, str) => [...svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]*>(\[[^<]*\])<\/text>/g)].filter((m) => !str || m[3] === str).map((m) => ({ x: +m[1], y: +m[2], s: m[3] }));
const netPts = (svg, name) => {
  const d = new RegExp(`<path d="([^"]*)"[^>]*data-name="${name.replace(/[[\]]/g, '\\$&').replace('->', '-&gt;')}"`).exec(svg)[1];
  return [...d.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map((m) => ({ x: +m[1], y: +m[2] }));
};
const segDist = (p, pts) => Math.min(...pts.slice(1).map((b, i) => {
  const a = pts[i], t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1)));
  return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
}));

test('slice labels: one per endpoint, slice and end; same slice string on different endpoints both shown (C-63 review #9)', async () => {
  const r = await render('theme: {fontSize: 25}\ninputs: {a: 1, b: 1}\nblocks: {r: {type: box, ports: {W: [a:2, b:2]}}}\nnets: ["a -> r.a[0]", "b -> r.b[0]"]\n');
  assert.deepEqual(r.errors, []);
  assert.equal(sliceTexts(r.svg, '[0]').length, 2);
  assert.equal(r.metrics.labelCollisions, 0);
});

test('slice labels sit at their net\'s tap and never overprint, however many share an endpoint (C-63, CI-27 review #10)', async () => {
  const r = await render('inputs: {y: 12}\noutputs: {a: 4, b: 4, c: 4}\nnets: ["y[3:0] -> a", "y[7:4] -> b", "y[11:8] -> c"]\n');
  for (const [s, to] of [['[3:0]', 'a'], ['[7:4]', 'b'], ['[11:8]', 'c']]) {
    const [t] = sliceTexts(r.svg, s), mid = { x: t.x + 12, y: t.y - 4 };
    const own = segDist(mid, netPts(r.svg, `y${s} -> ${to}`));
    for (const o of ['a', 'b', 'c'].filter((o) => o !== to)) {
      // the label is nearer its own wire than the other branches (the shared trunk is common to all)
      assert.ok(own <= segDist(mid, netPts(r.svg, `y${['[3:0]', '[7:4]', '[11:8]'][['a', 'b', 'c'].indexOf(o)]} -> ${o}`)) + 0.5, `${s} at ${JSON.stringify(t)}`);
    }
  }
  const n = 66, many = await render(`inputs: {${[...Array(n)].map((_, k) => `i${k}: 1`).join(', ')}}\noutputs: {q: ${n}}\nblocks: {r: {type: reg, ports: {W: ["d:${n}"], E: ["q:${n}"]}}}\nnets: [${[...Array(n)].map((_, k) => `"i${k} -> r.d[${k}]"`).join(', ')}, r.q -> q]\n`);
  assert.deepEqual(many.errors, []);
  const ts = sliceTexts(many.svg);
  assert.equal(ts.length, n);
  assert.equal(new Set(ts.map((t) => `${t.x},${t.y}`)).size, n, 'no two slice labels at one spot');
  assert.equal(many.metrics.labelCollisions, 0);
});

test('measure: per-glyph ASCII widths, conservative widths for other glyphs, wide ones wider (CI-29)', async () => {
  const { measure } = await import('../src/measure.mjs');
  assert.ok(measure('WWWWWW', 10) > 3 * measure('iiiiii', 10));
  assert.ok(measure('MAX_DATA', 10) > measure('max_data', 10));
  assert.equal(measure('é', 10), 7.5);
  assert.equal(measure('Ж', 10), 10);
  // review M4: wide small letters and symbols outside the narrow scripts get a full em
  for (const c of ['œ', 'ж', '™', '☀', '→', 'Ω']) assert.equal(measure(c, 10), 10, c);
  assert.equal(measure('e\u0301', 10), measure('e', 10), 'combining marks add no width');
  assert.equal(measure('漢', 10), 11.6);
  assert.equal(measure('ab\nW', 10), measure('W', 10) > measure('ab', 10) ? measure('W', 10) : measure('ab', 10));
});

test('non-ASCII I/O labels are not clipped (CI-29 review #12)', async () => {
  for (const l of ['Ж'.repeat(18), 'Ω'.repeat(18), 'ж'.repeat(18)]) {
    const r = await render(`inputs: {i: {width: 1, label: "${l}"}}\noutputs: {o: 1}\nnets: [i -> o]\n`);
    assert.deepEqual(r.errors, []);
    const vb = /viewBox="([\d.-]+) /.exec(r.svg)[1], t = /<text x="([\d.-]+)"[^>]*text-anchor="end"[^>]*>([^<]*)<\/text>/.exec(r.svg);
    // real Liberation Sans advance widths (em): Ж 0.923, Ω 0.748, ж 0.669; 12 px default font
    const real = { Ж: 0.923, Ω: 0.748, ж: 0.669 }[l[0]] * 18 * 12;
    assert.ok(+t[1] - real >= +vb, `${l[0]}: text starts at ${+t[1] - real}, canvas at ${vb}`);
  }
});

test('opts.hops draws one hop per crossing of different sources; off by default (CI-30)', async () => {
  const { readFileSync } = await import('node:fs');
  const ex = readFileSync(new URL('../examples/gain_control.yaml', import.meta.url), 'utf8');
  const off = await render(ex), on = await render(ex, { hops: true });
  assert.doesNotMatch(off.svg, /hwdiagram-hop/);
  assert.equal((on.svg.match(/class="hwdiagram-hop"/g) ?? []).length, on.metrics.edgeCrossings);
  assert.ok(on.metrics.edgeCrossings > 0);
});

test('layout.hops: true turns hops on from the spec; opts.hops still overrides (CI-30)', async () => {
  const { readFileSync } = await import('node:fs');
  const ex = readFileSync(new URL('../examples/gain_control.yaml', import.meta.url), 'utf8').replace(/^layout:.*$/m, '') + '\nlayout: {hops: true}\n';
  assert.match((await render(ex)).svg, /hwdiagram-hop/);
  assert.doesNotMatch((await render(ex, { hops: false })).svg, /hwdiagram-hop/);
});

test('H2: slices of bits wired fully in parallel stay at their own ends', async () => {
  const r = await render({ inputs: { i: 4 }, outputs: { o: 8 }, nets: ['i[0] -> o[5]', 'i[1] -> o[6]'] });
  const pts = netPts(r.svg, 'i[0] -> o[5]'), src = pts[0], dst = pts.at(-1);
  const near = (t, p) => Math.abs(t.x - p.x) < 40;
  for (const s of ['[0]', '[1]']) assert.ok(near(sliceTexts(r.svg, s)[0], src), `${s} at the source`);
  for (const s of ['[5]', '[6]']) assert.ok(near(sliceTexts(r.svg, s)[0], dst), `${s} at the sink`);
});

test('M3: 1000 coincident bits place their slice labels fast, without collisions', async () => {
  const n = 1000, spec = { inputs: { i: n }, outputs: { o: n }, nets: [...Array(n)].map((_, k) => `i[${k}] -> o[${k}]`) };
  const { model } = parse(spec), g = await layout(model), info = {};
  const t = performance.now(), svg = renderSvg(g, model, info, {});
  assert.ok(performance.now() - t < 1000, 'well under the old ~3 s');
  assert.equal(sliceTexts(svg).length, 2 * n);
  const ys = new Set(sliceTexts(svg).map((m) => `${m.x},${m.y}`));
  assert.equal(ys.size, 2 * n);
});

test('slice labels keep off unrelated wires: the branch side or a slide along the run (modules example)', async () => {
  const { readFileSync } = await import('node:fs'), { measure } = await import('../src/measure.mjs');
  const r = await render(readFileSync(new URL('../examples/modules.yaml', import.meta.url), 'utf8'));
  const wire = netPts(r.svg, 'a[0] -> fa0.a');
  for (const m of r.svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]*text-anchor="(\w+)"[^>]*>(\[\d\])<\/text>/g)) {
    const w = measure(m[4], 9), x0 = m[3] === 'end' ? +m[1] - w : +m[1], y0 = +m[2] - 9, y1 = +m[2] + 2.7;
    for (let i = 1; i < wire.length; i++) {
      const [a, b] = [wire[i - 1], wire[i]];
      const cut = Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x0 + w && Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1;
      assert.ok(!cut, `${m[4]} at ${m[1]},${m[2]} sits on a[0]'s wire`);
    }
  }
});

test('same-colour wires and buses scale arrowheads at both ends', async () => {
  const { svg, errors } = await render({
    inputs: { a: 1, b: 8, c: 8 }, outputs: { x: 1, y: 8, z: 8 },
    nets: ['a -> x', 'b -> y', 'c -> z {thick, bidir}'],
  });
  assert.deepEqual(errors, []);
  const sizes = new Map([...svg.matchAll(/<marker id="([^"]+)"[^>]*markerWidth="([^"]+)"/g)]
    .map(([, id, width]) => [id, Number(width)]));
  const widths = new Map();
  for (const [path, width, end] of svg.matchAll(/<path [^>]*stroke-width="([^"]+)"[^>]*marker-end="url\(#([^)]+)\)"[^>]*class="hwdiagram-net"/g)) {
    widths.set(Number(width), sizes.get(end));
    if (width === '3.5') {
      const start = /marker-start="url\(#([^)]+)\)"/.exec(path)[1];
      assert.equal(sizes.get(start), sizes.get(end));
    }
  }
  assert.equal(widths.get(1.4), 9);
  assert.ok(widths.get(3) > widths.get(1.4));
  assert.ok(widths.get(3.5) > widths.get(3));
});

test('negated names render with explicit overlines and keep their original wiring', async () => {
  const { svg, model, errors } = await render({
    inputs: { a: 8 },
    blocks: { g: { type: 'box', ports: { W: ['/EN'] }, label: '/RESET\nI/O & /X' } },
    nets: ['a -> g./EN : 8 /CS'],
  });
  assert.deepEqual(errors, []);
  assert.equal(model.nets[0].to, 'g./EN');
  assert.equal(model.nets[0].label, '/CS');
  assert.match(svg, /data-name="a -&gt; g\.\/EN"/);
  assert.match(svg, />RESET<\/tspan><tspan[^>]*>I\/O &amp; X<\/tspan><\/text>/);
  assert.match(svg, />8 CS<\/text>/);
  assert.match(svg, />EN<\/text>/);
  assert.equal((svg.match(/class="hwdiagram-overline"/g) ?? []).length, 4);
});

test('timing signals support overlines with and without a subtitle', async () => {
  const { svg, errors } = await render({ mode: 'timing', time: { duration: '20ns' },
    signals: { a: { label: '/CS', init: 1 }, b: { label: '/RST_2', sub: 'async', init: 0 } } });
  assert.deepEqual(errors, []);
  assert.match(svg, />CS<\/text>/);
  assert.match(svg, />RST_2<\/text>/);
  assert.match(svg, />\(async\)<\/text>/);
  assert.equal((svg.match(/class="hwdiagram-overline"/g) ?? []).length, 2);
});

test('measurement ignores only negation slashes and ordinary slashes remain literal', async () => {
  const { measure } = await import('../src/measure.mjs');
  const { labelText } = await import('../src/svg.mjs');
  assert.equal(measure('8 /DATA[7:0] (/CS)', 12), measure('8 DATA[7:0] (CS)', 12));
  const literal = 'I/O A/B /tmp/file /file.svg https://host/x 1/2 /';
  assert.equal(labelText(literal), literal);
  assert.equal(labelText('/A < /B'), 'A &lt; B');
});

test('feedback loops and inverted ports keep arrowhead clearance and stem length before bends', async () => {
  const { layout, renderSvg } = await import('../src/index.mjs');
  const spec = {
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
  const { model, errors } = await render(spec);
  assert.deepEqual(errors, []);
  const g = await layout(model);
  const svg = renderSvg(g, model);
  // Every net path segment entering its target arrowhead has >= 14px straight stem after any bend
  const paths = [...svg.matchAll(/<path d="([^"]+)"[^>]*marker-end[^>]*data-name="([^"]+)"/g)];
  assert.equal(paths.length, 5);
  for (const [, d, name] of paths) {
    const pts = [...d.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map((m) => ({ x: +m[1], y: +m[2] }));
    const a = pts[pts.length - 2], b = pts[pts.length - 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    assert.ok(len >= 14, `${name}: final segment ${len.toFixed(1)}px is too short before arrowhead`);
  }
  // Feedback net D-FF.nQ -> D-FF.D runs below +UB -> D-FF.S arrowhead (does not cross arrowhead triangle)
  const sEdge = g.edges.find((e) => e.net.to === 'D-FF.S');
  const fbEdge = g.edges.find((e) => e.net.from === 'D-FF.nQ' && e.net.to === 'D-FF.D');
  const sTipY = sEdge.sections[0].endPoint.y + 6.4; // bubble outer edge
  const fbHorizY = fbEdge.sections[0].bendPoints[1].y;
  assert.ok(fbHorizY >= sTipY + 14, `feedback y=${fbHorizY} must clear S arrowhead ending at y=${sTipY + 8}`);
});
