import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, TYPES } from '../src/spec.mjs';
import { layout } from '../src/layout.mjs';
import { renderSvg } from '../src/render.mjs';

const ex = readFileSync(new URL('../examples/gain_control.yaml', import.meta.url), 'utf8');
const build = async (spec) => {
  const { model, errors } = parse(spec);
  assert.deepEqual(errors, []);
  const g = await layout(model);
  return { model, g, svg: renderSvg(g, model) };
};

// strict-enough XML check without a parser dependency: every tag well-formed, balanced, entities valid
const ENT = '&(?:amp|lt|gt|quot|apos);';
const TAG = new RegExp(`^<(/?)([A-Za-z][\\w:-]*)((?:\\s+[\\w:-]+="(?:[^"<>&]|${ENT})*")*)\\s*(/?)>$`);
function wellFormed(svg) {
  assert.match(svg, /^<svg /);
  const stack = [];
  for (const [tok] of svg.matchAll(/<[^>]*>|[^<]+/g)) {
    if (tok[0] !== '<') { assert.ok(!new RegExp(`&(?!${ENT.slice(1)})|>`).test(tok), `bad text: ${tok}`); continue; }
    const m = TAG.exec(tok);
    assert.ok(m, `malformed tag: ${tok}`);
    const names = [...m[3].matchAll(/([\w:-]+)=/g)].map((a) => a[1]);
    assert.equal(new Set(names).size, names.length, `duplicate attribute: ${tok}`);
    if (m[1]) assert.equal(stack.pop(), m[2]); else if (!m[4]) stack.push(m[2]);
  }
  assert.deepEqual(stack, []);
}
const viewBox = (svg) => /viewBox="([^"]+)"/.exec(svg)[1].split(' ').map(Number);
const edgePoints = (g) => g.edges.flatMap((e) => (e.sections ?? []).flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]));

const allTypes = {
  title: 'all <types> & "quotes"',
  inputs: { i: 8 }, outputs: { o: 8 },
  blocks: Object.fromEntries(TYPES.map((t) => [`b_${t}`, t === 'box' ? { type: t, label: `a<b & "c" 'd'`, ports: { W: ['a'], E: ['y'], N: ['n0', 'n1'], S: ['s'] } } : { type: t }])),
  nets: ['i -> b_box.a : 8', `b_box.y -> o : 8 <&"'>`, 'b_reg.q -> b_add.a', 'b_mux.y -> b_xor.in0 : 4 x'],
};

test('every block type renders well-formed XML, special chars escaped', async () => {
  const { svg } = await build(allTypes);
  wellFormed(svg);
  assert.match(svg, /&lt;&amp;&quot;&apos;&gt;/);
});

test('quoted font is escaped in the attribute; bad theme values are errors', async () => {
  const { svg } = await build({ ...allTypes, theme: { font: `"Fira Sans", 'x' <y> & z`, bg: '#eee', text: '#111', bubble: '#ff0' } });
  wellFormed(svg);
  assert.match(svg, /font-family="&quot;Fira Sans&quot;, &apos;x&apos; &lt;y&gt; &amp; z"/);
  assert.match(svg, /fill="#eee"/);
  assert.ok(!/#fff/.test(svg));
  for (const theme of [{ stroke: 'red" onload="x' }, { box: '' }, { fontSize: -1 }, { bus: 'thick' }, { wire: Infinity }, { font: '' }]) {
    assert.ok(parse({ ...allTypes, theme }).errors.some((e) => e.code === 'bad-theme'), JSON.stringify(theme));
  }
});

test('coordinates finite and rounded; viewBox contains every edge point; output deterministic', async () => {
  const a = await build(ex), b = await build(ex);
  assert.equal(a.svg, b.svg);
  assert.ok(!/NaN|Infinity/.test(a.svg));
  assert.ok(!/\d\.\d{2,}/.test(a.svg.replace(/font-family="[^"]*"/, '')));
  const [x, y, w, h] = viewBox(a.svg);
  for (const p of edgePoints(a.g)) assert.ok(p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h, `${p.x},${p.y} outside viewBox`);
});

test('empty geometry throws instead of emitting Infinity', () => {
  assert.throws(() => renderSvg({ children: [], edges: [] }, { ios: {}, blocks: {}, nets: [], theme: {} }), /non-finite/);
});

test('n=5 and gate stays inside its box', async () => {
  const ins = Object.fromEntries([0, 1, 2, 3, 4].map((i) => [`x${i}`, 1]));
  const { g, svg } = await build({ inputs: ins, outputs: { y: 1 }, blocks: { g: { type: 'and', n: 5 } }, theme: { gate: '#123456' },
    nets: [...Object.keys(ins).map((k, i) => `${k} -> g.in${i}`), 'g.y -> y'] });
  const n = g.children.find((c) => c.id === 'g');
  const d = /<path d="([^"]+)" fill="#123456"/.exec(svg)[1], tok = d.match(/[A-Z]|-?[\d.]+/g);
  const inX = (v) => v >= n.x - 0.1 && v <= n.x + n.width + 0.1, inY = (v) => v >= n.y - 0.1 && v <= n.y + n.height + 0.1;
  let px, py;
  for (let i = 0; i < tok.length;) {
    const c = tok[i++], v = () => Number(tok[i++]);
    if (c === 'M') { px = v(); py = v(); } else if (c === 'H') px = v(); else if (c === 'V') py = v();
    else if (c === 'A') {
      const r = v(); v(); i += 3; const ax = v(), ay = v();
      assert.ok(Math.abs(Math.abs(ax - px) - r) < 0.2 && Math.abs(Math.abs(ay - py) - r) < 0.2, 'arc is a quarter circle (no SVG radius scale-up)');
      px = ax; py = ay;
    } else continue;
    assert.ok(inX(px) && inY(py), `${c} ${px},${py} outside box`);
  }
});

test('bus labels are never dropped, including vertical-only buses', async () => {
  const { svg } = await build({ blocks: { a: { type: 'box', ports: { S: ['o'] } }, b: { type: 'box', ports: { N: ['i'] } } }, nets: ['a.o -> b.i : 8'] });
  assert.match(svg, /paint-order="stroke">8<\/text>/);
  const { model, svg: s2 } = await build(ex);
  const keys = new Set(model.nets.filter((n) => n.width > 1 || n.label).map((n) => `${n.from}|${n.width}|${n.label ?? ''}`));
  assert.equal(s2.match(/paint-order="stroke"/g).length, keys.size);
});

test('empty or non-mapping specs error rather than render', () => {
  for (const s of ['{}', '', 'null', '[]', '42', 'title: x', 'nets: []']) {
    const r = parse(s);
    assert.ok(r.errors.length > 0, JSON.stringify(s));
  }
});
