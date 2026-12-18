import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { render } from '../src/api.mjs';
import { run } from '../src/cli.mjs';

const DATAPATH = `
inputs: {a: 8, b: 8, sel: 1}
outputs: {y: 8}
blocks:
  m: {type: mux, n: 2}
  r: {type: reg}
groups:
  core: {label: Core, members: [m, r]}
nets:
  - a -> m.in0 : 8
  - b -> m.in1 : 8
  - sel -> m.sel : 1
  - "m.y -> r.d : 8 pipe"
  - r.q -> y : 8
`;

const FSM = `
states:
  idle: {initial: true, label: IDLE}
  run: {label: RUN, outputs: "en=1"}
  done: {accepting: true, label: DONE}
transitions:
  - idle -> run : start
  - run -> done : ok
  - done -> idle : reset
`;

const SIMPLE_V1 = `inputs: {x: 8}\noutputs: {y: 8}\nblocks:\n  f: {type: box, label: ALPHA, ports: {W: [x], E: [y]}}\nnets:\n  - x -> f.x : 8\n  - f.y -> y : 8\n`;
const SIMPLE_V2 = `inputs: {x: 8}\noutputs: {y: 8}\nblocks:\n  f: {type: box, label: BETA, ports: {W: [x], E: [y]}}\nnets:\n  - x -> f.x : 8\n  - f.y -> y : 8\n`;
const SIMPLE_V3 = `inputs: {x: 8}\noutputs: {y: 8}\nblocks:\n  f: {type: box, label: GAMMA, ports: {W: [x], E: [y]}}\nnets:\n  - x -> f.x : 8\n  - f.y -> y : 8\n`;

async function waitFor(fn, timeoutMs = 4000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('Timed out waiting for condition');
}

