import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from '../src/cli.mjs';

const wire = 'inputs: {a: 1}\noutputs: {q: 1}\nnets: ["a -> q"]\n';
const config = 'hwdiagram.config.yaml';
const spec = 'dir/design.yaml';
const watchArgs = ['watch', spec, '--json', '--debounce', '0'];

function harness(t, initial = wire) {
  const controller = new AbortController();
  const files = new Map([[spec, initial]]), listeners = new Map(), events = new EventEmitter();
  const stdout = new EventEmitter(), replies = [];
  stdout.write = (s) => { replies.push(JSON.parse(s)); events.emit('reply', replies.at(-1)); };
  const deps = {
    signal: controller.signal, stdout,
    readFile(p) {
      events.emit('read', p);
      if (!files.has(p)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files.get(p);
    },
    writeFile(p, data) { files.set(p, data); },
    exists: (p) => files.has(p),
    watch(dir, listener) {
      listeners.set(dir, listener);
      const watcher = new EventEmitter();
      watcher.close = () => listeners.delete(dir);
      return watcher;
    },
  };
  const touch = (file) => listeners.get(path.dirname(path.resolve(file)))('change', path.basename(file));
  const next = async () => (await once(events, 'reply'))[0];
  t.after(() => controller.abort());
  return { deps, files, listeners, events, replies, controller, touch, next };
}

test('watch rejects overflowing debounce and closes earlier watchers on setup failure', async (t) => {
  const { deps, replies, listeners } = harness(t);
  const watch = deps.watch;
  deps.watch = (...args) => {
    if (listeners.size) throw new Error('injected watch error');
    return watch(...args);
  };
  assert.equal(await run(['watch', spec, '--json', '--debounce', '2147483648'], deps), 2);
  assert.equal(replies[0].errors[0].code, 'usage');
  assert.equal(await run(watchArgs, deps), 2);
  assert.equal(listeners.size, 0);
  assert.match(replies[1].errors[0].message, /injected/);
});

test('watch sees default config creation, edits and deletion and skips touches only with outputs', { timeout: 5000 }, async (t) => {
  const { deps, files, replies, events, controller, touch, next } = harness(t);
  const done = run(watchArgs, deps);
  const first = await next();
  const svg = first.outputs.svg, plain = files.get(svg);
  files.set(config, 'theme: dark');
  touch(config);
  assert.ok((await next()).ok);
  assert.notEqual(files.get(svg), plain);
  files.set(config, 'types: false');
  touch(config);
  assert.equal((await next()).errors[0].code, 'bad-config');
  files.delete(config);
  touch(config);
  assert.ok((await next()).ok);
  assert.equal(files.get(svg), plain);
  touch(spec);
  await once(events, 'read');
  files.delete(svg);
  touch(spec);
  assert.ok((await next()).ok);
  assert.equal(files.get(svg), plain);
  assert.equal(replies.length, 5);
  controller.abort();
  assert.equal(await done, 0);
});

test('watch follows edits to a symlink referent', { timeout: 5000 }, async (t) => {
  const dir = mkdtempSync('.io-link-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'real.yaml'), alias = path.join(dir, 'alias.yaml');
  writeFileSync(target, wire);
  symlinkSync('real.yaml', alias);
  const { deps, controller, next } = harness(t);
  delete deps.readFile;
  delete deps.watch;
  const done = run(['watch', alias, '--json', '--debounce', '5'], deps);
  assert.ok((await next()).ok);
  writeFileSync(target, 'blocks: nope');
  assert.equal((await next()).ok, false);
  controller.abort();
  assert.equal(await done, 0);
});

test('watch abort during layout suppresses converter, writes and reports', async (t) => {
  const { deps, controller, events, files, replies } = harness(t);
  let conversions = 0;
  deps.exec = () => { conversions++; return { status: 0 }; };
  events.once('read', () => queueMicrotask(() => controller.abort()));
  assert.equal(await run([...watchArgs, '--png'], deps), 0);
  assert.equal(conversions, 0);
  assert.deepEqual([...files.keys()], [spec]);
  assert.deepEqual(replies, []);
});

test('watch reports strict warnings and layout-failed, then recovers', { timeout: 5000 }, async (t) => {
  const warning = wire.replace('q: 1', 'q: 1, unused: 1');
  for (const strict of [false, true]) {
    const { deps, controller, files, next, touch } = harness(t, warning);
    const done = run([...watchArgs, ...(strict ? ['--strict'] : [])], deps);
    const initial = await next();
    assert.equal(initial.ok, !strict);
    assert.ok(initial.warnings.length);
    files.set(spec, wire + 'layout: {elk: {algorithm: nope}}');
    touch(spec);
    const bad = await next();
    assert.equal(bad.event, 'error');
    assert.equal(bad.errors[0].code, 'layout-failed');
    files.set(spec, wire);
    touch(spec);
    assert.ok((await next()).ok);
    controller.abort();
    assert.equal(await done, 0);
  }
});

test('watch pauses rebuilds while JSON output waits for drain', { timeout: 5000 }, async (t) => {
  const { deps, controller, files, replies, next, touch } = harness(t);
  const write = deps.stdout.write;
  deps.stdout.write = (s) => { write(s); return false; };
  const done = run(watchArgs, deps);
  await next();
  files.set(spec, 'blocks: nope');
  touch(spec);
  await delay(20);
  assert.equal(replies.length, 1);
  deps.stdout.emit('drain');
  assert.equal((await next()).event, 'error');
  controller.abort();
  assert.equal(await done, 0);
});
