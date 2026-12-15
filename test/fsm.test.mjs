import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, layout, renderSvg, render, inspect, validate } from '../src/index.mjs';
import { run } from '../src/cli.mjs';

const SIMPLE_FSM = `
title: Simple FSM
states:
  IDLE: { initial: true, outputs: "busy=0" }
  RUN: "Running\\nState"
  DONE: { accepting: true, shape: circle }
  HALT:
transitions:
  - IDLE -> RUN : start
  - RUN -> RUN : wait
  - RUN -> DONE : ok {thick, color=#2a7}
  - DONE -> HALT : stop {dashed, bidir}
  - HALT -> IDLE : rst
`;

test('FSM parsing: auto-detect, shorthands, styles, parallel transitions, datapath mode tag', () => {
  const r = parse(SIMPLE_FSM);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.model.mode, 'fsm');
  assert.equal(r.model.title, 'Simple FSM');
  assert.equal(r.model.states.IDLE.initial, true);
  assert.equal(r.model.states.IDLE.outputs, 'busy=0');
  assert.equal(r.model.states.IDLE.shape, 'ellipse');
  assert.equal(r.model.states.RUN.label, 'Running\nState');
  assert.equal(r.model.states.DONE.accepting, true);
  assert.equal(r.model.states.DONE.shape, 'circle');
  assert.equal(r.model.states.HALT.label, 'HALT');
  assert.equal(r.model.transitions.length, 5);
  assert.deepEqual(r.model.transitions[2].style, { thick: true, color: '#2a7' });
  assert.deepEqual(r.model.transitions[3].style, { dashed: true, bidir: true });

  // Parallel transitions between same pair + explicit mode: fsm
  const par = parse({
    mode: 'fsm',
    states: { A: null, B: null },
    transitions: ['A -> B : ev1', 'A -> B : ev2', 'B -> A : back'],
  });
  assert.deepEqual(par.errors, []);
  assert.equal(par.model.transitions.length, 3);

  // Datapath mode includes mode: 'datapath'
  const dp = parse({ inputs: { a: 1 }, outputs: { y: 1 }, nets: ['a -> y'] });
  assert.deepEqual(dp.errors, []);
  assert.equal(dp.model.mode, 'datapath');
});

test('FSM validation errors and warnings', () => {
  const codes = (spec, kind = 'errors') => parse(spec)[kind].map((d) => d.code);

  // bad mode
  const badMode = parse({ mode: 'fms', states: { A: null } });
  assert.ok(badMode.errors.some((e) => e.code === 'bad-option' && e.suggestion === 'fsm'));

  // mixed-mode: FSM with datapath keys
  assert.ok(codes({ states: { A: null }, blocks: { b: { type: 'reg' } } }).includes('mixed-mode'));
  assert.ok(codes({ mode: 'fsm', states: { A: null }, inputs: { a: 1 }, clock: 'clk' }).filter((c) => c === 'mixed-mode').length === 2);

  // mixed-mode: datapath with states/transitions
  assert.ok(codes({ mode: 'datapath', inputs: { a: 1 }, states: { A: null } }).includes('mixed-mode'));

  // unknown-state with valid + suggestion
  const unk = parse({ states: { IDLE: null, RUN: null }, transitions: ['IDLE -> RUn : go'] });
  assert.equal(unk.errors[0].code, 'unknown-state');
  assert.deepEqual(unk.errors[0].valid, ['IDLE', 'RUN']);
  assert.equal(unk.errors[0].suggestion, 'RUN');

  // bad-name, bad-option, bad-layout, unknown-key on state
  const stErr = parse({
    states: {
      'bad name': null,
      S1: { label: 123, outputs: 45, initial: 'yes', accepting: 1, shape: 'star', fill: '<bad>', dash: -2, layer: 'middle', bogus: true },
    },
  });
  assert.ok(stErr.errors.some((e) => e.code === 'bad-name'));
  assert.ok(stErr.errors.some((e) => e.code === 'bad-option' && e.path === 'states.S1.shape'));
  assert.ok(stErr.errors.some((e) => e.code === 'bad-layout' && e.path === 'states.S1.layer'));
  assert.ok(stErr.warnings.some((w) => w.code === 'unknown-key' && w.path === 'states.S1.bogus'));

  // transition-syntax
  assert.ok(codes({ states: { A: null }, transitions: ['not a transition'] }).includes('transition-syntax'));

  // empty-spec
  assert.ok(codes({ mode: 'fsm', states: {} }).includes('empty-spec'));

  // unconnected-state warning (> 1 states) vs single state (no warning)
  assert.ok(codes({ states: { A: null, B: null, C: null }, transitions: ['A -> B'] }, 'warnings').includes('unconnected-state'));
  assert.deepEqual(codes({ states: { A: null }, transitions: [] }, 'warnings'), []);
});

