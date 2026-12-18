import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable, Writable } from 'node:stream';
import { once } from 'node:events';
import { handleRequest, runMcp } from '../src/mcp.mjs';
import { execFile } from '../src/convert.mjs';

const spec = 'inputs: {a: 1}\noutputs: {q: 1}\nnets: ["a -> q"]\n';
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const request = (name, args, id = 1) => rpc(id, 'tools/call', { name: 'hwdiagram_' + name, arguments: args });
const call = (name, args, deps) => handleRequest(request(name, args), deps);
const data = (res) => JSON.parse(res.result.content[0].text);
const line = (msg) => JSON.stringify(msg) + '\n';

test('MCP rejects malformed optional arguments before work', async () => {
  for (const [name, arg] of [['validate', 'fix'], ['render', 'image'], ['render', 'debug'], ['render', 'svg'], ['inspect', 'metrics']]) {
    assert.equal((await call(name, { spec, [arg]: 'false' })).error.code, -32602);
  }
  for (const args of [{ theme: 42 }, { defaults: { theme: false } }, { defaults: { types: [] } }, { defaults: null }]) {
    assert.equal((await call('validate', { spec, ...args })).error.code, -32602);
  }
});

test('MCP validate fix preserves valid flow YAML verbatim', async () => {
  const r = data(await call('validate', { spec, fix: true }));
  assert.equal(r.text, spec);
  assert.equal(r.fixed, false);
  assert.deepEqual(r.fixes, []);
});

test('MCP format, Yosys import and inline defaults', async () => {
  const formatted = data(await call('format', { spec }));
  assert.ok(formatted.ok && formatted.changed);
  const netlist = { modules: { top: { ports: { a: { direction: 'input', bits: [1] }, q: { direction: 'output', bits: [1] } } } } };
  const imported = data(await call('import', { netlist, top: 'top' }));
  assert.ok(imported.ok);
  assert.deepEqual(imported.spec.nets, ['a -> q : 1']);
  assert.ok((await call('import', { netlist: '{}' })).result.isError);
  const args = { spec: 'blocks: {r: {type: mine}}', defaults: { types: { mine: { extends: 'reg' } }, theme: 'dark' } };
  for (const name of ['inspect', 'validate', 'render']) {
    assert.ok(data(await call(name, { ...args, ...(name === 'render' && { image: false }) })).ok);
  }
});

test('MCP layout errors are tool errors and inspect can skip layout', async () => {
  const args = { spec: spec + 'layout: {elk: {algorithm: nope}}' };
  for (const name of ['inspect', 'render']) {
    const res = await call(name, args);
    assert.ok(res.result.isError);
    assert.equal(data(res).errors[0].code, 'layout-failed');
  }
  assert.equal(data(await call('inspect', { ...args, metrics: false })).metrics, null);
});

test('MCP can omit SVG and falls back on converter timeout', async () => {
  const args = { spec, svg: false };
  const r = await call('render', args, { exec: async () => ({ status: 0, stdout: Buffer.from('ok') }) });
  assert.equal(r.result.content.length, 2);
  assert.ok(!('svg' in data(r)));
  const fallback = data(await call('render', args, { exec: async () => ({ error: { code: 'ETIMEDOUT' } }) }));
  assert.match(fallback.svg, /^<svg/);
  assert.match(fallback.imageError, /timed out/);
  assert.doesNotMatch(fallback.imageError, /install/);
});

test('MCP unexpected tool exception preserves id and next ping', async () => {
  const stdin = Readable.from([line(request('render', { spec }, 'bad')) + line(rpc(2, 'ping'))]);
  const replies = {};
  await runMcp({ stdin, stdout: { write(s) { const r = JSON.parse(s); replies[r.id] = r; } },
    exec: async () => { throw new Error('injected exception'); } });
  assert.equal(replies.bad.error.code, -32603);
  assert.deepEqual(replies[2].result, {});
});

test('MCP waits for drain on error and ordinary replies', async () => {
  const pending = [], writes = [];
  const stdout = new Writable({ highWaterMark: 1, write(chunk, enc, done) { pending.push(done); } });
  const write = stdout.write.bind(stdout);
  stdout.write = (s) => { writes.push(JSON.parse(s)); return write(s); };
  const done = runMcp({ stdin: Readable.from(['{\n' + line(rpc(2, 'ping')) + line(rpc(3, 'ping'))]), stdout });
  for (let i = 1; i <= 3; i++) {
    await new Promise(setImmediate);
    assert.equal(writes.length, i);
    pending.shift()();
  }
  await done;
  assert.equal(writes[0].error.code, -32700);
});

test('ping and cancellation bypass a running conversion', { timeout: 5000 }, async () => {
  const stdin = new PassThrough(), stdout = new PassThrough();
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const done = runMcp({ stdin, stdout, exec: async (_cmd, _args, { signal }) => {
    started();
    await once(signal, 'abort');
    return { status: 1 };
  } });
  stdin.write(line(request('render', { spec })));
  await ready;
  stdin.write(line(rpc(2, 'ping')));
  const [reply] = await once(stdout, 'data');
  assert.equal(JSON.parse(reply).id, 2);
  stdin.end(line(rpc(undefined, 'notifications/cancelled', { requestId: 1 })));
  await done;
  assert.equal(stdout.readableLength, 0);
});

test('async converter enforces runtime and output limits', async () => {
  const exec = (script, opts) => execFile(process.execPath, ['-e', script], opts);
  assert.equal((await exec('setTimeout(() => {}, 60000)', { timeoutMs: 30 })).error.code, 'ETIMEDOUT');
  assert.equal((await exec("console.log('hello')", { maxBytes: 2 })).error.code, 'E2BIG');
});
