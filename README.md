# rtldraw

Textbook-style hardware block diagrams, state machines, and multi-rate timing diagrams from a short YAML spec: ports on fixed block sides, orthogonal auto-routed wires ([ELK](https://github.com/kieler/elkjs)) for datapaths, curved arcs ([Graphviz `dot`](https://graphviz.org/)) by default for FSMs, physical-time waveforms for mixed-clock timing diagrams, buses as one thick wire with a width label. Outputs SVG (PNG/PDF via `rsvg-convert`). Written to be driven by LLM agents.

```
npm install
npx rtldraw render examples/gain_control.yaml --png     # -> .svg + .png next to the spec
```

## Spec

```yaml
# yaml-language-server: $schema=schema/rtldraw.schema.json
title: acc
inputs:  {a: 16, en: 1}            # name: width  (or {width, label?, side?})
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

- **Top-level metadata**: `title` (string or number rendered above the diagram; `\n` breaks lines), `caption` (string or number rendered underneath the diagram; `\n` breaks lines), and `notes` (free text kept in the model, not drawn). XML-illegal control characters in any string produce `bad-char`.
- **I/Os**: `inputs` and `outputs` accept `name: width` or `name: {width, label?, side?}`. Side names accept `W/E/N/S`, `west/east/north/south`, `left/right/top/bottom`, `in/out` (any case), both on I/Os and in block `ports:`. On an I/O, `side` chooses which face the wire leaves (inflow/outflow sides also pin the I/O to the first/last layer; cross-flow sides such as `N`/`S` on a left-to-right diagram turn the port face while keeping the I/O placed by layer).
- **Nets**: endpoints are an input/output name or `block.port`; `a -> x, y` fans out; width is a positive integer (>1 draws a bus); text after the width is a label; trailing `{dashed, bidir, thick, color=<c>}` styles the wire (braces after `: label` stay literal label text unless they contain a style word, so `a -> b : out = {hdr, data}` works, and `{color=rgb(0,0,0)}` is supported). Inputs are sources, outputs are targets; `multi-driver` compares bit ranges (reporting the existing `driver`).
- **Common block/type options**: `ports: {W|E|N|S: [names]}`, `label` (`\n` breaks lines on blocks, nets, and titles), `fill`, `stroke`, `dash`, `size: [w, h]` (each in `(0, 4000]`), `layer: first|last|0..1000`, `invert: [ports]` (active-low bubbles), `clocks: [ports]` (clock triangles + clock wire styling), `nc: [ports]` (intentionally unconnected; suppresses `unconnected-port`, wiring one errors `nc-connected`), and `notes` (kept in the model, not drawn).
- **Colours**: CSS hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`), CSS named colours (`transparent`, `currentcolor`, `none`), and CSS colour functions (`rgb`, `rgba`, `hsl`, `hsla`, `hwb`, `lab`, `lch`, `oklab`, `oklch` with 3–4 numeric/`none` args). `url(...)` paints are rejected.

### Widths and slices

A port may declare a width: `ports: {W: [a:8, {name: b, width: 4}], E: [y]}`. A net without `: width` takes the width of its source (input or port), else of its target; widths then propagate through type width groups (`reg`, `dff`, `counter`, `pipereg` per lane, `mux`, `demux`, `op`, `alu`, `adder`, `cmp` (`a`/`b` equal, `y` 1 bit), `and`/`or`/`xor`/`nand`/`nor`/`xnor`, `not`, `buf`, `ram`, `fifo`, `dcfifo`) and fixed-width ports (`split`, `concat`, `decoder`, 1-bit control ports) until nothing changes. `add`/`sub`/`mul` leave input/output widths independent so widening arithmetic works naturally. Connected known widths that disagree are a `width-mismatch` error; a net with no known width is drawn 1 bit with a `width-unknown` warning (suppressed on `box`-to-`box` nets).

Either endpoint may carry a bit slice: `a[7:0] -> lo`, `a[3] -> b3`, `p.o[7:4] -> y[3:0]`. Slice indices must be safe integers within the port width (`bad-slice`). The net width is the slice width, and a small `[7:0]` label sits where each branch splits off (displaced labels draw a thin leader line back to their branch point).

### Clock and reset

Clocked types (`reg`, `dff`, `counter`, `pipereg`, `ram`, `rom`, `fifo`) accept `clk: true` (adds S port `clk`) or `clk: <input>` (also wires it from that input); `reg`/`dff`/`counter`/`fifo` also accept `rst: true|async|sync` (S port `rst`), and `reg`/`dff`/`counter` accept `init: <value>` (shown under the label). Top-level `clock: clk` declares a 1-bit input `clk` and wires it to every clocked block's `clk` port (unless a net already drives it or the block sets `clk: false`); `clock: implicit` hides `clk` ports while keeping the clock triangle on `reg`, `dff`, `counter`, `pipereg`, and `dcfifo`. Any port in `clocks: [...]` (unioned with registry defaults like `dcfifo`'s `wclk`/`rclk` and `pipereg`'s `clk`) gets a clock triangle, and wires touching `clk`, `rst`, or `clocks` ports draw thin, dashed, in theme `muted`.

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
| `reg` | W: d; E: q | en (bool), clk (clock), rst (reset), init (value) | clocked register; `en: true` adds W `en`; clk/rst add S ports |
| `pipereg` | W: in0..; E: out0..; S: clk | lanes (int 1..16, default 1), clk (clock) | multi-lane pipeline register (`inN -> outN` width-linked per lane), shared clock |
| `dff` | W: d; E: q | en, clk, rst, set (bool), qn (bool), init | D flip-flop; `qn: true` adds inverted E `qn` with bubble; clock triangle |
| `counter` | E: q | en, load, dir, ovf (bool), clk, rst, init | synchronous counter; optional W `en`/`load`+`d`/`up`, E `ovf`, S `clk`/`rst` |
| `mux` | W: in0, in1; E: y; S: sel | n (int), labels (list) | multiplexer trapezoid: in0..in{n-1} |
| `demux` | W: a; E: y0, y1; S: sel | n (int), labels (list) | demultiplexer trapezoid: y0..y{n-1} |
| `op` | W: a; E: y | binary (bool) | text-label box; `binary: true` adds `b` |
| `const` | E: y | - | `label` is the value (default 0) |
| `add` `sub` `mul` | W: a, b; E: y | - | circled `+`, `−`, `×` |
| `cmp` | W: a, b; E: y | - | circled `=`, equal-width `a`/`b`, 1-bit `y` |
| `alu` | W: a, b; E: y; S: op | flags (bool) | V-notched ALU; `flags: true` adds E `flags` |
| `adder` | W: a, b, cin; E: sum, cout | cin (bool), cout (bool) | ripple/full adder (`cin`/`cout` default true, 1 bit) |
| `decoder` | W: a; E: y0..y3 | n (int), en (bool) | n-output decoder (n default 4, 1-bit outputs) |
| `and` `or` `xor` `nand` `nor` `xnor` | W: in0, in1; E: y | n (int) | n-input logic gates, default 2 |
| `not` | W: a; E: y | - | inverter |
| `buf` | W: a; E: y | en (bool) | buffer / tri-state (`en: true` adds S `en`) |
| `ram` | W: addr, din, we; E: dout | clk (clock) | read/write memory; optional S `clk` |
| `rom` | W: addr; E: dout | clk (clock) | read-only memory; optional S `clk` |
| `fifo` | W: din, wr, rd; E: dout, full, empty | clk (clock), rst (reset) | FIFO buffer; optional S `clk`/`rst` |
| `dcfifo` | W: wdata, wr, wclk; E: rdata, empty, full; S: rd, rclk | - | dual-clock FIFO with `wclk`/`rclk` clock triangles |
| `split` | W: a; E: o0, o1.. | parts (list or map, 1..64) | bus splitter bar; `parts: [8, 8]` or `{hi: 8, lo: 8}`, MSB first; `a` = sum of parts |
| `concat` | W: in0, in1..; E: y | parts (list or map, 1..64) | bus concatenation bar; `y` = sum of parts |

`n` and `lanes` are integers `1..16`. `rtldraw types` prints this table (plus examples) from the live registry.

### Theme

`theme: dark` or `theme: {preset: dark, box: '#123'}`. Presets: `light`, `dark`, `mono`, `print`, `blueprint`. Keys: `font`, `stroke`, `bg`, `text`, `bubble`, `box`, `reg`, `op`, `gate`, `muted`, `groupFill`, `groupStroke` (strings/colours), `fontSize` (`6..72`), `wire` (`(0, 20]`), `bus` (`(0, 20]`). Naming a preset in the spec or passing `--theme name` starts from that preset and ignores config theme colours (config keys shadowed by the spec are not validated).

### User types and config

```yaml
types:
  queue: {extends: box, shape: cylinder, label: QUEUE, ports: {W: [din], E: [dout]}}
blocks: {q: {type: queue}}
```

`extends` is a built-in or another user type (default `box`); other keys are defaults the block can override. `rtldraw.config.yaml` in the cwd (or `--config file`) may hold `types:` and `theme:` defaults; the spec wins. Invalid config shapes fail with `bad-config`; diagnostics originating in config carry `file`.

### Modules

```yaml
modules:
  fa:                              # inputs, outputs, blocks, nets, types?, groups?
    inputs: {a: 1, b: 1, cin: 1}
    outputs: {s: 1, cout: 1}
    blocks: {x1: {type: xor}, x2: {type: xor}, a1: {type: and}, a2: {type: and}, o1: {type: or}}
    nets: ["a -> x1.in0, a1.in0", "b -> x1.in1, a1.in1", "x2.y -> s", "o1.y -> cout"]   # ...elided
blocks:
  fa0: {type: fa}                  # box: W = inputs, E = outputs (widths and directions known)
  fa1: {type: fa, expand: true}    # inlined as blocks fa1/x1 .. in group fa1 ("fa1: fa")
nets: [fa0.cout -> fa1.cin, fa1.s -> sum]
```

A block whose `type` is a module draws it collapsed; `expand: true` validates the instance options, replaces it with the module blocks renamed `<inst>/<blk>` inside a group `<inst>` (forwarding `label`, `fill`, `stroke`, `dash`, `layer`), preserves module `groups:` as `<inst>/<group>`, rewires nets across boundaries (fan-out, pass-through, `clk: <module_input>`, and composed bit slices on both sides), and keeps module `types:` private to the module (they do not clash with top-level or other modules and work without top-level `types:`). Modules are validated once on their own (diagnostics under `modules.<name>.`), may not hold `theme`, `layout`, `title`, or `clock`, and are bounded to depth 8 (`module-depth`), no combinational pass-through or instantiation cycles (`module-cycle`), and at most 2000 expanded blocks, 8000 nets, and 2000 groups (`module-size`). Instances are expanded only once the spec has no errors as written; root nets cannot address generated blocks such as `fa1/x1`, and an expanded instance may move its ports to other sides but not rename or resize them. See [examples/modules.yaml](examples/modules.yaml).

### Layout and groups

- `layout: {direction?: right|down|left|up, density?: compact|normal|wide, placement?: straight|compact, engine?: dot|elk, spacing?: px, hops?: bool, alignLabels?: bool, elk?: {opt: str}}`:
  - `spacing` is `(0, 1000]`. `placement: straight` (default) aligns edges; `compact` packs tighter (falls back to `straight` above 60 nodes with a `slow-layout` warning). Graphs above 100 nodes drop ELK model order for speed (override via `layout.elk`).
  - `hops: true` (datapath only) draws small jump arcs (`rtldraw-hop`) where wires of different sources cross.
  - `alignLabels: true` (FSM only) rotates transition labels to align with their arrows (kept upright in `[-90°, 90°)`). Setting it in a datapath warns `ignored-option`.
  - `layer: first | last | 0..1000` on blocks, states, or groups pins elements to the first/last layer or orders them as integer stages (both ELK and `dot`). A group's `layer` applies to its members; `first`/`last` pin across groups (if a group has both `first` and `last` members it pins `first`; unhonourable pins are dropped rather than failing layout). When datapath blocks are pinned `first`/`last`, I/Os take their own layer.
  - FSM specs lay out with Graphviz `dot` by default (curved transitions with labels on the arcs, native self-loops, groups as clusters). `direction`, `density`, and `spacing` apply under both `dot` and `elk`; `placement` and `elk` are ELK-only (and warn `ignored-option` under `dot`). Setting `layout.engine` in a datapath also warns `ignored-option`. Under `dot`, a label box over 65535 pt returns `layout-failed` with a hint to shorten it, lower `fontSize`, or switch to `engine: elk`. When a layer pin or stage order cannot be kept (e.g. a group holding both `first` and `last` members, or stages folded back inside a group), the layout relaxes it and `render` reports a `layout-relaxed` warning instead of failing (so `--strict` fails).
- `groups: {name: {label?, members?, groups?, fill?, stroke?, dash?, layer?}}` draws labeled dashed containers around blocks, I/Os, or states (nesting via `groups:`). Empty groups emit an `empty-group` warning and are not drawn. See [examples/groups.yaml](examples/groups.yaml).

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

### Timing mode

Specs with `signals:` / `time:` / `markers:` / `spans:` / `arrows:` (or explicit `mode: timing`) render physical-time multi-rate waveform diagrams without requiring a shared character grid:

```yaml
time: {unit: ns, duration: 2200ns, grid: 100ns, bands: true}
signals:
  i2s_sclk: {freq: 12MHz, phase: -0.25}
  i2s_adc_sdat: {init: x, clock: i2s_sclk, edge: fall, start: "i2s_sclk.fall[1]", bits: "1100011001100110", end: x}
  clock: {freq: 50MHz}
  ain_right_sync: {init: 0, clock: clock, at: ["i2s_sclk.fall[18] + 0.2 * clock: pulse"]}
markers:
  - {at: "i2s_sclk.rise[1]", label: MSB, pos: top, to: i2s_adc_sdat}
```

Supports mixed clock frequencies (`freq`/`period`, `phase`, `duty`, `invert`), edge-relative expressions (`clk.rise[k]`, `sig.change[-1]`, `+ N * clk`, `+ 20ns`), digital states (`0`, `1`, `x`, `z`, `pulse`, `=BUS` or `{bus, fill}`), domain-stepped `bits:`/`seq:`, alternating `bands`, vertical `lines`, `ticks`, vertical `markers`, horizontal `spans`, and causal `arrows`. See [examples/i2s_ain_timing.yaml](examples/i2s_ain_timing.yaml).

### SVG output and hooks

Every SVG has `role="img"`, `aria-labelledby`, and a `<title>` (the spec `title`, else `"rtldraw diagram"` for datapaths, `"rtldraw state machine"` for FSMs, or `"rtldraw timing diagram"` for timing). IDs carry a deterministic content-hash prefix by default (`r<digest>-`, customizable via `idPrefix`, `""` for unprefixed) so multiple diagrams can be inlined in one HTML page without collisions. Named elements carry semantic hooks (`<prefix>block-<name>`, `io-<name>`, `group-<name>`, `state-<name>`, `signal-<name>`, `net-e<i>`, `transition-<index>`), classes (`rtldraw-block`, `rtldraw-io`, `rtldraw-group`, `rtldraw-state`, `rtldraw-signal`, `rtldraw-marker`, `rtldraw-span`, `rtldraw-arrow`, `rtldraw-net`, `rtldraw-transition`, `rtldraw-hop`), `data-name`, `data-type` (on blocks), and `<title>` tooltips. Arrowhead markers in `<defs>` are emitted only when used.

## CLI

```
rtldraw init     [file|-] [-o file] [--template|-t name] [--list] [--force|-f] [--json]
rtldraw validate <spec.yaml|-> [more.yaml ...] [--strict] [--fix] [--config file] [--theme name] [--json]
rtldraw fmt      <spec.yaml|-> [--write|-w] [--check] [--fix] [--json]
rtldraw render   <spec.yaml|-> [more.yaml ...] [-o out.svg|out.png|out.pdf|-] [--png] [--pdf] [--json] [--strict] [--theme name] [--config file] [--debug] [--scale n]
rtldraw watch    <spec.yaml> [-o out.svg|out.png|out.pdf] [--png] [--pdf] [--json] [--strict] [--theme name] [--config file] [--debug] [--scale n] [--debounce ms]
rtldraw inspect  <spec.yaml|-> [--strict] [--theme name] [--config file] [--json]
rtldraw import   <yosys.json|-> [-o out.yaml] [--top name] [--json]
rtldraw types | schema | describe [--json]
rtldraw mcp
```

- Flags are validated per command (disallowed flags exit 2). File writes are atomic (temp file + rename; `init` uses exclusive creation without `--force`).
- `render` and `validate` accept multiple input files (`-o` and `-` require a single input); batch JSON outputs `{ok, results: [{file, ...}]}`.
- `init` scaffolds a starter spec (`datapath`, `pipeline`, `fsm`, `timing`, `system`, `config`; `--list` to view, `-` for stdout, `-o` or positional path for file).
- `fmt` canonicalises formatting while preserving comments (without `--fix` it makes no semantic changes). `--fix` (on `fmt` or `validate`) applies unambiguous auto-repairs: type/option aliases, list-form inputs, object nets, `=>` arrows, case-only endpoint typos, reversed slices, single-port wrapping, side normalization, YAML net quoting, duplicate ports, and 1-edit key typos (including inside `modules:`). `validate - --fix` returns the fixed `text` in JSON; `validate <file> --fix` writes applied fixes even when other errors remain (and leaves the file untouched when no fixes apply).
- `render --debug` overlays node/group/label bounding boxes, port pins, ELK bend points, and `dot` Bezier control polygons/label anchors on the SVG.
- `render - --json` (or `-o - --json`) emits a JSON envelope `{ok, errors, warnings, svg, metrics}`; plain stdout render sends warnings to stderr.
- `--scale n` (default 1.6, max 20) multiplies the SVG `width`/`height`; PNG/PDF are rasterised via `rsvg-convert` on stdin (60 s timeout, 256 MiB cap) from those dimensions, so `--scale` sets their resolution too.
- `watch` re-renders when the spec or config file changes (including a config file created after startup), skips timestamp-only touches when content and outputs are unchanged, stops cleanly on Ctrl-C/SIGTERM, and caps `--debounce` at `2147483647` ms (`--json` emits NDJSON events).
- `validate`, `inspect`, `types`, `schema`, and `render --json` print JSON (`validate` and `inspect` emit JSON even on I/O or usage errors). `describe` prints a compact text reference for prompts (`--json` for structured).
- Diagnostics: `{code, severity, message, path, line, col, file?, valid?, suggestion?, driver?}` (`valid` omitted above 40 names). `--strict` fails on warnings.
- `render --json`: `{ok, errors, warnings, outputs: {svg, png, pdf}, metrics}` (or `{ok, errors, warnings, svg, metrics}` for stdout).
- `inspect`: resolved blocks/states (ports with in/out directions and widths; gates, mux/demux, pipereg, split/concat report empty `label` unless set), nets/transitions, `groups`, `unconnected` ports, and layout `metrics` (`canvas`, `nodes`, `edgeCrossings`, `bendCount`, `labelCollisions`, `droppedLabels`, `backwardEdges`).
- Exit codes: 0 ok, 1 invalid spec, 2 usage/IO error, 3 conversion failure (`rsvg-convert` missing/failed/timed out).

### Import from Yosys

```
yosys -p "read_verilog top.v; proc; opt; write_json top.json"   # proc; opt (not synth) keeps word-level cells
npx rtldraw import top.json -o top.yaml [--top name] [--json]
```

Ports become inputs/outputs (`inout` ports use `{bidir}`, splitting mixed-direction buses per bit range; non-zero `offset`/`upto` ranges are preserved on labels); `$add`/`$sub`/`$mul`, compares, gates, `$tribuf`/tri-state `$mux` (`buf` with `en`), `$mux`/`$pmux`, flops (`reg` with `invert` polarities, async/sync `rst`, `init`, and `clock:` when one input clocks them all), memories (`ram` with per-bit `clocks`/`invert`), and submodules (including `$paramod`, up to depth 8, with `nc:` for open ports) map to built-in types and `modules:`. Bits are grouped into sliced nets, internal `netnames` label nets/flops, and constants become `const` blocks. A relative `$schema` header is added only when the destination lies inside the `rtldraw` package.

## Library

```js
import { render, validate, inspect, describe, schema, format } from 'rtldraw';
const { ok, svg, errors, warnings, model, metrics } = await render(yamlTextOrObject, {
  theme: 'dark',
  hops: true,
  idPrefix: 'fig1-',
  metrics: false, // skip layout metrics when not needed
});
```

- `parse(spec, { defaults?, defaultsFile?, theme? })`, `validate(spec, opts)`, `render(spec, { ...parseOpts, debug?, scale?, idPrefix?, hops?, metrics? })`, `inspect(spec, { ...parseOpts, metrics? })`, `layout(model)`, `renderSvg(laidOut, model, info?, { debug?, scale?, idPrefix?, hops? })`, `format(text, { fix? })` / `formatSpec(text, { fix? })`, `fromYosys(json, { top? })`, `describe()`, `schema()`, plus `REGISTRY`, `TYPES`, `THEMES`, `DEFAULT_THEME`.
- `render()` and `inspect()` return a `layout-failed` diagnostic instead of rejecting on engine failures, and `bad-option` for an invalid `scale`.
- TypeScript declarations live in [types/index.d.ts](types/index.d.ts). `schema/rtldraw.schema.json` is generated via `npm run schema` (tested against `schema()`).

## MCP

Run `rtldraw mcp` to start the zero-dependency stdio JSON-RPC 2.0 MCP server exposing 8 tools:
- `rtldraw_describe`, `rtldraw_types`, `rtldraw_schema`
- `rtldraw_validate` (`spec`, `theme?`, `defaults?`, `fix?`)
- `rtldraw_format` (`spec`, `fix?`)
- `rtldraw_inspect` (`spec`, `theme?`, `defaults?`, `metrics?`)
- `rtldraw_render` (`spec`, `theme?`, `defaults?`, `debug?`, `scale?`, `svg?`, `image?`) — returns a PNG image content block when `rsvg-convert` is installed (`image: false` skips PNG, `svg: false` omits inline SVG unless PNG fails; failures surface as `imageError`)
- `rtldraw_import` (`netlist`, `top?`, `defaults?`)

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

`describe` -> draft the spec (or `init`) -> `validate --fix --strict` -> `inspect` (check crossings/backward edges/label collisions/unconnected) -> `render --debug --png` if layout is tight -> final `render --json --png`. See [prompts/agent-prompt.md](prompts/agent-prompt.md) for a copy-pasteable LLM system prompt with few-shot examples and troubleshooting, and [ARCHITECTURE.md](ARCHITECTURE.md) for the module map and cross-module invariants.