test('FSM layout: sizing, initial FIRST layer, self-loops, groups', async () => {
  const spec = {
    states: {
      S0: { initial: true, outputs: 'y=0' },
      S1: { shape: 'circle' },
      S2: { shape: 'rounded', layer: 'last' },
      S3: { shape: 'rect' },
    },
    transitions: [
      'S0 -> S1 : a',
      'S1 -> S1 : loop1',
      'S1 -> S1 : loop2',
      'S1 -> S2 : b',
      'S0 -> S3 : c',
      'S3 -> S2 : d',
    ],
    groups: {
      mid: { label: 'Middle', members: ['S1', 'S3'] },
    },
    layout: { engine: 'elk' },
  };
  const { model, errors } = parse(spec);
  assert.deepEqual(errors, []);
  const g = await layout(model);
  assert.equal(g.mode, 'fsm');
  assert.equal(g.children.length, 4);
  assert.equal(g.groups.length, 1);
  assert.equal(g.selfLoops.length, 2);
  assert.equal(g.selfLoops[0].indexOnState, 0);
  assert.equal(g.selfLoops[1].indexOnState, 1);

  const byId = Object.fromEntries(g.children.map((c) => [c.id, c]));
  // Circle has equal width & height
  assert.equal(byId.S1.width, byId.S1.height);
  // Initial S0 is leftmost, S2 (layer: last) is rightmost
  assert.ok(byId.S0.x < byId.S1.x);
  assert.ok(byId.S1.x < byId.S2.x);
  // Group encloses its members
  const gr = g.groups[0];
  assert.ok(byId.S1.x >= gr.x && byId.S1.x + byId.S1.width <= gr.x + gr.width);
  assert.ok(byId.S3.x >= gr.x && byId.S3.x + byId.S3.width <= gr.x + gr.width);
});

test('FSM SVG rendering: initial arrow, double ring, Moore divider, self-loops, styles, groups', async () => {
  const spec = {
    title: 'FSM & <Test>',
    states: {
      INIT: { initial: true, outputs: 'en=0' },
      WORK: { shape: 'rounded', outputs: 'en=1' },
      END: { accepting: true, shape: 'circle' },
      BOX: { shape: 'rect', accepting: true },
    },
    transitions: [
      'INIT -> WORK : go',
      'WORK -> WORK : busy',
      'WORK -> WORK : retry',
      'WORK -> END : done {thick, color=#c00}',
      'END -> BOX : next {dashed, bidir}',
    ],
    groups: {
      core: { label: 'Core', members: ['WORK', 'END'] },
    },
    layout: { engine: 'elk' },
  };
  const r = await render(spec);
  assert.deepEqual(r.errors, []);
  const svg = r.svg;
  assert.match(svg, /^<svg /);
  assert.match(svg, /<\/svg>$/);
  // XML escaped title
  assert.ok(svg.includes('FSM &amp; &lt;Test&gt;'));
  // Initial dot + arrow
  assert.ok(svg.includes('r="3"'));
  assert.match(svg, /marker-end="url\(#r\w+-arr\)"/);
  // Double ring on accepting circle & rect (fill="none" inner outline)
  assert.ok(svg.includes('fill="none" stroke="#000" stroke-width="1.3"'));
  // Moore divider line
  assert.ok(svg.includes('stroke-width="1.1"'));
  assert.ok(svg.includes('en=0') && svg.includes('en=1'));
  // Self-loops rendered as cubic Beziers
  const beziers = svg.match(/<path d="M[^"]+ C[^"]+"/g) ?? [];
  assert.equal(beziers.length, 2);
  assert.notEqual(beziers[0], beziers[1]); // staggered heights
  // Styled edges + custom color marker + bidir start marker
  assert.ok(svg.includes('stroke="#c00"'));
  assert.match(svg, /id="r\w+-arrc1"/);
  assert.ok(svg.includes('stroke-dasharray="4 3"'));
  assert.match(svg, /marker-start="url\(#r\w+-arr_s\)"/);
  // Group drawn before states
  assert.ok(svg.indexOf('Core') < svg.indexOf('WORK'));
  // Deterministic
  const r2 = await render(spec);
  assert.equal(r.svg, r2.svg);
});

