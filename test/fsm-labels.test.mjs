import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, render, inspect, formatSpec, describe, schema } from '../src/index.mjs';
import { LOOP_SIDES } from '../src/grammar.mjs';

test('transition style overrides: parsing, validation, and ignored-option warnings', () => {
  const ok = parse({
    layout: { engine: 'circular' },
    states: { A: { initial: true }, B: null },
    transitions: [
      'A -> B : go {pos=0.25, side=left, rotate=auto, dx=-10, dy=5.5, bend=-30, dashed, color=rgb(10, 20, 30)}',
      'B -> A : back {pos=0.8, side=on, rotate=-45, bend=20}',
      'A -> A : spin {loop=top-right, side=right, rotate=0}',
      'B -> B : {hdr, data}',
    ],
  });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.warnings, []);
  assert.deepEqual(ok.model.transitions[0].style, {
    pos: 0.25, side: 'left', rotate: 'auto', dx: -10, dy: 5.5, bend: -30, dashed: true, color: 'rgb(10, 20, 30)',
  });
  assert.deepEqual(ok.model.transitions[1].style, { pos: 0.8, side: 'on', rotate: -45, bend: 20 });
  assert.deepEqual(ok.model.transitions[2].style, { loop: 'top-right', side: 'right', rotate: 0 });
  assert.equal(ok.model.transitions[3].label, '{hdr, data}');
  assert.equal(ok.model.transitions[3].style, undefined);

  // Invalid override values produce bad-net-style
  const bad = parse({
    states: { A: null, B: null },
    transitions: [
      'A -> B : a {pos=1.5}',
      'A -> B : b {side=above}',
      'A -> B : c {rotate=200}',
      'A -> B : d {dx=2000}',
      'A -> B : e {bend=90}',
      'A -> A : f {loop=middle}',
      'A -> B : g {dashed, rotat=30}',
    ],
  });
  assert.equal(bad.errors.length, 7);
  for (const e of bad.errors) assert.equal(e.code, 'bad-net-style');
  assert.equal(bad.errors[6].suggestion, 'rotate');

  // After ':', braces with no recognized style key stay literal label text
  const lit = parse({ states: { A: null, B: null }, transitions: ['A -> B : g {rotat=30}'] });
  assert.deepEqual(lit.errors, []);
  assert.equal(lit.model.transitions[0].label, 'g {rotat=30}');

  // Datapath nets reject FSM transition-only style keys
  const dp = parse({ inputs: { a: 1 }, outputs: { y: 1 }, nets: ['a -> y : 1 {pos=0.5}'] });
  assert.equal(dp.errors[0].code, 'bad-net-style');

  // ignored-option warnings for mismatched bend/loop vs transition kind or engine
  const wLoopBend = parse({
    layout: { engine: 'grid' },
    states: { A: null, B: null },
    transitions: ['A -> A : s {bend=20}', 'A -> B : e {loop=top}'],
  });
  assert.equal(wLoopBend.errors.length, 0);
  assert.equal(wLoopBend.warnings.filter((w) => w.code === 'ignored-option').length, 2);

  for (const engine of ['dot', 'elk']) {
    const wEng = parse({
      layout: { engine },
      states: { A: null, B: null },
      transitions: ['A -> B : e {bend=25}'],
    });
    assert.ok(wEng.warnings.some((w) => w.code === 'ignored-option' && w.path === 'transitions[0]'));
  }
});

test('formatSpec normalizes and preserves transition style overrides while keeping brace labels', () => {
  const src = [
    'states: {A: null, B: null}',
    'transitions:',
    '  - "A->B : go { pos = 0.3 , side = right , rotate = -30 , dx = 5 , dy = -2 , bend = 25 }"',
    '  - "B -> A : {hdr, data}"',
  ].join('\n');
  const r = formatSpec(src, { fix: true });
  assert.equal(r.ok, true);
  assert.match(r.text, /A -> B : go \{pos=0\.3, side=right, rotate=-30, dx=5, dy=-2, bend=25\}/);
  assert.match(r.text, /B -> A : \{hdr, data\}/);
});

test('examples/fsm_circular.yaml renders cleanly with rotated labels and full transitionLabels report', async () => {
  const yaml = readFileSync(new URL('../examples/fsm_circular.yaml', import.meta.url), 'utf8');
  const r = await render(yaml);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.metrics.edgeCrossings, 0);
  assert.equal(r.metrics.labelCollisions, 0);
  assert.equal(r.metrics.droppedLabels, 0);
  const tl = r.metrics.transitionLabels;
  assert.equal(tl.length, 9);
  assert.deepEqual(tl.map((x) => x.transition), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(tl.some((x) => Math.abs(x.angle) > 10), 'alignLabels rotates labels along circular arcs');
  for (const x of tl) {
    assert.ok(!x.overlaps.some((o) => o.startsWith('state ') || o.startsWith('label of ') || o === 'own arrow' || o.startsWith('arrow of ')),
      `unexpected overlap on ${x.edge}: ${JSON.stringify(x.overlaps)}`);
  }

  const ins = await inspect(yaml);
  assert.equal(ins.ok, true);
  assert.equal(ins.metrics.transitionLabels.length, 9);
});

