import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render, validate, inspect, format } from '../src/index.mjs';

test('timing: multi-rate I2S-to-AIN example validates and renders clean SVG with bands, X regions, and markers', async () => {
  const yaml = readFileSync(new URL('../examples/i2s_ain_timing.yaml', import.meta.url), 'utf8');
  const v = validate(yaml);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.deepEqual(v.warnings, []);

  const r = await render(yaml);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.model.mode, 'timing');
  assert.ok(r.svg.includes('hwdiagram-timing-bands'));
  assert.ok(r.svg.includes('hwdiagram-signal'));
  assert.ok(r.svg.includes('hwdiagram-marker'));
  assert.ok(r.svg.includes('i2s_sclk'));
  assert.ok(r.svg.includes('(12 MHz)'));
  assert.ok(r.svg.includes('(50 MHz)'));
  assert.ok(r.svg.includes('>MSB<'));
  assert.ok(r.svg.includes('>LSB<'));
  assert.equal(r.metrics.labelCollisions, 0);
  assert.equal(r.metrics.droppedLabels, 0);
});

test('timing: supports bus segments, tri-state z, grid lines, ticks, spans, arrows, and dark theme', async () => {
  const spec = {
    title: 'SPI Transaction',
    theme: 'dark',
    time: { unit: 'ns', duration: 600, grid: 'sclk', bands: false, lines: true, ticks: true },
    signals: {
      sclk: { freq: '10MHz', duty: 0.5 },
      cs_n: { init: 1, at: ['sclk.fall[0]: 0', 'sclk.fall[4]: 1'] },
      mosi: {
        init: 'z',
        at: [
          { at: 'sclk.fall[0]', bus: '0xA5', fill: '#24425f' },
          { at: 'sclk.fall[2]', bus: '0x3C' },
          { at: 'sclk.fall[4]', val: 'z' },
        ],
      },
      miso: { init: 'x', at: ['sclk.fall[0]: 0', { at: 'sclk.fall[1]', bus: 'RESP' }, 'sclk.fall[3]: 1', 'sclk.fall[4]: x'] },
    },
    markers: [
      { at: 'sclk.rise[1]', label: 'SAMPLE', pos: 'top' },
      { at: 'sclk.fall[4]', label: 'DONE', pos: 'bottom' },
    ],
    spans: [
      { from: 'sclk.fall[0]', to: 'sclk.fall[2]', label: 'CMD', pos: 'top' },
      { from: 'sclk.fall[2]', to: 'sclk.fall[4]', label: 'DATA', pos: 'bottom', color: '#10b981' },
    ],
    arrows: [
      { from: 'cs_n.fall[0]', to: 'miso.change[-1]', label: 't_en', dash: '3 2' },
    ],
  };
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.ok(r.svg.includes('hwdiagram-timing-grid'));
  assert.ok(r.svg.includes('hwdiagram-timing-ticks'));
  assert.ok(r.svg.includes('hwdiagram-span'));
  assert.ok(r.svg.includes('hwdiagram-arrow'));
  assert.ok(r.svg.includes('0xA5'));
  assert.ok(r.svg.includes('0x3C'));
  assert.ok(r.svg.includes('RESP'));
  assert.ok(r.svg.includes('CMD'));
  assert.ok(r.svg.includes('DATA'));
  assert.ok(r.svg.includes('t_en'));
  assert.ok(r.svg.includes('SAMPLE'));
  assert.ok(r.svg.includes('DONE'));
  assert.ok(r.svg.includes('<polygon'));
  assert.equal(r.metrics.labelCollisions, 0);
});

test('timing: inspect() reports mode, time window, signals, markers, spans, and arrows', async () => {
  const yaml = readFileSync(new URL('../examples/i2s_ain_timing.yaml', import.meta.url), 'utf8');
  const res = await inspect(yaml);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'timing');
  assert.equal(res.signals.length, 8);
  assert.equal(res.markers.length, 4);
  assert.deepEqual(res.spans, []);
  assert.deepEqual(res.arrows, []);
  assert.equal(res.time.durationNs, 1800);
});

