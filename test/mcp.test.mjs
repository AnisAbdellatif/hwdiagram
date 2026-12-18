import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { handleRequest, runMcp, TOOLS } from '../src/mcp.mjs';
import { run } from '../src/cli.mjs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const GOOD = [
  'inputs: {a: 8}',
  'outputs: {y: 8}',
  'blocks:',
  '  r: {type: reg, label: R}',
  'nets:',
  '  - a -> r.d : 8',
  '  - r.q -> y : 8',
  '',
].join('\n');

const FIXABLE = [
  'inputs: {a: 8}',
  'outputs: {y: 8}',
  'blocks:',
  '  b: {type: box, labl: B, ports: {west: [x], east: [y]}}',
  'nets:',
  '  - a -> b.x : 8',
  '  - b.y -> y : 8',
  '',
].join('\n');

const BAD = 'blocks: nope\n';

const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) });

test('initialize, ping, tools/list, unknown method, notification, invalid request', async () => {
  const init = await handleRequest(rpc('initialize', {}, 1));
  assert.deepEqual(init, {
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'hwdiagram', version },
    },
  });

  assert.deepEqual(await handleRequest(rpc('ping', undefined, 2)), {
    jsonrpc: '2.0',
    id: 2,
    result: {},
  });

  const list = await handleRequest(rpc('tools/list', {}, 3));
  assert.equal(list.jsonrpc, '2.0');
  assert.equal(list.id, 3);
  assert.deepEqual(list.result.tools, TOOLS);
  assert.equal(list.result.tools.length, 8);

  const unknown = await handleRequest(rpc('bogus/method', {}, 4));
  assert.equal(unknown.error.code, -32601);
  assert.match(unknown.error.message, /bogus\/method/);

  // Notification (no id) -> null
  assert.equal(await handleRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);

  // Invalid request
  const invalid = await handleRequest({ jsonrpc: '1.0', id: 5, method: 'ping' });
  assert.equal(invalid.error.code, -32600);
});

test('tools/call: hwdiagram_describe, hwdiagram_types, hwdiagram_schema', async () => {
  const desc = await handleRequest(rpc('tools/call', { name: 'hwdiagram_describe', arguments: {} }, 1));
  assert.equal(desc.result.isError, undefined);
  assert.equal(desc.result.content[0].type, 'text');
  assert.match(desc.result.content[0].text, /hwdiagram/i);

  const t = await handleRequest(rpc('tools/call', { name: 'hwdiagram_types', arguments: {} }, 2));
  const tData = JSON.parse(t.result.content[0].text);
  assert.ok(tData.types || Array.isArray(tData) || typeof tData === 'object');

  const s = await handleRequest(rpc('tools/call', { name: 'hwdiagram_schema', arguments: {} }, 3));
  const sData = JSON.parse(s.result.content[0].text);
  assert.equal(sData.type, 'object');
  assert.ok(sData.properties);
});

test('tools/call: hwdiagram_validate (valid, invalid, fix: true)', async () => {
  const okRes = await handleRequest(rpc('tools/call', { name: 'hwdiagram_validate', arguments: { spec: GOOD } }, 1));
  const okData = JSON.parse(okRes.result.content[0].text);
  assert.equal(okData.ok, true);
  assert.deepEqual(okData.errors, []);
  assert.equal('fixed' in okData, false);

  const badRes = await handleRequest(rpc('tools/call', { name: 'hwdiagram_validate', arguments: { spec: BAD } }, 2));
  const badData = JSON.parse(badRes.result.content[0].text);
  assert.equal(badData.ok, false);
  assert.ok(badData.errors.length > 0);

  const fixRes = await handleRequest(rpc('tools/call', { name: 'hwdiagram_validate', arguments: { spec: FIXABLE, fix: true } }, 3));
  const fixData = JSON.parse(fixRes.result.content[0].text);
  assert.equal(fixData.ok, true);
  assert.equal(fixData.fixed, true);
  assert.ok(fixData.fixes.length > 0);
  assert.match(fixData.text, /label: B/);
  assert.match(fixData.text, /\bW:/);
});

test('tools/call: hwdiagram_inspect', async () => {
  const res = await handleRequest(rpc('tools/call', { name: 'hwdiagram_inspect', arguments: { spec: GOOD, theme: 'dark' } }, 1));
  const data = JSON.parse(res.result.content[0].text);
  assert.equal(data.ok, true);
  assert.equal(data.blocks.length, 1);
  assert.ok(data.metrics);
});