test('circular engine: bend=0 draws straight arc, opposite bends diverge, and loop=<side> places self-loop', async () => {
  const straight = await render({
    layout: { engine: 'circular' },
    states: { A: { initial: true }, B: null },
    transitions: ['A -> B : go {bend=0}'],
  });
  assert.deepEqual(straight.errors, []);
  const m = straight.svg.match(/<path d="M([-\d.]+) ([-\d.]+)C([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/);
  assert.ok(m);
  const [, x0, y0, x1, y1, x2, y2, x3, y3] = m.map(Number);
  // Control points lie on the chord (collinear -> straight line)
  const cross1 = (x3 - x0) * (y1 - y0) - (y3 - y0) * (x1 - x0);
  const cross2 = (x3 - x0) * (y2 - y0) - (y3 - y0) * (x2 - x0);
  assert.ok(Math.abs(cross1) < 1 && Math.abs(cross2) < 1, `expected collinear control points: ${cross1}, ${cross2}`);

  const posB = await render({
    layout: { engine: 'circular' },
    states: { A: { initial: true }, B: null },
    transitions: ['A -> B : go {bend=35, side=on}'],
  });
  const negB = await render({
    layout: { engine: 'circular' },
    states: { A: { initial: true }, B: null },
    transitions: ['A -> B : go {bend=-35, side=on}'],
  });
  assert.notEqual(posB.metrics.transitionLabels[0].y, negB.metrics.transitionLabels[0].y);

  // loop=<side> moves self-loop label to the requested side around the state in both circular and grid
  for (const engine of ['circular', 'grid']) {
    const top = await render({
      layout: { engine },
      states: { A: { initial: true }, B: null },
      transitions: ['A -> B : go', 'B -> B : stay {loop=top}'],
    });
    const bot = await render({
      layout: { engine },
      states: { A: { initial: true }, B: null },
      transitions: ['A -> B : go', 'B -> B : stay {loop=bottom}'],
    });
    const bTop = top.metrics.nodes.find((n) => n.id === 'B');
    const lTop = top.metrics.transitionLabels[1];
    const bBot = bot.metrics.nodes.find((n) => n.id === 'B');
    const lBot = bot.metrics.transitionLabels[1];
    assert.ok(lTop.y < bTop.y, `${engine} loop=top`);
    assert.ok(lBot.y > bBot.y + bBot.height, `${engine} loop=bottom`);
  }
  assert.equal(LOOP_SIDES.length, 8);
});

test('per-label pos, side, rotate, dx, dy take effect across circular, grid, dot, and elk engines', async () => {
  const base = (engine, extra) => ({
    layout: { engine, alignLabels: true },
    states: { A: { initial: true }, B: null, C: null },
    transitions: [`A -> B : go${extra}`, 'B -> C : next', 'C -> A : back', 'B -> B : stay'],
  });

  for (const engine of ['circular', 'grid', 'dot', 'elk']) {
    const rPos0 = await render(base(engine, ' {pos=0.15, side=left, rotate=0}'));
    const rPos1 = await render(base(engine, ' {pos=0.85, side=right, rotate=45}'));
    const rOn = await render(base(engine, ' {pos=0.5, side=on, rotate=0}'));
    const rShift = await render(base(engine, ' {pos=0.5, side=on, rotate=0, dx=14, dy=-9}'));

    for (const r of [rPos0, rPos1, rOn, rShift]) assert.deepEqual(r.errors, []);

    const l0 = rPos0.metrics.transitionLabels[0];
    const l1 = rPos1.metrics.transitionLabels[0];
    const lOn = rOn.metrics.transitionLabels[0];
    const lSh = rShift.metrics.transitionLabels[0];

    assert.equal(l0.angle, 0, `${engine} rotate=0 overrides alignLabels`);
    assert.equal(l1.angle, 45, `${engine} rotate=45`);
    assert.ok(Math.hypot(l1.x - l0.x, l1.y - l0.y) > 10, `${engine} pos=0.15 vs 0.85 moves label`);
    assert.ok(!lOn.overlaps.includes('own arrow'), `${engine} side=on does not flag own arrow`);
    assert.ok(Math.abs((lSh.x - lOn.x) - 14) <= 0.2, `${engine} dx=14`);
    assert.ok(Math.abs((lSh.y - lOn.y) - (-9)) <= 0.2, `${engine} dy=-9`);
  }
});

test('transitionLabels detects forced overlaps with states and other labels and updates labelCollisions', async () => {
  // Push transition 1's label onto state A with a large negative pos/dx, and collide transition 2 onto transition 1
  const clean = await render({
    layout: { engine: 'circular' },
    states: { A: { initial: true }, B: null },
    transitions: ['A -> B : go {pos=0.5, side=on}', 'B -> A : back {pos=0.5, side=left}'],
  });
  const baseL = clean.metrics.transitionLabels[0];
  const stA = clean.metrics.nodes.find((n) => n.id === 'A');
  const dxToA = (stA.x + stA.width / 2) - baseL.x;
  const dyToA = (stA.y + stA.height / 2) - baseL.y;

  const hit = await render({
    layout: { engine: 'circular' },
    states: { A: { initial: true }, B: null },
    transitions: [
      `A -> B : go {pos=0.5, side=on, dx=${Math.round(dxToA)}, dy=${Math.round(dyToA)}}`,
      'B -> A : back {pos=0.5, side=left}',
    ],
  });
  const ov = hit.metrics.transitionLabels[0].overlaps;
  assert.ok(ov.includes('state A'), `expected state A overlap, got ${JSON.stringify(ov)}`);
  assert.ok(hit.metrics.labelCollisions >= 1);
});

test('describe() and schema() document transition label overrides and transitionLabels', () => {
  const d = describe();
  for (const tok of ['pos=0..1', 'side=left|right|on', 'rotate=auto|deg', 'bend=deg', 'loop=', 'transitionLabels']) {
    assert.ok(d.includes(tok), `describe() missing '${tok}'`);
  }
  const s = schema();
  const trDesc = s.properties.transitions.description;
  for (const tok of ['pos=', 'side=', 'rotate=', 'bend=', 'loop=', 'transitionLabels']) {
    assert.ok(trDesc.includes(tok), `schema transition description missing '${tok}'`);
  }
});