test('--debug overlay in datapath mode', async () => {
  const plain = await render(DATAPATH);
  const off = await render(DATAPATH, { debug: false });
  const dbg = await render(DATAPATH, { debug: true });

  assert.equal(plain.errors.length, 0);
  assert.equal(plain.svg, off.svg);
  assert.doesNotMatch(plain.svg, /class="hwdiagram-debug"/);

  assert.match(dbg.svg, /<g class="hwdiagram-debug"[^>]*>/);
  assert.match(dbg.svg, /stroke="#d946ef"/);   // node bounding boxes
  assert.match(dbg.svg, /stroke="#6366f1"/);   // group bounding boxes
  assert.match(dbg.svg, /fill="#0284c7"/);     // port anchor dots
  assert.match(dbg.svg, /fill="#16a34a"/);     // edge bend points
  assert.match(dbg.svg, /stroke="#(?:f59e0b|ef4444)"/); // label bounding boxes
  assert.match(dbg.svg, /<text[^>]*fill="#d946ef">m \(\d/);
});

test('--debug overlay in FSM mode', async () => {
  const plain = await render(FSM);
  const dbg = await render(FSM, { debug: true });

  assert.equal(plain.errors.length, 0);
  assert.doesNotMatch(plain.svg, /class="hwdiagram-debug"/);

  assert.match(dbg.svg, /<g class="hwdiagram-debug"[^>]*>/);
  assert.match(dbg.svg, /stroke="#d946ef"/);   // state bounding boxes
  assert.match(dbg.svg, /<text[^>]*fill="#d946ef">idle \(\d/);
  assert.match(dbg.svg, /stroke="#(?:f59e0b|ef4444)"/); // transition label boxes
});

test('CLI render --debug writes debug overlay to SVG', async () => {
  const o = { out: '', err: '' };
  const w = {};
  const deps = {
    stdout: { write: (s) => (o.out += s) },
    stderr: { write: (s) => (o.err += s) },
    readFile: (p) => { if (p === 'a.yaml') return SIMPLE_V1; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    writeFile: (p, d) => { w[p] = d; },
  };
  assert.equal(await run(['render', 'a.yaml', '--debug'], deps), 0);
  assert.match(w['a.svg'], /class="hwdiagram-debug"/);
  assert.match(w['a.svg'], /stroke="#d946ef"/);
});

test('CLI watch validation errors', async () => {
  const makeDeps = () => {
    const o = { out: '', err: '' };
    return {
      o,
      deps: {
        stdout: { write: (s) => (o.out += s) },
        stderr: { write: (s) => (o.err += s) },
      },
    };
  };

  {
    const { deps, o } = makeDeps();
    assert.equal(await run(['watch', '-'], deps), 2);
    assert.match(o.err, /watch requires file paths/);
  }
  {
    const { deps, o } = makeDeps();
    assert.equal(await run(['watch', 'spec.yaml', '-o', '-'], deps), 2);
    assert.match(o.err, /watch requires file paths/);
  }
  {
    const { deps, o } = makeDeps();
    assert.equal(await run(['watch', 'spec.yaml', '--debounce', '-5'], deps), 2);
    assert.match(o.err, /--debounce/);
  }
  {
    const { deps, o } = makeDeps();
    assert.equal(await run(['watch', 'spec.yaml', '--debounce', 'abc'], deps), 2);
    assert.match(o.err, /--debounce/);
  }
  {
    const { deps, o } = makeDeps();
    assert.equal(await run(['watch', 'spec.svg', '-o', 'spec.svg'], deps), 2);
    assert.match(o.err, /collides/);
  }
});

test('CLI watch live loop: initial render, edit, error recovery, clean abort', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hwdiagram-watch-'));
  const specFile = path.join(dir, 'design.yaml');
  const svgFile = path.join(dir, 'design.svg');
  writeFileSync(specFile, SIMPLE_V1, 'utf8');

  const ac = new AbortController();
  const events = [];
  let outBuf = '';
  const deps = {
    signal: ac.signal,
    stdout: {
      write: (s) => {
        outBuf += s;
        for (const line of outBuf.split('\n')) {
          if (!line.trim()) continue;
          try { events.push(JSON.parse(line)); } catch {}
        }
        outBuf = outBuf.endsWith('\n') ? '' : outBuf.slice(outBuf.lastIndexOf('\n') + 1);
      },
    },
    stderr: { write: () => {} },
  };

  const watchPromise = run(['watch', specFile, '--json', '--debug', '--debounce', '20'], deps);
  try {
    // 1. Initial render creates the .svg file
    await waitFor(() => events.length >= 1);
    assert.equal(events[0].ok, true);
    assert.equal(events[0].event, 'render');
    assert.equal(events[0].outputs.svg, svgFile);
    const svg1 = readFileSync(svgFile, 'utf8');
    assert.match(svg1, /ALPHA/);
    assert.match(svg1, /class="hwdiagram-debug"/);

    // 2. Editing the .yaml triggers automatic re-render with updated content
    const n1 = events.length;
    writeFileSync(specFile, SIMPLE_V2, 'utf8');
    await waitFor(() => events.length > n1 && events.at(-1).event === 'render' && readFileSync(svgFile, 'utf8').includes('BETA'));
    assert.equal(events.at(-1).ok, true);
    assert.match(readFileSync(svgFile, 'utf8'), /BETA/);

    // 3. Writing invalid YAML logs an error without crashing watch
    const n2 = events.length;
    writeFileSync(specFile, 'blocks: nope\n', 'utf8');
    await waitFor(() => events.length > n2 && events.at(-1).event === 'error');
    assert.equal(events.at(-1).ok, false);
    assert.ok(events.at(-1).errors.length > 0);

    // 4. Writing valid YAML again recovers and re-renders cleanly
    const n3 = events.length;
    writeFileSync(specFile, SIMPLE_V3, 'utf8');
    await waitFor(() => events.length > n3 && events.at(-1).event === 'render' && readFileSync(svgFile, 'utf8').includes('GAMMA'));
    assert.equal(events.at(-1).ok, true);
    assert.match(readFileSync(svgFile, 'utf8'), /GAMMA/);

    // 5. Aborting signal stops watch cleanly with exit code 0
    ac.abort();
    const code = await watchPromise;
    assert.equal(code, 0);
  } finally {
    ac.abort();
    await watchPromise;
    rmSync(dir, { recursive: true, force: true });
  }
});