test('tools/call: hwdiagram_render (valid, debug: true, invalid -> isError: true)', async () => {
  const okRes = await handleRequest(rpc('tools/call', { name: 'hwdiagram_render', arguments: { spec: GOOD } }, 1));
  assert.equal(okRes.result.isError, undefined);
  const okData = JSON.parse(okRes.result.content[0].text);
  assert.equal(okData.ok, true);
  assert.match(okData.svg, /<svg/);
  assert.ok(okData.metrics);
  assert.deepEqual(okData.errors, []);

  const dbgRes = await handleRequest(rpc('tools/call', { name: 'hwdiagram_render', arguments: { spec: GOOD, debug: true, theme: 'light' } }, 2));
  const dbgData = JSON.parse(dbgRes.result.content[0].text);
  assert.equal(dbgData.ok, true);
  assert.match(dbgData.svg, /debug/i);

  const badRes = await handleRequest(rpc('tools/call', { name: 'hwdiagram_render', arguments: { spec: BAD } }, 3));
  assert.equal(badRes.result.isError, true);
  const badData = JSON.parse(badRes.result.content[0].text);
  assert.equal(badData.ok, false);
  assert.equal(badData.svg, null);
  assert.ok(badData.errors.length > 0);
});

test('tools/call: unknown tool and invalid arguments -> -32602', async () => {
  const unk = await handleRequest(rpc('tools/call', { name: 'hwdiagram_nope', arguments: {} }, 1));
  assert.equal(unk.error.code, -32602);
  assert.match(unk.error.message, /hwdiagram_nope/);

  const missingSpec = await handleRequest(rpc('tools/call', { name: 'hwdiagram_validate', arguments: {} }, 2));
  assert.equal(missingSpec.error.code, -32602);

  const nonStringSpec = await handleRequest(rpc('tools/call', { name: 'hwdiagram_render', arguments: { spec: 123 } }, 3));
  assert.equal(nonStringSpec.error.code, -32602);
});

test('runMcp over PassThrough streams: requests, notification, invalid JSON', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let out = '';
  stdout.on('data', (chunk) => { out += chunk.toString('utf8'); });

  const done = runMcp({ stdin, stdout });
  stdin.write(JSON.stringify(rpc('initialize', {}, 1)) + '\n');
  stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  stdin.write('{not valid json\n');
  stdin.write('\n');
  stdin.write(JSON.stringify(rpc('ping', undefined, 2)) + '\n');
  stdin.write(JSON.stringify(rpc('tools/call', { name: 'hwdiagram_validate', arguments: { spec: GOOD } }, 3)) + '\n');
  stdin.end();

  await done;

  const lines = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  assert.equal(lines[0].id, 1);
  assert.equal(lines[0].result.serverInfo.name, 'hwdiagram');
  assert.equal(lines[1].id, null);
  assert.equal(lines[1].error.code, -32700);
  assert.equal(lines[2].id, 2);
  assert.deepEqual(lines[2].result, {});
  assert.equal(lines[3].id, 3);
  assert.equal(JSON.parse(lines[3].result.content[0].text).ok, true);
});

test('cli mcp rejects extra positional args', async () => {
  let err = '';
  const code = await run(['mcp', 'extra.yaml'], {
    stdout: { write: () => {} },
    stderr: { write: (s) => { err += s; } },
  });
  assert.equal(code, 2);
  assert.match(err, /takes no arguments/);
});

const call = (args, deps) => handleRequest(rpc('tools/call', { name: 'hwdiagram_render', arguments: { spec: GOOD, ...args } }), deps);
const hasRsvg = spawnSync('rsvg-convert', ['--version']).status === 0;

test('hwdiagram_render: image content block (PNG), image: false, converter failure', { skip: !hasRsvg && 'rsvg-convert missing' }, async () => {
  const res = await call({});
  assert.equal(res.result.content.length, 2);
  assert.equal(res.result.content[1].mimeType, 'image/png');
  assert.deepEqual([...Buffer.from(res.result.content[1].data, 'base64').subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('hwdiagram_render: image: false returns text only', async () => {
  assert.equal((await call({ image: false })).result.content.length, 1);
});

test('hwdiagram_render: failing converter -> imageError, no image, not isError', async () => {
  const res = await call({}, { exec: async () => ({ error: { code: 'ENOENT' } }) });
  assert.equal(res.result.content.length, 1);
  assert.equal(res.result.isError, undefined);
  assert.match(JSON.parse(res.result.content[0].text).imageError, /not found.*install librsvg/);
});
