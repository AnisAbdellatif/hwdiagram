// JSON Schema (Draft 2020-12) for the spec, generated from the registry so it cannot drift.
import { REGISTRY, SHAPES } from './registry.mjs';
import { THEMES } from './themes.mjs';
import { DEFAULT_THEME } from './measure.mjs';

const optSchema = (kind) => ({
  int: { type: 'integer', minimum: 1, maximum: 16 }, bool: { type: 'boolean' }, list: { type: 'array' },
  shape: { enum: Object.keys(SHAPES) },
}[kind]);
const strList = { type: 'array', items: { type: 'string' } };
const sides = ['W', 'E', 'N', 'S'];

export function schema() {
  const names = Object.keys(REGISTRY);
  const allOpts = {};
  for (const t of Object.values(REGISTRY)) for (const [k, v] of Object.entries(t.options)) allOpts[k] = optSchema(v);
  const common = {
    label: { type: 'string' },
    ports: { type: 'object', propertyNames: { enum: [...sides, ...sides.map((s) => s.toLowerCase()), 'west', 'east', 'north', 'south'] }, additionalProperties: strList },
    fill: { type: 'string' }, stroke: { type: 'string' },
    dash: { oneOf: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'string' }] },
    size: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 2, maxItems: 2 },
  };
  const themeProps = Object.fromEntries(Object.entries(DEFAULT_THEME).map(([k, v]) => [k, typeof v === 'number' ? { type: 'number', exclusiveMinimum: 0 } : { type: 'string' }]));
  const presets = { enum: Object.keys(THEMES) };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://hwdraw.dev/schema/hwdraw.schema.json',
    title: 'hwdraw spec',
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string' },
      inputs: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 }, description: 'name: bit width' },
      outputs: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 }, description: 'name: bit width' },
      blocks: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          required: ['type'],
          properties: {
            type: { anyOf: [{ enum: names }, { type: 'string', description: 'a user type from types:' }] },
            ...common, ...allOpts,
          },
          allOf: names.map((n) => ({
            if: { properties: { type: { const: n } }, required: ['type'] },
            then: { properties: Object.fromEntries(Object.entries(REGISTRY[n].options).map(([k, v]) => [k, optSchema(v)])), description: REGISTRY[n].doc },
          })),
        },
      },
      nets: {
        type: 'array',
        description: "'from -> to[, to2] [: width [label]]'",
        items: { oneOf: [{ type: 'string' }, { type: 'object', minProperties: 1, maxProperties: 1 }] },
      },
      theme: { oneOf: [presets, { type: 'object', properties: { preset: presets, ...themeProps }, additionalProperties: false }] },
      types: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          properties: { extends: { type: 'string', description: 'a built-in or user type (default box)' }, ...common, ...allOpts },
        },
      },
    },
  };
}