test('FSM initial arrow respects layout direction', async () => {
  for (const direction of ['right', 'down', 'left', 'up']) {
    const r = await render({
      layout: { direction },
      states: { A: { initial: true }, B: null },
      transitions: ['A -> B : go'],
    });
    assert.deepEqual(r.errors, []);
    assert.ok(r.svg.includes('r="3"'), direction);
    assert.ok(r.metrics.canvas.width > 0 && r.metrics.canvas.height > 0, direction);
  }
});

test('inspect() on FSM returns states, transitions, groups, and metrics', async () => {
  const res = await inspect({
    title: 'Arbiter',
    states: { IDLE: { initial: true }, GNT0: { accepting: true, outputs: 'gnt=1' } },
    transitions: ['IDLE -> GNT0 : req0', 'GNT0 -> IDLE : !req0 {dashed}'],
    groups: { g: { label: 'G', members: ['GNT0'] } },
  });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'fsm');
  assert.equal(res.title, 'Arbiter');
  assert.equal(res.states.length, 2);
  assert.equal(res.states[0].initial, true);
  assert.equal(res.states[1].outputs, 'gnt=1');
  assert.equal(res.transitions.length, 2);
  assert.deepEqual(res.transitions[1].style, { dashed: true });
  assert.equal(res.groups.length, 1);
  assert.ok(res.metrics.canvas.width > 0);
  assert.equal(res.metrics.edgeCrossings, 0);
});

test('examples/fsm.yaml parses clean, renders well-formed SVG, and passes CLI validate/render', async () => {
  const yaml = readFileSync(new URL('../examples/fsm.yaml', import.meta.url), 'utf8');
  const v = validate(yaml);
  assert.equal(v.ok, true);
  assert.deepEqual(v.warnings, []);
  const r = await render(yaml);
  assert.deepEqual(r.errors, []);
  assert.equal(r.metrics.edgeCrossings, 0);
  assert.equal(r.metrics.labelCollisions, 0);
  assert.equal(r.metrics.droppedLabels, 0);

  const files = { 'examples/fsm.yaml': yaml };
  const mk = () => {
    const o = { out: '', err: '' };
    return {
      o,
      deps: {
        stdout: { write: (s) => (o.out += s) },
        stderr: { write: (s) => (o.err += s) },
        readFile: (p) => files[p] ?? (() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); })(),
        writeFile() {},
        spawn: () => ({ status: 0 }),
      },
    };
  };
  let h = mk();
  assert.equal(await run(['validate', 'examples/fsm.yaml'], h.deps), 0);
  h = mk();
  assert.equal(await run(['render', 'examples/fsm.yaml', '-o', 'out.svg', '--json'], h.deps), 0);
  const out = JSON.parse(h.o.out);
  assert.equal(out.ok, true);
  assert.ok(out.metrics.canvas.width > 0);
});
