import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, render, inspect, formatSpec } from '../src/index.mjs';

test('caption renders underneath datapath and FSM diagrams with proper bounds, escaping, and multi-line support', async () => {
  const dpBase = { title: 'Adder', inputs: { a: 8, b: 8 }, outputs: { y: 8 }, blocks: { u: { type: 'add' } }, nets: ['a -> u.a', 'b -> u.b', 'u.y -> y'] };
  const dpWithCap = { ...dpBase, caption: 'Figure 1: 8-bit adder <a + b>\nSecond line' };

  const r0 = await render(dpBase);
  const r1 = await render(dpWithCap);
  assert.deepEqual(r1.errors, []);
  assert.deepEqual(r1.warnings, []);
  assert.equal(r1.model.caption, 'Figure 1: 8-bit adder <a + b>\nSecond line');
  assert.ok(r1.svg.includes('<g class="hwdiagram-caption">'));
  assert.ok(r1.svg.includes('Figure 1: 8-bit adder &lt;a + b&gt;'));
  assert.ok(r1.svg.includes('<tspan'));
  assert.ok(r1.svg.includes('Second line'));
  assert.ok(r1.metrics.canvas.height > r0.metrics.canvas.height, 'caption increases canvas height');

  // Caption y must sit below the diagram title and blocks
  const capY = Number(/<g class="hwdiagram-caption"><text[^>]*y="([^"]+)"/.exec(r1.svg)[1]);
  const maxNodeBottom = Math.max(...r1.metrics.nodes.map((n) => n.y + n.height));
  assert.ok(capY > maxNodeBottom, `caption y (${capY}) should be below diagram bottom (${maxNodeBottom})`);

  // FSM mode with caption only (no title) and numeric caption
  const fsm = await render({ caption: 42, states: { A: { initial: true }, B: null }, transitions: ['A -> B : go'] });
  assert.deepEqual(fsm.errors, []);
  assert.equal(fsm.model.caption, '42');
  assert.ok(fsm.svg.includes('<g class="hwdiagram-caption"><text'));
  assert.ok(fsm.svg.includes('>42</text></g>'));

  // Wide caption expands viewBox width so it never clips
  const narrow = await render({ states: { A: null } });
  const wide = await render({ caption: 'A very long descriptive figure caption underneath a single tiny state', states: { A: null } });
  assert.ok(wide.metrics.canvas.width > narrow.metrics.canvas.width);
});

test('caption validation, inspect(), and formatSpec() canonical ordering', async () => {
  // Invalid caption type -> bad-option error
  const bad = parse({ caption: ['not', 'a', 'string'], states: { A: null } });
  assert.ok(bad.errors.some((e) => e.code === 'bad-option' && e.path === 'caption'));

  // inspect() exposes caption when present and omits it when absent
  const i1 = await inspect({ title: 'T', caption: 'Cap', states: { A: null } });
  assert.equal(i1.ok, true);
  assert.equal(i1.caption, 'Cap');
  const i2 = await inspect({ title: 'T', states: { A: null } });
  assert.equal(i2.ok, true);
  assert.equal('caption' in i2, false);

  // formatSpec orders caption immediately after title
  const fmt = formatSpec('states:\n  A:\ncaption: Bottom text\ntitle: Top text\n');
  assert.equal(fmt.ok, true);
  const keys = fmt.text.split('\n').filter((l) => /^[a-z]+:/.test(l)).map((l) => l.split(':')[0]);
  assert.deepEqual(keys, ['title', 'caption', 'states']);
});

test('FSM layout.alignLabels rotates transition labels along curves (dot) and segments (elk) while keeping text upright', async () => {
  const yaml = readFileSync(new URL('../examples/fsm.yaml', import.meta.url), 'utf8');

  // Default (alignLabels omitted / false): no rotated text
  const def = await render(yaml);
  assert.deepEqual(def.errors, []);
  assert.equal(def.svg.includes('transform="rotate('), false);

  // dot engine with alignLabels: true
  const alignedDot = await render(`${yaml}\nlayout:\n  alignLabels: true\n`);
  assert.deepEqual(alignedDot.errors, []);
  assert.deepEqual(alignedDot.warnings, []);
  assert.equal(alignedDot.metrics.droppedLabels, 0);
  const rots = [...alignedDot.svg.matchAll(/transform="rotate\((-?[\d.]+) (-?[\d.]+) (-?[\d.]+)\)"/g)].map((m) => Number(m[1]));
  assert.ok(rots.length > 0, 'diagonal dot transitions should have rotated labels');
  for (const deg of rots) {
    assert.ok(deg >= -90 && deg < 90, `rotated label angle ${deg} must stay upright in [-90, 90)`);
    assert.ok(Math.abs(deg) >= 0.5, `tiny angle ${deg} should snap to 0`);
  }

  // elk engine with direction: down produces vertical segments -> -90 deg aligned labels
  const alignedElk = await render({
    layout: { engine: 'elk', direction: 'down', alignLabels: true },
    states: { S0: { initial: true }, S1: null, S2: null },
    transitions: ['S0 -> S1 : down_ev', 'S1 -> S2 : next_ev'],
  });
  assert.deepEqual(alignedElk.errors, []);
  assert.ok(alignedElk.svg.includes('transform="rotate(-90 '), 'vertical ELK edge label should rotate -90 deg');
});

test('layout.alignLabels validation, datapath ignored-option warning, and formatSpec typo fix', () => {
  // Invalid value -> bad-layout
  const bad = parse({ layout: { alignLabels: 'yes' }, states: { A: null } });
  assert.ok(bad.errors.some((e) => e.code === 'bad-layout' && e.path === 'layout.alignLabels'));

  // Datapath mode -> ignored-option warning
  const dp = parse({ inputs: { a: 1 }, outputs: { y: 1 }, nets: ['a -> y'], layout: { alignLabels: true } });
  assert.deepEqual(dp.errors, []);
  assert.ok(dp.warnings.some((w) => w.code === 'ignored-option' && w.path === 'layout.alignLabels'));

  // formatSpec --fix repairs single-character typo on alignLabels
  const fixed = formatSpec('layout:\n  alignLabel: true\nstates:\n  A:\n', { fix: true });
  assert.equal(fixed.ok, true);
  assert.ok(fixed.text.includes('alignLabels: true'));
});