test('timing: diagnostics catch unknown signals, cycles, mixed-mode keys, out-of-range, duplicates, and dense clocks', async () => {
  const mixed = validate({ mode: 'timing', inputs: { a: 1 }, signals: { clk: { freq: '10MHz' } } });
  assert.equal(mixed.ok, false);
  assert.ok(mixed.errors.some((e) => e.code === 'mixed-mode'));

  const unk = validate({ signals: { clk: { freq: '10MHz' }, d: { clock: 'clkk', bits: '01' } } });
  assert.equal(unk.ok, false);
  assert.ok(unk.errors.some((e) => e.code === 'unknown-signal' && e.suggestion === 'clk'));

  const cyc = validate({
    signals: {
      a: { init: 0, at: ['b.rise: 1'] },
      b: { init: 0, at: ['a.rise: 1'] },
    },
  });
  assert.equal(cyc.ok, false);
  assert.ok(cyc.errors.some((e) => e.code === 'timing-cycle'));

  const warns = validate({
    time: { duration: '100ns' },
    layout: { direction: 'right' },
    signals: {
      fast: { freq: '50GHz' },
      d: { init: 0, at: ['20ns: 1', '20ns: 0', '200ns: 1'] },
    },
    markers: [{ at: '150ns', label: 'LATE' }],
  });
  assert.equal(warns.ok, true);
  assert.ok(warns.warnings.some((w) => w.code === 'ignored-option'));
  assert.ok(warns.warnings.some((w) => w.code === 'dense-clock'));
  assert.ok(warns.warnings.some((w) => w.code === 'duplicate-event'));
  assert.ok(warns.warnings.some((w) => w.code === 'timing-out-of-range'));

  const rDense = await render({ time: { duration: '100ns' }, signals: { fast: { freq: '50GHz' } } });
  assert.equal(rDense.ok, true);
  assert.ok(rDense.svg.includes('<rect'));

  const fmtRes = format('signals:\n  clk: {freq: 10MHz}\ntime:\n  unit: ns\n');
  assert.equal(fmtRes.ok, true);
  assert.ok(fmtRes.text.indexOf('time:') < fmtRes.text.indexOf('signals:'));

  const fixRes = format('signls:\n  clk: {freq: 10MHz, phse: 0.25}\n  d: {ini: 0, at: ["clk.rise[0]: 1"]}\ntime:\n  duraton: 100ns\nmrkers:\n  - {at: "clk.rise[0]", labl: A}\n', { fix: true });
  assert.equal(fixRes.ok, true);
  assert.equal(fixRes.changed, true);
  assert.equal(validate(fixRes.text).ok, true, JSON.stringify(validate(fixRes.text).errors));
});

test('timing: active-low pulse, lane-stacked overlapping markers/spans, row spans, same-row arrows, and --debug', async () => {
  const spec = {
    time: { unit: 'ns', duration: 300, grid: 'clk', ticks: true },
    signals: {
      clk: { freq: '10MHz' },
      rst_n: { init: 1, clock: 'clk', at: ['clk.fall[0]: pulse'] },
      data: { init: 'x', clock: 'clk', start: 'clk.rise[0]', bits: '101', end: 'z' },
    },
    markers: [
      { at: 'clk.rise[0]', label: 'M1', pos: 'top' },
      { at: 'clk.rise[0] + 10ns', label: 'M2', pos: 'top' },
      { at: 'clk.fall[1]', label: 'B1', pos: 'bottom' },
      { at: 'clk.fall[1] + 10ns', label: 'B2', pos: 'bottom' },
    ],
    spans: [
      { from: 'clk.rise[0]', to: 'clk.rise[2]', label: 'OUTER', pos: 'top' },
      { from: 'clk.rise[0]', to: 'clk.rise[1]', label: 'INNER', pos: 'top' },
      { from: 'clk.rise[0]', to: 'clk.rise[2]', label: 'DATA_WIN', pos: 'data' },
    ],
    arrows: [
      { from: 'rst_n.fall[0]', to: 'rst_n.rise[0]', label: '1T' },
    ],
  };
  const r = await render(spec, { debug: true });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.metrics.labelCollisions, 0);
  assert.ok(r.svg.includes('hwdiagram-debug'));
  assert.ok(r.svg.includes('OUTER'));
  assert.ok(r.svg.includes('INNER'));
  assert.ok(r.svg.includes('DATA_WIN'));
  assert.ok(r.svg.includes('1T'));
  // Active-low rst_n drops to 0 at 50ns and returns to 1 at 150ns
  const ins = await inspect(spec);
  assert.equal(ins.signals.find((s) => s.name === 'rst_n').segments, 3);
});
