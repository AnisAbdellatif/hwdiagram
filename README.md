# hwdraw

Textbook-style hardware block diagrams from a short YAML spec: ports on fixed block sides, orthogonal auto-routed wires ([ELK](https://github.com/kieler/elkjs)), buses as one thick wire with a width label. Output SVG (PNG/PDF via `rsvg-convert`). Written to be driven by LLM agents.

```
npm install
npx hwdraw render examples/gain_control.yaml --png     # -> .svg + .png next to the spec
```

## Spec

```yaml
# yaml-language-server: $schema=schema/hwdraw.schema.json
title: acc
inputs:  {a: 16, en: 1}            # name: width
outputs: {y: 16}
blocks:
  s2p: {type: box, label: ser->par, ports: {W: [a], E: [data]}}
  r:   {type: reg, label: acc, en: true}
nets:                              # from -> to[, to2] [: width [label]]
  - a -> s2p.a : 16
  - s2p.data -> r.d : 16 sample    # width 16, label "sample"
  - en -> r.en
  - r.q -> y : 16
```

Net syntax: endpoints are an input/output name or `block.port`; `a -> x, y` fans out; width is a positive integer (>1 draws a bus, default 1); text after the width is a label. Inputs are sources, outputs are targets, each target has one driver. Any block can override its ports with `ports: {W|E|N|S: [names]}` and its look with `label`, `fill`, `stroke`, `dash`, `size: [w, h]`.

### Block types

| type | default ports | options | notes |
|---|---|---|---|
| `box` | none (set `ports:`) | shape | generic block; shape: rect, rounded (default), ellipse, diamond, hexagon, cylinder |
| `reg` | W: d; E: q | en (bool) | clocked register; `en: true` adds W `en` |
| `mux` | W: in0, in1; E: y; S: sel | n (int), labels (list) | in0..in{n-1} |
| `op` | W: a; E: y | binary (bool) | text-label box; `binary: true` adds `b` |
| `const` | E: y | - | `label` is the value (default 0) |
| `add` `sub` `mul` `cmp` | W: a, b; E: y | - | circled + − × = |
| `and` `or` `xor` | W: in0, in1; E: y | n (int) | n inputs, default 2 |
| `not` | W: a; E: y | - | inverter |

`n` is an integer 1..16. `hwdraw types` prints this table (plus examples) from the live registry.

### Theme

`theme: dark` or `theme: {preset: dark, box: '#123'}`. Presets: light, dark, mono, print, blueprint. Keys: font, stroke, bg, text, bubble, box, reg, op, gate (colours), fontSize, wire, bus (numbers). `--theme name` forces a preset.

### User types and config

```yaml
types:
  fifo: {extends: box, shape: cylinder, label: FIFO, ports: {W: [din], E: [dout]}}
blocks: {f: {type: fifo}}
```

`extends` is a built-in or another user type (default `box`); other keys are defaults the block can override. `hwdraw.config.yaml` in the cwd (or `--config file`) may hold `types:` and `theme:` defaults; the spec wins.

## CLI

```
hwdraw validate <spec|-> [--strict] [--config f]
hwdraw render   <spec|-> [-o out.svg|png|pdf|-] [--png] [--pdf] [--json] [--strict] [--theme name] [--config f]
hwdraw inspect  <spec|-> [--strict] [--theme name] [--config f]
hwdraw types | schema | describe [--json]
```

- `validate`, `render --json`, `inspect`, `types`, `schema` print JSON. `describe` prints a ~400-token reference for prompts (`--json` for structured).
- Diagnostics: `{code, severity, message, path, line, col, valid?, suggestion?}`. `--strict` fails on warnings.
- `render --json`: `{ok, errors, warnings, outputs: {svg, png, pdf}, metrics}`.
- `inspect`: resolved blocks (ports with in/out directions), nets (width, label, fan-out), `unconnected` ports, and layout `metrics`: `canvas`, `nodes` (bbox), `edgeCrossings`, `bendCount`, `labelCollisions`, `droppedLabels`, `backwardEdges`.
- Exit codes: 0 ok, 1 invalid spec, 2 usage/IO error, 3 conversion failure (`rsvg-convert` missing).

## Library

```js
import { render, validate, inspect, describe, schema } from 'hwdraw';
const { svg, errors, warnings, model, metrics } = await render(yamlTextOrObject, { theme: 'dark' }); // svg null on errors
```

Also exported: `parse`, `layout`, `renderSvg`, `REGISTRY`, `TYPES`, `THEMES`, `DEFAULT_THEME`. Types in `types/index.d.ts`. `schema/hwdraw.schema.json` is generated: `npm run schema` (a test fails if it drifts).

## Agent loop

`describe` -> draft the spec -> `validate` (fix errors from `path`/`valid`/`suggestion`) -> `render --json --png` -> look at the PNG, `inspect` and fix crossings/backward edges/label collisions -> repeat.

Not yet: timing diagrams (use WaveDrom), FSMs.
