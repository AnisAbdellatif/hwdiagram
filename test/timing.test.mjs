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
  assert.ok(r.svg.includes('rtldraw-timing-bands'));
  assert.ok(r.svg.includes('rtldraw-signal'));
  assert.ok(r.svg.includes('rtldraw-marker'));
  assert.ok(r.svg.includes('i2s_sclk'));
  assert.ok(r.svg.includes('(12 MHz)'));
  assert.ok(r.svg.includes('(50 MHz)'));
  assert.ok(r.svg.includes('>MSB<'));
  assert.ok(r.svg.includes('>LSB<'));
  assert.equal(r.metrics.labelCollisions, 0);
  assert.equal(r.metrics.droppedLabels, 0);
});

test('timing: supports bus segments, tri-state z, time ticks, and dark theme', async () => {
  const spec = {
    title: 'SPI Transaction',
    theme: 'dark',
    time: { unit: 'ns', duration: 500, grid: 'sclk', ticks: true },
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
    },
    markers: [{ at: 'sclk.rise[1]', label: 'SAMPLE', pos: 'top' }],
  };
  const r = await render(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.ok(r.svg.includes('rtldraw-timing-ticks'));
  assert.ok(r.svg.includes('0xA5'));
  assert.ok(r.svg.includes('0x3C'));
  assert.ok(r.svg.includes('SAMPLE'));
  assert.ok(r.svg.includes('<polygon'));
});

test('timing: inspect() reports mode, time window, signals, and markers', async () => {
  const yaml = readFileSync(new URL('../examples/i2s_ain_timing.yaml', import.meta.url), 'utf8');
  const res = await inspect(yaml);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'timing');
  assert.equal(res.signals.length, 8);
  assert.equal(res.markers.length, 4);
  assert.equal(res.time.durationNs, 2200);
});

test('timing: diagnostics catch unknown signals, cycles, mixed-mode keys, and bad expressions', () => {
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

  const fmtRes = format('signals:\n  clk: {freq: 10MHz}\ntime:\n  unit: ns\n');
  assert.equal(fmtRes.ok, true);
  assert.ok(fmtRes.text.indexOf('time:') < fmtRes.text.indexOf('signals:'));
});
