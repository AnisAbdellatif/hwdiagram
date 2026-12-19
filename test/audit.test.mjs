import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { audit, layout, render } from '../src/index.mjs';
import { run } from '../src/cli.mjs';
import { auditGeometry } from '../src/metrics.mjs';
import { measure } from '../src/measure.mjs';

const viewBox = (svg) => /viewBox="([^"]+)"/.exec(svg)[1].split(' ').map(Number);
const example = (name) => readFileSync(new URL(`../examples/${name}.yaml`, import.meta.url), 'utf8');

test('dropped timing bus labels are located, actionable and fail audit and strict output', async () => {
  const spec = { time: { duration: '100ns', width: 100 }, signals: {
    bus: { init: '=VALUE', at: ['5ns: =READ', '10ns: =WRITE'] },
  } };
  const report = await audit(spec);
  assert.equal(report.ok, false);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.issues.map((i) => [i.code, ...i.items]), [
    ['dropped-label', 'bus', 'VALUE'], ['dropped-label', 'bus', 'READ'],
  ]);
  assert.match(report.issues[0].message, /time\.width/);
  const detail = await render(spec, { debug: true, crop: 'issue-2' });
  assert.equal(detail.ok, true);
  assert.equal(detail.metrics.droppedLabels, 2);
  assert.deepEqual(detail.metrics.issues, report.issues);
  assert.equal(detail.svg.match(/class="hwdiagram-debug-issue"/g).length, 2);
  const [x, y, w, h] = viewBox(detail.svg);
  const { at } = report.issues[1];
  assert.ok(Math.abs(x + w / 2 - at.x) < 0.1 && Math.abs(y + h / 2 - at.y) < 0.1);

  for (const args of [['audit', '-', '--json'], ['render', '-', '--strict', '-o', 'out.svg', '--json']]) {
    let stdout = '', writes = 0;
    const exit = await run(args, {
      stdin: async () => JSON.stringify(spec), stdout: { write(s) { stdout += s; } },
      writeFile() { writes++; },
    });
    assert.equal(exit, 1);
    assert.equal(writes, 0);
    const result = JSON.parse(stdout);
    if (args[0] === 'audit') assert.deepEqual(result, report);
    else assert.deepEqual(result.metrics.issues, report.issues);
  }
  const wide = await render({ ...spec, time: { ...spec.time, width: 1600 } });
  assert.deepEqual(wide.metrics.issues, []);
  assert.equal(wide.metrics.droppedLabels, 0);
  for (const value of ['VALUE', 'READ', 'WRITE']) assert.ok(wide.svg.includes(`>${value}</text>`));
});

test('audit distinguishes errors from advisory warnings and always returns issues', async () => {
  const invalid = await audit('states: []');
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.length);
  assert.deepEqual(invalid.issues, []);
  const warning = await audit({ inputs: { a: 1 }, outputs: { y: 1 }, nets: ['a -> y'], typo: true });
  assert.equal(warning.ok, true);
  assert.ok(warning.warnings.some((d) => d.code === 'unknown-key'));
  assert.deepEqual(warning.issues, []);
});

test('FSM segments hit the interior between samples and respect shape, inset and endpoints', () => {
  function issues(shape, points, id = 'B') {
    const nodes = [{ id, shape, x: 40, y: 40, width: 20, height: 20 }];
    const paths = [{ tr: { from: 'A', to: 'C' }, pts: points.map(([x, y]) => ({ x, y })) }];
    return auditGeometry({}, { auditFsm: { nodes, paths } });
  }
  for (const shape of ['ellipse', 'circle', 'rect', 'rounded']) {
    for (const pts of [[[0, 50], [100, 50]], [[0, 0], [100, 100]], [[50, 0], [50, 100]]]) {
      const hits = issues(shape, pts);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].code, 'edge-hits-state');
      assert.deepEqual(hits[0].at, { x: 50, y: 50 });
    }
    assert.deepEqual(issues(shape, [[0, 42], [100, 42]]), []);
    assert.deepEqual(issues(shape, [[0, 50], [100, 50]], 'A'), []);
    assert.deepEqual(issues(shape, [[0, 50], [100, 50]], 'C'), []);
  }
  const corner = [[40, 46], [46, 40]];
  assert.equal(issues('rect', corner).length, 1);
  assert.deepEqual(issues('rounded', corner), []);
  assert.deepEqual(issues('ellipse', corner), []);
});

test('one collision per FSM label pair and one per parallel label hitting a state', async () => {
  const { metrics } = await render({
    states: { A: null, B: null }, layout: { engine: 'grid' },
    transitions: ['A -> B : a {pos=0.5,side=on}', 'A -> B : b {pos=0.5,side=on,dx=12,dy=-10}'],
  });
  assert.equal(metrics.labelCollisions, 1);
  assert.equal(metrics.issues.filter((i) => i.code === 'label-collision').length, 1);
  const transitionLabels = [1, 2].map((transition) => ({
    transition, edge: 'A -> B', label: 'go', x: 10, y: 10, overlaps: ['state S'],
  }));
  const issues = auditGeometry({}, { transitionLabels });
  assert.equal(issues.length, 2);
  assert.notEqual(issues[0].message, issues[1].message);
});

test('cropped viewBoxes include register text and the full timing trace without changing metrics', async () => {
  const register = await render(example('csr_bitfield'), { crop: 'CTRL' });
  const [left, top, width, height] = viewBox(register.svg);
  const reg = await layout(register.model);
  assert.ok(top <= reg.regLayouts[0].y0 && top + height >= reg.regLayouts[0].y1);
  assert.ok(top + height < reg.regLayouts[1].y0);
  for (const [label, size, weight] of [['CTRL', reg.regSz, 1.1], ['0x00', reg.annSz, 1]]) {
    assert.ok(left <= reg.gridX - 10 - measure(label, size) * weight);
  }
  assert.ok(left + width >= reg.gridX + reg.regLayouts[0].lanes[0].width);

  const spec = example('i2s_ain_timing');
  const full = await render(spec);
  const signal = await render(spec, { crop: 'i2s_sclk' });
  const [x, y, w, h] = viewBox(signal.svg);
  const { rows: [row, next] } = await layout(full.model);
  assert.ok(x <= 0 && x + w >= row.x + row.width);
  assert.ok(y <= row.yTop && y + h >= row.yBot && y + h < next.yTop);
  assert.deepEqual(signal.metrics, full.metrics);
});
