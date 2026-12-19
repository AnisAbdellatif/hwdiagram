// JSON Schema (Draft 2020-12) for the spec, generated from the registry so it cannot drift.
import { REGISTRY, SHAPES } from './registry.mjs';
import { THEMES } from './themes.mjs';
import { DEFAULT_THEME } from './measure.mjs';
import { DATAPATH_KEYS, FSM_KEYS, TIMING_KEYS, BITFIELD_KEYS, TIME_UNITS, GROUP_SHAPES, LAYOUT, MAX_LAYER, MODES, MODULE_KEYS, SIDES, STATE_SHAPES } from './grammar.mjs';

const width = { type: 'integer', minimum: 1 };
const optSchema = (kind) => ({
  int: { type: 'integer', minimum: 1, maximum: 16 },
  bool: { type: 'boolean' },
  list: { type: 'array' },
  shape: { enum: Object.keys(SHAPES) },
  clock: { type: ['boolean', 'string'], description: 'true adds a clk port; a name also wires it from that input' },
  reset: { enum: [true, false, 'async', 'sync'] },
  value: { type: ['number', 'string'] },
  parts: {
    oneOf: [
      { type: 'array', items: width, minItems: 1, maxItems: 64 },
      { type: 'object', additionalProperties: width, minProperties: 1, maxProperties: 64 },
    ],
    description: 'part widths (1..64), MSB first: [8, 8] or {hi: 8, lo: 8}',
  },
}[kind]);

// a port is 'name', 'name:width', {name, width} or {name: width}
const portList = {
  type: 'array',
  items: {
    anyOf: [
      { type: 'string' },
      { type: 'object', properties: { name: { type: 'string' }, width }, required: ['name'] },
      { type: 'object', minProperties: 1, maxProperties: 1, additionalProperties: width },
    ],
  },
};
const portNameList = { type: 'array', items: { type: 'string' } };
// matches grammar.mjs SIDE_ALIAS in any case: W/E/N/S, west/east/north/south, left/right/top/bottom, in/out
const sidePattern = '^(?:[WwEeNnSs]|[Ww][Ee][Ss][Tt]|[Ee][Aa][Ss][Tt]|[Nn][Oo][Rr][Tt][Hh]|[Ss][Oo][Uu][Tt][Hh]|[Ll][Ee][Ff][Tt]|[Rr][Ii][Gg][Hh][Tt]|[Tt][Oo][Pp]|[Bb][Oo][Tt][Tt][Oo][Mm]|[Ii][Nn]|[Oo][Uu][Tt])$';
const sideSchema = { anyOf: [{ enum: SIDES }, { type: 'string', pattern: sidePattern }] };
const layerSchema = {
  oneOf: [
    { enum: LAYOUT.layer },
    { type: 'integer', minimum: 0, maximum: MAX_LAYER },
  ],
  description: `first, last, or a stage index 0..${MAX_LAYER}`,
};
const colourSchema = { type: 'string', maxLength: 128 };
const dashSchema = { oneOf: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'string', maxLength: 128 }] };
const busValObjSchema = {
  type: 'object',
  properties: {
    bus: { type: ['string', 'number'] },
    val: { type: ['string', 'number'] },
    label: { type: ['string', 'number'] },
    fill: colourSchema,
  },
};
const stateValSchema = {
  anyOf: [
    { type: ['string', 'number', 'boolean'] },
    busValObjSchema,
  ],
};
const ioEntry = {
  oneOf: [
    width,
    {
      type: 'object',
      additionalProperties: false,
      required: ['width'],
      properties: {
        width,
        label: { type: 'string' },
        side: { ...sideSchema, description: 'diagram face (W/E/N/S or alias); N/S turns the port face without moving the node above/below' },
      },
    },
  ],
};
const THEME_LIMITS = {
  fontSize: { type: 'number', minimum: 6, maximum: 72 },
  wire: { type: 'number', exclusiveMinimum: 0, maximum: 20 },
  bus: { type: 'number', exclusiveMinimum: 0, maximum: 20 },
};

