import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as api from '../src/index.mjs';

const ROOT = new URL('..', import.meta.url);

test('every examples/*.yaml has schema header and passes strict validation', () => {
  const dir = new URL('examples/', ROOT);
  const files = readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort();
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = readFileSync(new URL(file, dir), 'utf8');
    assert.match(text, /^# yaml-language-server: \$schema=\.\.\/schema\/hwdiagram\.schema\.json\n/, `${file} missing schema header`);
    const r = api.validate(text);
    assert.equal(r.ok, true, `${file} errors: ${JSON.stringify(r.errors)}`);
    assert.deepEqual(r.warnings, [], `${file} warnings: ${JSON.stringify(r.warnings)}`);
  }
});

test('schema() covers new spec constructs, limits, mode exclusivity, and $id', () => {
  const s = api.schema();
  assert.equal(s.$id, 'urn:hwdiagram:schema:v1');
  assert.ok(s.properties.caption);
  assert.ok(s.properties.notes);
  assert.ok(Array.isArray(s.properties.inputs.additionalProperties.oneOf));
  assert.ok(s.properties.inputs.additionalProperties.oneOf[1].properties.side);
  assert.ok(s.properties.inputs.additionalProperties.oneOf[1].properties.label);
  const blk = s.properties.blocks.additionalProperties.properties;
  for (const k of ['invert', 'clocks', 'nc', 'notes', 'layer']) assert.ok(blk[k], `block.${k}`);
  assert.equal(blk.parts.oneOf[0].maxItems, 64);
  assert.equal(blk.parts.oneOf[1].maxProperties, 64);
  assert.equal(blk.size.items.maximum, 4000);
  assert.equal(blk.layer.oneOf[1].maximum, 1000);
  assert.ok(s.properties.groups.additionalProperties.properties.layer);
  assert.ok(s.properties.layout.properties.hops);
  assert.ok(s.properties.layout.properties.alignLabels);
  assert.ok(s.properties.modules.additionalProperties.properties.groups);
  assert.ok(s.properties.modules.additionalProperties.properties.types);
  assert.ok(s.properties.fields);
  assert.ok(s.properties.registers);
  assert.ok(s.properties.spans.items.properties.fill);
  assert.equal(s.allOf.length, 4);
});

test('describe() covers core datapath, FSM, layout, module, and block features', () => {
  const d = api.describe();
  for (const tok of ['caption', 'notes', 'engine', 'dot', 'elk', 'placement', 'hops', 'alignLabels', 'layer', 'invert', 'clocks', 'nc', 'modules', 'pipereg', 'dcfifo']) {
    assert.ok(d.includes(tok), `describe() missing '${tok}'`);
  }
});

test('README covers CLI audit, crop and SVG ID options', () => {
  const doc = readFileSync(new URL('README.md', ROOT), 'utf8');
  for (const option of ['hwdiagram audit', '--crop', '--stable-ids', '--id-prefix']) assert.ok(doc.includes(option), option);
});

test('types/index.d.ts declares every runtime export from src/index.mjs', () => {
  const dts = readFileSync(new URL('types/index.d.ts', ROOT), 'utf8');
  for (const name of Object.keys(api)) {
    const re = new RegExp(`export\\s+(?:declare\\s+)?(?:function|const)\\s+${name}\\b`);
    assert.match(dts, re, `types/index.d.ts missing export '${name}'`);
  }
});

test('ARCHITECTURE.md lists every src/*.mjs module and matches package.json Node version', () => {
  const arch = readFileSync(new URL('ARCHITECTURE.md', ROOT), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('package.json', ROOT), 'utf8'));
  const nodeVer = pkg.engines.node.replace(/\s+/g, '');
  assert.ok(arch.replace(/Node >=\s+/g, 'Node >=').includes(`Node ${nodeVer}`), `ARCHITECTURE.md should mention Node ${pkg.engines.node}`);
  for (const f of readdirSync(new URL('src/', ROOT)).filter((n) => n.endsWith('.mjs')).sort()) {
    assert.ok(arch.includes(`\`${f}\``), `ARCHITECTURE.md missing module '${f}'`);
  }
});
