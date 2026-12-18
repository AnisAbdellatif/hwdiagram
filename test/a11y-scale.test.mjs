import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../src/index.mjs';
import { run } from '../src/cli.mjs';
import { handleRequest } from '../src/mcp.mjs';

const DP = (title) => `${title ? `title: ${title}\n` : ''}inputs: {x: 8}\noutputs: {y: 8}\nblocks:\n  f: {type: box, label: F, ports: {W: [x], E: [y]}}\nnets:\n  - x -> f.x : 8\n  - f.y -> y : 8\n`;
const FSM = (title) => `${title ? `title: ${title}\n` : ''}states:\n  A: { initial: true }\n  B:\ntransitions:\n  - A -> B : go\n`;
const attr = (svg, n) => Number(svg.match(new RegExp(`<svg[^>]* ${n}="([\\d.]+)"`))[1]);

test('svg root has role/aria and a <title> child (datapath + fsm, with/without spec title)', async () => {
  for (const [spec, expected] of [
    [DP('My <DP> & co'), 'My &lt;DP&gt; &amp; co'], [DP(), 'hwdiagram diagram'],
    [FSM('My FSM'), 'My FSM'], [FSM(), 'hwdiagram state machine'],
  ]) {
    const { svg } = await render(spec);
    assert.match(svg, /^<svg [^>]*role="img"/);
    const titleId = svg.match(/^<svg [^>]*aria-labelledby="([^"]+)"/)?.[1];
    assert.ok(titleId && svg.includes(`<title id="${titleId}">${expected}</title>`), expected);
  }
});

test('opts.scale sets width/height; default stays 1.6; invalid scale returns a diagnostic', async () => {
  for (const spec of [DP(), FSM()]) {
    const d = await render(spec), s = await render(spec, { scale: 2 });
    const vb = (svg) => svg.match(/viewBox="\S+ \S+ (\S+) (\S+)"/).slice(1).map(Number);
    const [w, h] = vb(s.svg);
    assert.ok(Math.abs(attr(s.svg, 'width') - w * 2) < 0.2 && Math.abs(attr(s.svg, 'height') - h * 2) < 0.2);
    assert.ok(Math.abs(attr(d.svg, 'width') - vb(d.svg)[0] * 1.6) < 0.2);
    for (const bad of [0, -1, NaN, 21, '2']) assert.match((await render(spec, { scale: bad })).errors[0].message, /scale must be/);
    assert.equal((await render(spec, { scale: 0 })).errors[0].code, 'bad-option');
  }
});

function cli(args, src = DP()) {
  const o = { out: '', err: '' };
  return run(args, {
    stdin: async () => src, stdout: { write: (s) => (o.out += s) }, stderr: { write: (s) => (o.err += s) },
    readFile: (p) => { if (p === 'a.yaml') return src; throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' }); }, writeFile: () => {}, spawn: () => ({ status: 0 }),
  }).then((code) => ({ code, ...o }));
}

test('cli --scale 2 doubles width; invalid -> exit 2', async () => {
  const a = await cli(['render', '-', '-o', '-']), b = await cli(['render', '-', '-o', '-', '--scale', '2']);
  assert.equal(b.code, 0);
  assert.ok(Math.abs(attr(b.out, 'width') - (attr(a.out, 'width') / 1.6) * 2) < 0.3);
  for (const bad of ['0', '-1', 'abc', '21', '']) {
    const r = await cli(['render', '-', '-o', '-', '--scale', bad]);
    assert.equal(r.code, 2, bad);
  }
  assert.equal((await cli(['watch', 'a.yaml', '--scale', 'x'])).code, 2);
});

test('mcp hwdiagram_render scale arg', async () => {
  const call = (args) => handleRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hwdiagram_render', arguments: { spec: DP(), ...args } } });
  const a = JSON.parse((await call({})).result.content[0].text).svg;
  const b = JSON.parse((await call({ scale: 3.2 })).result.content[0].text).svg;
  assert.ok(Math.abs(attr(b, 'width') - attr(a, 'width') * 2) < 0.3);
  assert.equal((await call({ scale: 0 })).error.code, -32602);
  assert.equal((await call({ scale: '2' })).error.code, -32602);
});
