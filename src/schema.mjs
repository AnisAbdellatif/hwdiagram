// JSON Schema (Draft 2020-12) for the spec, generated from the registry so it cannot drift.
import { REGISTRY, SHAPES } from './registry.mjs';
import { THEMES } from './themes.mjs';
import { DEFAULT_THEME } from './measure.mjs';
import { LAYOUT, MODES, STATE_SHAPES } from './spec.mjs';
import { MODULE_KEYS } from './modules.mjs';

const optSchema = (kind) => ({
  int: { type: 'integer', minimum: 1, maximum: 16 }, bool: { type: 'boolean' }, list: { type: 'array' },
  shape: { enum: Object.keys(SHAPES) },
  clock: { type: ['boolean', 'string'], description: 'true adds a clk port; a name also wires it from that input' },
  reset: { enum: [true, false, 'async', 'sync'] },
  value: { type: ['number', 'string'] },
  parts: { oneOf: [{ type: 'array', items: width, minItems: 1 }, { type: 'object', additionalProperties: width, minProperties: 1 }], description: 'part widths, MSB first: [8, 8] or {hi: 8, lo: 8}' },
}[kind]);
const width = { type: 'integer', minimum: 1 };
// a port is 'name', 'name:width', {name, width} or {name: width}
const portList = { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { name: { type: 'string' }, width }, required: ['name'] }, { type: 'object', minProperties: 1, maxProperties: 1, additionalProperties: width }] } };
const sides = ['W', 'E', 'N', 'S'];

export function schema() {
  const names = Object.keys(REGISTRY);
  const allOpts = {};
  for (const t of Object.values(REGISTRY)) for (const [k, v] of Object.entries(t.options)) allOpts[k] = optSchema(v);
  const common = {
    label: { type: 'string' },
    ports: { type: 'object', propertyNames: { enum: [...sides, ...sides.map((s) => s.toLowerCase()), 'west', 'east', 'north', 'south'] }, additionalProperties: portList },
    fill: { type: 'string' }, stroke: { type: 'string' },
    dash: { oneOf: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'string' }] },
    size: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 2, maxItems: 2 },
    layer: { enum: LAYOUT.layer },
  };
  const themeProps = Object.fromEntries(Object.entries(DEFAULT_THEME).map(([k, v]) => [k, typeof v === 'number' ? { type: 'number', exclusiveMinimum: 0 } : { type: 'string' }]));
  const presets = { enum: Object.keys(THEMES) };
  const s = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://rtldraw.dev/schema/rtldraw.schema.json',
    title: 'rtldraw spec',
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string' },
      mode: { enum: MODES, description: 'diagram mode (auto-detected as fsm when states/transitions are present)' },
      inputs: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 }, description: 'name: bit width' },
      outputs: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 }, description: 'name: bit width' },
      blocks: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          required: ['type'],
          properties: {
            type: { anyOf: [{ enum: names }, { type: 'string', description: 'a user type from types: or a module from modules:' }] },
            expand: { type: 'boolean', description: 'module instances only: inline the module as blocks <inst>/<blk> in group <inst>' },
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
        description: "'from -> to[, to2] [: width [label]] [{dashed, bidir, thick, color=<colour>}]'; an endpoint may carry a bit slice: a[7:0], blk.q[3]",
        items: { oneOf: [{ type: 'string' }, { type: 'object', minProperties: 1, maxProperties: 1 }] },
      },
      states: {
        type: 'object',
        description: 'FSM states: name -> null | label string | {label?, outputs?, initial?, accepting?, shape?, fill?, stroke?, dash?, layer?}',
        additionalProperties: {
          oneOf: [
            { type: 'null' },
            { type: 'string' },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                label: { type: 'string' },
                outputs: { type: 'string' },
                initial: { type: 'boolean' },
                accepting: { type: 'boolean' },
                shape: { enum: STATE_SHAPES },
                fill: { type: 'string' },
                stroke: { type: 'string' },
                dash: { oneOf: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'string' }] },
                layer: { enum: LAYOUT.layer },
              },
            },
          ],
        },
      },
      transitions: {
        type: 'array',
        description: "FSM transitions: 'from -> to [: label] [{dashed, bidir, thick, color=<colour>}]'",
        items: { oneOf: [{ type: 'string' }, { type: 'object', minProperties: 1, maxProperties: 1 }] },
      },
      layout: {
        type: 'object',
        additionalProperties: false,
        properties: {
          direction: { enum: LAYOUT.direction },
          density: { enum: LAYOUT.density },
          engine: { enum: LAYOUT.engine, description: 'fsm only: dot (Graphviz, curved, default) or elk (orthogonal)' },
          placement: { enum: LAYOUT.placement },
          spacing: { type: 'number', exclusiveMinimum: 0, maximum: 1000 },
          elk: { type: 'object', additionalProperties: { type: 'string' } },
          hops: { type: 'boolean', description: 'datapath only: draw a hop where wires of different nets cross (API option hops overrides)' },
        },
      },
      groups: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string' },
            members: { type: 'array', items: { type: 'string' } },
            groups: { type: 'array', items: { type: 'string' } },
            fill: { type: 'string' },
            stroke: { type: 'string' },
            dash: { oneOf: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'string' }] },
          },
        },
      },
      clock: { type: 'string', description: "'implicit' hides clk ports; a name declares that 1-bit input and wires it to every reg's clk" },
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
  s.properties.modules = {
    type: 'object',
    description: 'reusable sub-circuits: a block {type: <module>} draws a box (W inputs, E outputs); expand: true inlines it',
    additionalProperties: { type: 'object', additionalProperties: false, properties: Object.fromEntries(MODULE_KEYS.map((k) => [k, { $ref: `#/properties/${k}` }])) },
  };
  return s;
}
