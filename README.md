# rtldraw

Textbook-style hardware block diagrams from a short YAML spec: ports on fixed block sides, orthogonal auto-routed wires ([ELK](https://github.com/kieler/elkjs)), buses as one thick wire with a width label. Output SVG (PNG/PDF via `rsvg-convert`). Written to be driven by LLM agents.

```
npm install
npx rtldraw render examples/gain_control.yaml --png     # -> .svg + .png next to the spec
```

## Spec

```yaml
# yaml-language-server: $schema=schema/rtldraw.schema.json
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

Net syntax: endpoints are an input/output name or `block.port`; `a -> x, y` fans out; width is a positive integer (>1 draws a bus); text after the width is a label; trailing `{dashed, bidir, thick, color=<c>}` styles the wire. Inputs are sources, outputs are targets, each target has one driver. Any block can override its ports with `ports: {W|E|N|S: [names]}` and its look with `label` (`\n` breaks lines on blocks and nets), `fill`, `stroke`, `dash`, `size: [w, h]`, `layer: first|last`.

### Widths and slices

A port may declare a width: `ports: {W: [a:8, {name: b, width: 4}], E: [y]}`. A net without `: width` takes the width of its source (input or port), else of its target; widths then spread through type width groups (`reg` d/q, `mux` inputs/y, `op` a/b/y, `not` a/y, `and`/`or`/`xor` inputs/y; `reg` en/clk/rst are 1 bit) until nothing changes. Connected known widths that disagree are a `width-mismatch` error; a net with no known width is drawn 1 bit with a `width-unknown` warning.

An endpoint may carry a bit slice: `a[7:0] -> lo`, `a[3] -> b3`, `p.o[7:4] -> y[3:0]`. The net width is the slice width, the range must fit the port (`bad-slice`), and a small `[7:0]` label is drawn at the wire.

### Clock and reset

`reg` takes `clk: true` (S port `clk`, drawn at the clock triangle) or `clk: <input>` (also wired from that input), `rst: true|async|sync` (S port `rst`) and `init: <value>` (shown under the label). Top level `clock: clk` declares a 1-bit input `clk` and wires it to every reg's `clk` port (unless a net already drives it, or the reg says `clk: false`); `clock: implicit` hides clk ports (the triangle stays). Wires touching `clk`/`rst` ports draw thin, dashed, in theme `muted`.

```yaml
clock: clk
inputs: {wdata: 16, rst: 1}
blocks:
  sp:  {type: split, parts: {hi: 8, lo: 8}}
  rh:  {type: reg, rst: async, init: 0}
  cat: {type: concat, parts: [8, 8]}
nets: [wdata -> sp.a, sp.hi -> rh.d, rst -> rh.rst, "wdata[3:0] -> ..."]
```

See [examples/regbank.yaml](examples/regbank.yaml).

### Block types

| type | default ports | options | notes |
|---|---|---|---|
| `box` | none (set `ports:`) | shape | generic block; shape: rect, rounded (default), ellipse, diamond, hexagon, cylinder |
| `reg` | W: d; E: q | en (bool), clk (bool or input name), rst (bool, async, sync), init (value) | clocked register; `en: true` adds W `en`; clk/rst add S ports |
| `dff` | W: d; E: q | en, clk, rst, set (bool), qn (bool), init | D flip-flop; `qn: true` adds inverted E `qn` with bubble; clock triangle |
| `counter` | E: q | en, load, dir, ovf (bool), clk, rst, init | synchronous counter; optional W `en`/`load`+`d`/`up`, E `ovf`, S `clk`/`rst` |
| `mux` | W: in0, in1; E: y; S: sel | n (int), labels (list) | multiplexer trapezoid: in0..in{n-1} |
| `demux` | W: a; E: y0, y1; S: sel | n (int), labels (list) | demultiplexer trapezoid: y0..y{n-1} |
| `op` | W: a; E: y | binary (bool) | text-label box; `binary: true` adds `b` |
| `const` | E: y | - | `label` is the value (default 0) |
| `add` `sub` `mul` `cmp` | W: a, b; E: y | - | circled + − × = |
| `alu` | W: a, b; E: y; S: op | flags (bool) | V-notched ALU; `flags: true` adds E `flags` |
| `adder` | W: a, b, cin; E: sum, cout | cin (bool), cout (bool) | ripple/full adder (`cin`/`cout` default true, 1 bit) |
| `decoder` | W: a; E: y0..y3 | n (int), en (bool) | n-output decoder (n default 4, 1-bit outputs) |
| `and` `or` `xor` `nand` `nor` `xnor` | W: in0, in1; E: y | n (int) | n-input logic gates, default 2 |
| `not` | W: a; E: y | - | inverter |
| `buf` | W: a; E: y | en (bool) | buffer / tri-state (`en: true` adds S `en`) |
| `ram` | W: addr, din, we; E: dout | clk (clock) | read/write memory; optional S `clk` |
| `rom` | W: addr; E: dout | clk (clock) | read-only memory; optional S `clk` |
| `fifo` | W: din, wr, rd; E: dout, full, empty | clk (clock), rst (reset) | FIFO buffer; optional S `clk`/`rst` |
| `split` | W: a; E: o0, o1.. | parts (list or map) | bus splitter bar; `parts: [8, 8]` or `{hi: 8, lo: 8}`, MSB first; a = sum of parts |
| `concat` | W: in0, in1..; E: y | parts (list or map) | bus concatenation bar; y = sum of parts |

`n` is an integer 1..16. `rtldraw types` prints this table (plus examples) from the live registry.

### Theme

`theme: dark` or `theme: {preset: dark, box: '#123'}`. Presets: light, dark, mono, print, blueprint. Keys: font, stroke, bg, text, bubble, box, reg, op, gate, muted (colours), fontSize, wire, bus (numbers). `--theme name` forces a preset.

### User types and config

```yaml
types:
  queue: {extends: box, shape: cylinder, label: QUEUE, ports: {W: [din], E: [dout]}}
blocks: {q: {type: queue}}
```

`extends` is a built-in or another user type (default `box`); other keys are defaults the block can override. `rtldraw.config.yaml` in the cwd (or `--config file`) may hold `types:` and `theme:` defaults; the spec wins.

### Modules
```yml
modules:
  fa:                              # inputs, outputs, blocks, nets (and types) like a spec
    inputs: {a: 1, b: 1, cin: 1}
    outputs: {s: 1, cout: 1}
    blocks: {x1: {type: xor}, x2: {type: xor}, a1: {type: and}, a2: {type: and}, o1: {type: or}}
    nets: ["a -> x1.in0, a1.in0", "b -> x1.in1, a1.in1", "x2.y -> s", "o1.y -> cout"]   # ...elided
blocks:
  fa0: {type: fa}                  # box: W = inputs, E = outputs (widths and directions known)
  fa1: {type: fa, expand: true}    # inlined as blocks fa1/x1 .. in group fa1 ("fa1: fa")
nets: [fa0.cout -> fa1.cin, fa1.s -> sum]
```
A block whose `type` is a module draws it collapsed; `expand: true` replaces it with the module blocks renamed `<inst>/<blk>` inside a group `<inst>` (nested in the instance's group, if any), and rewires nets through the module ports (fan-out, pass-through, a slice on one side of a port). Modules are validated once on their own (diagnostics under `modules.<name>.`), may use other modules (no cycles, depth <= 8), and may not hold `theme`, `layout`, `title` or `clock`. Module `types:` are merged into the top-level types. See [examples/modules.yaml](examples/modules.yaml).

### Layout and groups

- `layout: {direction?: right|down|left|up, density?: compact|normal|wide, placement?: straight|compact, engine?: auto|grid|dot|elk, spacing?: px, elk?: {opt: str}}` controls flow direction, spacing, node placement (`straight` aligns edges horizontally by default; `compact` packs tighter), and raw ELK options. Set `layer: first|last` on blocks or states to pin them to the first/last layer. Graphs above 100 nodes drop ELK model order for speed (override via `layout.elk`), and `placement: compact` falls back to `straight` above 60 nodes with a `slow-layout` warning. FSM specs default to `engine: auto`: up to 20 states the `grid` engine places states on a grid (seeded annealing that reads forward from the initial state, keeps groups contiguous and honours `layer: first|last`), draws transitions as straight lines or arcs with labels beside them and puts self-loops on the freest side; larger FSMs use Graphviz `dot` (curved transitions, native self-loops, groups as clusters). `engine: grid|dot` forces one, `engine: elk` switches to orthogonal ELK routing. `density`, `placement`, `spacing` and `elk` apply to the ELK engine only.
- `groups: {name: {label?, members?, groups?, fill?, stroke?, dash?}}` draws labeled dashed containers around blocks or states (nesting supported via `groups:`). See [examples/groups.yaml](examples/groups.yaml).

### FSM mode

Specs with `states:` / `transitions:` (or explicit `mode: fsm`) render finite state machines with initial arrows, double-ring `accepting` states, Moore `outputs:` dividers, curved self-loops, styled transitions, and `groups:`:

```yaml
states:
  IDLE: {initial: true, outputs: "ready=1"}
  BUSY: {outputs: "busy=1"}
  DONE: {accepting: true}
transitions:
  - IDLE -> BUSY : start
  - BUSY -> BUSY : wait
  - BUSY -> DONE : done
  - BUSY -> IDLE : rst {dashed}
```

See [examples/fsm.yaml](examples/fsm.yaml).

## CLI

```
rtldraw init     [file|-] [--template|-t name] [--list] [--force|-f] [--json]
rtldraw validate <spec|-> [--strict] [--fix] [--config f]
rtldraw fmt      <spec|-> [--write|-w] [--check] [--fix] [--json]
rtldraw render   <spec|-> [-o out.svg|png|pdf|-] [--png] [--pdf] [--json] [--strict] [--theme name] [--config f] [--debug] [--scale n]
rtldraw watch    <spec> [-o out.svg|png|pdf] [--png] [--pdf] [--json] [--strict] [--theme name] [--config f] [--debug] [--scale n] [--debounce ms]
rtldraw inspect  <spec|-> [--strict] [--theme name] [--config f]
rtldraw import   <yosys.json|-> [-o out.yaml] [--top name] [--json]
rtldraw types | schema | describe [--json]
rtldraw mcp
```

- `mcp` starts a zero-dependency Model Context Protocol server over stdio (JSON-RPC 2.0) exposing `rtldraw_describe`, `rtldraw_types`, `rtldraw_schema`, `rtldraw_validate`, `rtldraw_inspect`, and `rtldraw_render`.

- `init` scaffolds a starter spec (`datapath`, `pipeline`, `fsm`, `system`, `config`; use `--list` to view or `-` for stdout).
- `fmt` formats specs canonically while preserving comments; `--fix` (on `fmt` or `validate`) applies unambiguous auto-repairs (port lists, side names, YAML net quoting, duplicate ports, 1-edit key typos).
- `render --debug` overlays node/label bounding boxes, port pins, and layout metrics on the SVG.
- `--scale n` (default 1.6, max 20) multiplies the SVG `width`/`height`; PNG/PDF are rasterised from those, so it also sets their resolution. Every SVG carries `role="img"` and a `<title>` (the spec title, else "rtldraw diagram") for screen readers.
- `watch` re-renders automatically when the spec or config file changes (`--json` emits NDJSON events).
- `validate`, `render --json`, `inspect`, `types`, `schema` print JSON. `describe` prints a ~400-token reference for prompts (`--json` for structured).
- Diagnostics: `{code, severity, message, path, line, col, valid?, suggestion?}`. `--strict` fails on warnings.
- `render --json`: `{ok, errors, warnings, outputs: {svg, png, pdf}, metrics}`.
- `inspect`: resolved blocks/states (ports with in/out directions and widths), nets/transitions, `unconnected` ports, and layout `metrics`: `canvas`, `nodes` (bbox), `edgeCrossings`, `bendCount`, `labelCollisions`, `droppedLabels`, `backwardEdges`.
- Exit codes: 0 ok, 1 invalid spec, 2 usage/IO error, 3 conversion failure (`rsvg-convert` missing).

### Import from Yosys

```
yosys -p "read_verilog top.v; proc; opt; write_json top.json"   # proc; opt (not synth) keeps word-level cells
npx rtldraw import top.json -o top.yaml [--top name] [--json]
```

Ports become inputs/outputs; `$add/$sub/$mul`, compares, gates, `$mux/$pmux`, flops (`reg`, with `clock:` when one input clocks them all) and memories map to built-in types, other cells (and submodule instances) to boxes. Bits are grouped into sliced nets, constants into `const` blocks. Flop polarities and reset values are not kept.

## Library

```js
import { render, validate, inspect, describe, schema, format } from 'rtldraw';
const { svg, errors, warnings, model, metrics } = await render(yamlTextOrObject, { theme: 'dark' }); // svg null on errors
```

Also exported: `parse`, `layout`, `renderSvg`, `formatSpec`, `fromYosys`, `REGISTRY`, `TYPES`, `THEMES`, `DEFAULT_THEME`. Types in `types/index.d.ts`. `schema/rtldraw.schema.json` is generated: `npm run schema` (a test fails if it drifts).

## MCP

Run `rtldraw mcp` to start the stdio JSON-RPC 2.0 MCP server (`rtldraw_describe`, `rtldraw_types`, `rtldraw_schema`, `rtldraw_validate`, `rtldraw_inspect`, `rtldraw_render`):

`rtldraw_render` also returns a PNG as an MCP image content block (needs `rsvg-convert`; pass `image: false` to skip, failures surface as `imageError`).

```json
{
  "mcpServers": {
    "rtldraw": {
      "command": "npx",
      "args": ["rtldraw", "mcp"]
    }
  }
}
```

## Agent loop

`describe` -> draft the spec (or `init`) -> `validate --fix --strict` -> `inspect` (check crossings/backward edges/label collisions/unconnected) -> `render --debug --png` if layout is tight -> final `render --json --png`. See [prompts/agent-prompt.md](prompts/agent-prompt.md) for a copy-pasteable LLM system prompt with few-shot examples and troubleshooting.

Not yet: timing diagrams (use WaveDrom).