export function schema() {
  const names = Object.keys(REGISTRY);
  const allOpts = {};
  for (const t of Object.values(REGISTRY)) for (const [k, v] of Object.entries(t.options)) allOpts[k] = optSchema(v);
  const common = {
    label: { type: 'string' },
    ports: { type: 'object', propertyNames: sideSchema, additionalProperties: portList },
    fill: colourSchema,
    stroke: colourSchema,
    dash: dashSchema,
    size: { type: 'array', items: { type: 'number', exclusiveMinimum: 0, maximum: 4000 }, minItems: 2, maxItems: 2 },
    layer: layerSchema,
    invert: { ...portNameList, description: 'active-low port names drawn with an inversion bubble' },
    clocks: { ...portNameList, description: 'port names drawn with a clock triangle and routed as clocks' },
    nc: { ...portNameList, description: 'port names intentionally left unconnected (suppresses unconnected-port warning)' },
    notes: { type: 'string', description: 'free text kept in the model (not drawn)' },
  };
  const themeProps = Object.fromEntries(Object.entries(DEFAULT_THEME).map(([k, v]) => [k, typeof v === 'number' ? THEME_LIMITS[k] ?? { type: 'number', exclusiveMinimum: 0 } : k === 'font' ? { type: 'string' } : colourSchema]));
  const presets = { enum: Object.keys(THEMES) };
  const s = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'urn:hwdiagram:schema:v1',
    title: 'hwdiagram spec',
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: ['string', 'number'] },
      caption: { type: ['string', 'number'], description: 'label or text rendered underneath the diagram' },
      notes: { type: 'string', description: 'free text kept in the model (not drawn)' },
      mode: { enum: MODES, description: 'diagram mode (auto-detected as fsm when states/transitions are present, timing when time/signals/markers are present, or bitfield when fields/registers are present)' },
      inputs: { type: 'object', additionalProperties: ioEntry, description: 'name: bit width or {width, label?, side?}' },
      outputs: { type: 'object', additionalProperties: ioEntry, description: 'name: bit width or {width, label?, side?}' },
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
                fill: colourSchema,
                stroke: colourSchema,
                dash: dashSchema,
                layer: layerSchema,
              },
            },
          ],
        },
      },
      transitions: {
        type: 'array',
        description: "FSM transitions: 'from -> to [: label] [{style}]'. style: dashed, bidir, thick, color=<colour>; label overrides pos=<0..1> (along the arrow), side=left|right|on (seen along the arrow), rotate=auto|<deg>, dx=<px>, dy=<px>; circular/grid only: bend=<deg> (positive bends left, 0 = straight) and, on self-loops, loop=top|right|bottom|left|top-right|bottom-right|bottom-left|top-left. metrics.transitionLabels reports each label's position, angle and overlaps",
        items: { oneOf: [{ type: 'string' }, { type: 'object', minProperties: 1, maxProperties: 1 }] },
      },
      layout: {
        type: 'object',
        additionalProperties: false,
        properties: {
          direction: { enum: LAYOUT.direction },
          density: { enum: LAYOUT.density },
          engine: { enum: LAYOUT.engine, description: 'fsm only: auto (default; circular for cyclic FSMs, dot otherwise), grid (curved, grid placement), dot (layered), circular (ring/radial), or elk (orthogonal)' },
          placement: { enum: LAYOUT.placement },
          spacing: { type: 'number', exclusiveMinimum: 0, maximum: 1000 },
          elk: { type: 'object', additionalProperties: { type: 'string' } },
          hops: { type: 'boolean', description: 'datapath only: draw a hop where wires of different nets cross (API option hops overrides)' },
          alignLabels: { type: 'boolean', description: 'fsm only: rotate transition labels to align with their arrows (default false)' },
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
            shape: { enum: GROUP_SHAPES, description: 'group outline shape: rect (default rounded rectangle), ellipse, or circle' },
            fill: colourSchema,
            stroke: colourSchema,
            dash: dashSchema,
            layer: layerSchema,
          },
        },
      },
      clock: { type: 'string', description: "'implicit' hides clk ports; a name declares that 1-bit input and wires it to every clocked block's clk port" },
      theme: { oneOf: [presets, { type: 'object', properties: { preset: presets, ...themeProps }, additionalProperties: false }] },
      types: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          properties: { extends: { type: 'string', description: 'a built-in or user type (default box)' }, ...common, ...allOpts },
        },
      },
      time: {
        type: 'object',
        additionalProperties: false,
        properties: {
          unit: { enum: TIME_UNITS },
          start: { type: ['number', 'string'] },
          duration: { type: ['number', 'string'] },
          grid: { type: ['string', 'number', 'boolean'] },
          bands: { type: 'boolean' },
          lines: { type: 'boolean' },
          ticks: { oneOf: [{ type: 'boolean' }, { const: 'cycles' }] },
          width: { type: 'number', minimum: 100, maximum: 4000 },
        },
      },
      signals: {
        type: 'object',
        additionalProperties: {
          anyOf: [
            { type: 'null' },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                label: { type: 'string' },
                sub: { type: ['string', 'number', 'boolean'] },
                freq: { type: 'string' },
                period: { type: ['number', 'string'] },
                phase: { type: ['number', 'string'] },
                duty: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
                invert: { type: 'boolean' },
                init: stateValSchema,
                clock: { type: 'string' },
                edge: { enum: ['rise', 'fall'] },
                start: { type: ['number', 'string'] },
                bits: { type: 'string' },
                seq: { type: 'array', items: stateValSchema },
                end: stateValSchema,
                at: {
                  oneOf: [
                    {
                      type: 'array',
                      items: {
                        anyOf: [
                          { type: 'string' },
                          {
                            type: 'object',
                            properties: {
                              at: { type: ['number', 'string'] },
                              fill: colourSchema,
                            },
                            additionalProperties: stateValSchema,
                          },
                        ],
                      },
                    },
                    {
                      type: 'object',
                      additionalProperties: stateValSchema,
                    },
                  ],
                },
                fill: colourSchema,
                stroke: colourSchema,
              },
            },
          ],
        },
      },
      markers: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['at'],
          properties: {
            at: { type: ['number', 'string'] },
            label: { type: ['string', 'number'] },
            pos: { enum: ['top', 'bottom'] },
            from: { type: 'string' },
            to: { type: 'string' },
            color: colourSchema,
            dash: dashSchema,
          },
        },
      },
      spans: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['from', 'to'],
          properties: {
            from: { type: ['number', 'string'] },
            to: { type: ['number', 'string'] },
            label: { type: ['string', 'number'] },
            pos: { type: 'string' },
            color: colourSchema,
            fill: { ...colourSchema, description: 'optional translucent vertical highlight fill across the span window' },
          },
        },
      },
      arrows: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['from', 'to'],
          properties: {
            from: { type: 'string' },
            to: { type: 'string' },
            label: { type: ['string', 'number'] },
            color: colourSchema,
            dash: dashSchema,
          },
        },
      },
      bits: { type: 'integer', minimum: 1, maximum: 256, description: 'bitfield mode: register width in bits (1..256)' },
      lanes: { type: 'integer', minimum: 1, maximum: 16, description: 'bitfield mode: number of stacked rows per register (1..16)' },
      msbFirst: { type: 'boolean', description: 'bitfield mode: MSB on the left (default true) or LSB on the left (false)' },
      order: { enum: ['msb', 'lsb'], description: 'bitfield mode: packing order for sequential width fields (default msb)' },
      bitWidth: { type: 'number', minimum: 10, maximum: 80, description: 'bitfield mode: column width per bit in px (10..80)' },
      legend: { type: 'boolean', description: 'bitfield mode: render a field description table below the diagram' },
      fields: (() => {
        const rangeStr = {
          type: 'string',
          pattern: '^\\s*(?:\\[\\s*\\d+(?:\\s*:\\s*\\d+)?\\s*\\]|\\d+(?:\\s*:\\s*\\d+)?)\\s*$',
        };
        const common = {
          name: { type: ['string', 'number', 'null'] },
          label: { type: ['string', 'number', 'null'] },
          access: { type: 'string', description: 'access mode badge (e.g. RW, RO, WO, W1C)' },
          reset: { type: ['string', 'number'], description: 'reset value annotation' },
          attr: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'array', items: { type: ['string', 'number'] } }] },
          desc: { type: 'string', description: 'field description (shown in hover tooltip and optional legend)' },
          reserved: { type: 'boolean' },
          type: { enum: ['box', 'reg', 'op', 'gate', 'muted'] },
          fill: colourSchema,
          stroke: colourSchema,
          dash: dashSchema,
          rotate: { type: 'boolean', description: 'rotate narrow field label vertically by -90 deg' },
        };
        const rangeItem = {
          type: 'object',
          additionalProperties: false,
          oneOf: [{ required: ['range'] }, { required: ['bits'] }],
          properties: {
            ...common,
            bits: { ...rangeStr, description: "explicit bit range like '31:24' or '0'" },
            range: { oneOf: [{ type: 'integer', minimum: 0, maximum: 255 }, rangeStr], description: "explicit bit range like '31:24' or bit index 0..255" },
          },
        };
        const widthItem = {
          type: 'object',
          additionalProperties: false,
          oneOf: [{ required: ['width'] }, { required: ['bits'] }],
          properties: {
            ...common,
            bits: { type: 'integer', minimum: 1, maximum: 256, description: 'sequential field width in bits (1..256)' },
            width: { type: 'integer', minimum: 1, maximum: 256, description: 'sequential field width in bits (1..256)' },
          },
        };
        return {
          type: 'array',
          minItems: 1,
          description: 'bitfield mode: field list for a single register (all explicit range or all sequential width)',
          oneOf: [
            { items: rangeItem },
            { items: widthItem },
          ],
        };
      })(),
      registers: {
        description: 'bitfield mode: list or mapping of stacked registers',
        oneOf: [
          {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['fields'],
              properties: {
                name: { type: 'string' },
                label: { type: ['string', 'number'] },
                offset: { type: ['string', 'number'] },
                bits: { type: 'integer', minimum: 1, maximum: 256 },
                lanes: { type: 'integer', minimum: 1, maximum: 16 },
                msbFirst: { type: 'boolean' },
                order: { enum: ['msb', 'lsb'] },
                fields: { $ref: '#/properties/fields' },
              },
            },
          },
          {
            type: 'object',
            minProperties: 1,
            additionalProperties: {
              type: 'object',
              additionalProperties: false,
              required: ['fields'],
              properties: {
                name: { type: 'string' },
                label: { type: ['string', 'number'] },
                offset: { type: ['string', 'number'] },
                bits: { type: 'integer', minimum: 1, maximum: 256 },
                lanes: { type: 'integer', minimum: 1, maximum: 16 },
                msbFirst: { type: 'boolean' },
                order: { enum: ['msb', 'lsb'] },
                fields: { $ref: '#/properties/fields' },
              },
            },
          },
        ],
      },
    },
    allOf: [
      {
        if: { anyOf: [{ properties: { mode: { const: 'fsm' } }, required: ['mode'] }, { required: ['states'] }, { required: ['transitions'] }] },
        then: { not: { anyOf: [...DATAPATH_KEYS, ...TIMING_KEYS, ...BITFIELD_KEYS].map((k) => ({ required: [k] })) } },
      },
      {
        if: { anyOf: [{ properties: { mode: { const: 'datapath' } }, required: ['mode'] }, ...DATAPATH_KEYS.map((k) => ({ required: [k] }))] },
        then: { not: { anyOf: [...FSM_KEYS, ...TIMING_KEYS, ...BITFIELD_KEYS].map((k) => ({ required: [k] })) } },
      },
      {
        if: { anyOf: [{ properties: { mode: { const: 'timing' } }, required: ['mode'] }, ...TIMING_KEYS.map((k) => ({ required: [k] }))] },
        then: { not: { anyOf: [...DATAPATH_KEYS, ...FSM_KEYS, ...BITFIELD_KEYS].map((k) => ({ required: [k] })) } },
      },
      {
        if: { anyOf: [{ properties: { mode: { const: 'bitfield' } }, required: ['mode'] }, ...BITFIELD_KEYS.map((k) => ({ required: [k] }))] },
        then: {
          not: { anyOf: [...DATAPATH_KEYS, ...FSM_KEYS, ...TIMING_KEYS].map((k) => ({ required: [k] })) },
          allOf: [
            { anyOf: [{ required: ['fields'] }, { required: ['registers'] }] },
            { not: { required: ['fields', 'registers'] } },
          ],
        },
      },
    ],
  };
  s.properties.modules = {
    type: 'object',
    description: 'reusable sub-circuits: a block {type: <module>} draws a box (W inputs, E outputs); expand: true inlines it',
    additionalProperties: { type: 'object', additionalProperties: false, properties: Object.fromEntries(MODULE_KEYS.map((k) => [k, { $ref: `#/properties/${k}` }])) },
  };
  return s;
}
