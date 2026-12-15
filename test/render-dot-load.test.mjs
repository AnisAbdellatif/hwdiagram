import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Graphviz } from '@hpcc-js/wasm-graphviz';
import { render } from '../src/index.mjs';

// own file: the Graphviz instance is cached per process, so this must run before any successful dot render
test('a failed Graphviz load is retried on the next render, not cached forever', async () => {
  const real = Graphviz.load;
  Graphviz.load = () => Promise.reject(new Error('wasm fetch failed'));
  try {
    await assert.rejects(render('states: {A: {initial: true}, B: {}}\ntransitions: [A -> B]\n'), /wasm fetch failed/);
  } finally { Graphviz.load = real; }
  const { svg, errors } = await render('states: {A: {initial: true}, B: {}}\ntransitions: [A -> B]\n');
  assert.deepEqual(errors, []);
  assert.match(svg, /<svg /);
});
