# hwdiagram

Textbook-style hardware block diagrams, finite state machines, multi-rate timing diagrams, and register/bitfield maps from a short YAML spec. Uses [ELK](https://github.com/kieler/elkjs) for orthogonal datapath routing, [Graphviz](https://graphviz.org/) (`dot`) or circular/grid layout for state machines, physical-time waveforms for timing diagrams, and datasheet-style bit rulers for register maps. Outputs SVG natively, with optional PNG/PDF export via `rsvg-convert`.

Requires Node.js >= 22. PNG and PDF rasterization requires `rsvg-convert` (`librsvg2-bin` on Debian/Ubuntu, `librsvg` via Homebrew).

## Quick start

```sh
npx hwdiagram render examples/gain_control.yaml --png
```

Or install globally:

```sh
npm install -g hwdiagram
hwdiagram init spec.yaml --template datapath
hwdiagram watch spec.yaml --png
```

## Diagram modes

### Datapaths

Ports sit on fixed block faces (`W`, `E`, `N`, `S`), buses render as weighted wires with width labels, and widths propagate automatically across connected blocks and bit slices.

```yaml
# yaml-language-server: $schema=schema/hwdiagram.schema.json
title: acc
clock: clk
inputs:  {a: 16, en: 1}
outputs: {y: 16}
blocks:
  s2p: {type: box, label: "ser->par", ports: {W: [a], E: [data]}}
  r:   {type: reg, label: acc, en: true}
nets:
  - a -> s2p.a : 16
  - s2p.data -> r.d : 16 sample
  - en -> r.en
  - r.q -> y : 16
```

Key datapath features:

- **Negated signals** display a bar over the name when written as `/X`, `/CS`, or `/RESET` in a label or port name. Keep the slash when referencing the port in nets. Use `invert` separately to draw a port bubble.
- **Widths & bit slices:** Declare widths on I/Os, ports (`W: [a:8]`), or nets (`a -> b : 16 label`). Slices such as `a[7:0] -> lo` or `p.o[7:4] -> y[3:0]` infer widths and label branch points.
- **Clocks & resets:** Top-level `clock: clk` wires every clocked block; `clock: implicit` hides `clk` ports while keeping clock triangles. Blocks accept `rst: async|sync`, `init:`, `invert: [...]`, `clocks: [...]`, and `nc: [...]`.
- **Hierarchy (`modules:`):** Define reusable sub-blocks and instantiate them collapsed or inlined (`expand: true`) with boundary slice composition.
- **Routing & grouping:** Supports `layout.direction` (`right`, `down`, `left`, `up`), `layout.hops: true` for wire jump arcs, `layer: first|last|0..1000` stage pinning, and nested `groups:`.

Examples: [gain_control.yaml](examples/gain_control.yaml), [regbank.yaml](examples/regbank.yaml), [pipeline.yaml](examples/pipeline.yaml), [modules.yaml](examples/modules.yaml), [groups.yaml](examples/groups.yaml).

### State machines (FSM)

Specs with `states:` and `transitions:` (or `mode: fsm`) render finite state machines with initial arrows, double-ring accepting states, Moore `outputs:` dividers, and self-loops.

```yaml
title: handshake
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

Supports `layout.engine` (`auto` default, `dot`, `circular`, `grid`, `elk`), `layout.alignLabels: true` to align labels along transitions, and `groups:`. Transition `{style}` supports `dashed`, `bidir`, `thick`, `color=<c>`, plus per-label/arc overrides (`pos=<0..1>`, `side=left|right|on`, `rotate=auto|<deg>`, `dx=<px>`, `dy=<px>`, and `bend=<deg>` / `loop=<side>` on `circular` and `grid`), and `inspect` reports per-label positions, angles, and overlaps in `metrics.transitionLabels`. See [examples/fsm.yaml](examples/fsm.yaml) and [examples/fsm_circular.yaml](examples/fsm_circular.yaml).

### Timing diagrams

Specs with `signals:` / `time:` (or `mode: timing`) render physical-time multi-rate waveforms with edge-relative timing expressions instead of character grids.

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

Supports mixed clock domains, `clk.rise[k]` / `sig.change[-1]` expressions (including `/NEGATED` and hyphenated signal names), bus values, tri-state `z`, `time.ticks: true | cycles` (auto-strided), `markers:`, `spans:` (with optional translucent vertical `fill:` highlights), causal `arrows:`, and left-bracket signal `groups:`. See [examples/i2s_ain_timing.yaml](examples/i2s_ain_timing.yaml).

### Bitfield & register maps

Specs with `fields:` or `registers:` (or `mode: bitfield`) render datasheet-style register layouts, CSR banks, packet headers, and ISA instruction formats with bit rulers, hatched reserved gaps, auto-rotated narrow flag labels, access/reset annotations, and optional legends.

```yaml
title: Control Register (CTRL)
bits: 32
legend: true
fields:
  - {bits: "31:24", name: VERSION, access: RO, reset: "0x01", type: op}
  - {bits: "15:8",  name: CLKDIV,  access: RW, reset: "0x04", type: box}
  - {bits: "1",     name: /RESET,  access: RW, reset: 1,      type: reg}
  - {bits: "0",     name: EN,      access: RW, reset: 0,      type: reg}
```

Supports explicit bit ranges (`"31:24"`, `"0"`) with overlap validation and automatic reserved gap filling, sequential widths (`width: 8`, `order: msb|lsb`), multi-lane wrapping (`lanes: 2`), multi-register tables (`registers:`), and `msbFirst: true|false`. See [examples/csr_bitfield.yaml](examples/csr_bitfield.yaml).

## Built-in blocks and themes

- **Storage & pipeline:** `reg`, `pipereg`, `dff`, `counter`, `ram`, `rom`, `fifo`, `dcfifo`
- **Arithmetic & muxing:** `add`, `sub`, `mul`, `cmp`, `alu`, `adder`, `mux`, `demux`, `decoder`
- **Logic & wiring:** `and`, `or`, `xor`, `nand`, `nor`, `xnor`, `not`, `buf`, `split`, `concat`, `const`, `op`, `box` (`rect`, `rounded`, `ellipse`, `diamond`, `hexagon`, `cylinder`)
- **Themes:** `light` (default), `dark`, `mono`, `print`, `blueprint`, customizable per color/font/stroke width in the spec or `hwdiagram.config.yaml` (alongside custom `types:` inheriting via `extends:`).

Run `hwdiagram types` to print the live registry table with ports and options.

## CLI

```text
hwdiagram init     [file|-] [-o file] [--template|-t name] [--list] [--force|-f] [--json]
hwdiagram validate <spec.yaml|-> [more.yaml ...] [--strict] [--fix] [--config file] [--theme name] [--json]
hwdiagram audit    <spec.yaml|-> [more.yaml ...] [--config file] [--theme name] [--json]
hwdiagram fmt      <spec.yaml|-> [more.yaml ...] [--write|-w] [--check] [--fix] [--json]
hwdiagram render   <spec.yaml|-> [more.yaml ...] [-o out.svg|out.png|out.pdf|-] [--png] [--pdf] [--json] [--strict] [--theme name] [--config file] [--debug] [--scale n] [--crop target] [--id-prefix str] [--stable-ids]
hwdiagram watch    <spec.yaml> [-o out.svg|out.png|out.pdf] [--png] [--pdf] [--json] [--strict] [--theme name] [--config file] [--debug] [--scale n] [--crop target] [--id-prefix str] [--stable-ids] [--debounce ms]
hwdiagram inspect  <spec.yaml|-> [--strict] [--theme name] [--config file] [--json]
hwdiagram import   <yosys.json|sim.vcd|wave.json|-> [-o out.yaml] [--format yosys|vcd|wavedrom] [--top name] [--signals a,b] [--from t] [--to t] [--radix auto|hex|bin|dec] [--period t] [--json]
hwdiagram types | schema | describe [--json]
hwdiagram mcp
```

- `fmt --fix` / `validate --fix` repairs unambiguous typos, aliases, endpoint casing, reversed slices, and YAML quoting while preserving comments.
- `render --debug` overlays node/group/label bounding boxes, port pins, ELK bends, and `dot` Bezier control polygons.
- `render --scale n` scales output SVG dimensions (default `1.6`, max `20`), which also controls raster DPI for `--png` and `--pdf`.
- `--stable-ids` uses each input filename stem as the SVG ID prefix. For stdin or files with matching names, use `--id-prefix diagram1-` to set a distinct prefix. An explicit prefix takes precedence.
- Exit codes are `0` for success, `1` for invalid specs, failed audits or strict checks, `2` for usage or I/O errors, and `3` for conversion failures.

### Check a diagram before publishing

`audit` lays out each diagram and exits with code 1 on errors or geometry issues. Other warnings are advisory. `render --strict` and `watch --strict` also treat warnings as failures and skip writing affected outputs. A `dropped-label` issue means a timing bus value did not fit. Increase `time.width`, shorten the value or show a shorter time window.

```sh
hwdiagram audit spec.yaml --json
hwdiagram render spec.yaml --debug --crop issue-1 --scale 4 -o issue.png
hwdiagram render examples/csr_bitfield.yaml --crop CTRL -o ctrl.svg
```

`--crop` accepts a block, state, group, register, timing signal or one-based issue number such as `issue-1`. The output zooms to that region. Metrics and audit checks still cover the whole diagram.

### Import from Yosys, VCD, or WaveDrom

```sh
# RTL netlist (Yosys JSON) -> datapath spec
yosys -p "read_verilog top.v; proc; opt; write_json top.json"
hwdiagram import top.json -o top.yaml [--top name]

# Simulation waveform (IEEE 1364 VCD) -> timing spec
hwdiagram import sim.vcd -o wave.yaml --signals clk,rst_n,data --from 100ns --to 500ns

# WaveDrom JSON (timing {signal:[...]} or bitfield {reg:[...]}) -> timing or bitfield spec
hwdiagram import wave.json -o wave.yaml [--period 10ns]
```

`hwdiagram import` auto-detects Yosys JSON, IEEE 1364 VCD, and WaveDrom JSON (both timing and bitfield). For Yosys, use `proc; opt` (before `synth`) to keep word-level datapath cells, memories, submodules, bit slices, and reset/clock polarities. For VCD, periodic 1-bit clocks become `freq:`/`period:`, multi-bit buses format via `--radix auto|hex|bin|dec`, and any time window can be sliced with `--from`/`--to`. For WaveDrom, clocks, colored bus segments, nested signal groups, causal edges, and bitfield registers convert directly to editable `hwdiagram` YAML.

## Library

```js
import { render, validate, audit, inspect, describe, schema, format } from 'hwdiagram';

const { ok, svg, errors, warnings, model, metrics } = await render(yamlTextOrObject, {
  theme: 'dark',
  hops: true,
});

const report = await audit(yamlTextOrObject);
if (report.issues.length) {
  const detail = await render(yamlTextOrObject, { crop: 'issue-1', debug: true });
  console.log(report.issues[0].message, detail.svg);
}
```

Exports include `parse`, `validate`, `render`, `inspect`, `layout`, `renderSvg`, `format`, `formatSpec`, `fromYosys`, `fromVcd`, `fromWavedrom`, `describe`, `schema`, `REGISTRY`, `TYPES`, `THEMES`, and `DEFAULT_THEME`. TypeScript declarations are in [types/index.d.ts](types/index.d.ts) and the Draft 2020-12 JSON Schema is in [schema/hwdiagram.schema.json](schema/hwdiagram.schema.json).

## MCP server

`hwdiagram mcp` starts a stdio JSON-RPC 2.0 MCP server exposing `hwdiagram_describe`, `hwdiagram_types`, `hwdiagram_schema`, `hwdiagram_validate`, `hwdiagram_format`, `hwdiagram_inspect`, `hwdiagram_render` (returns inline PNG when `rsvg-convert` is installed), and `hwdiagram_import`:

```json
{
  "mcpServers": {
    "hwdiagram": {
      "command": "npx",
      "args": ["hwdiagram", "mcp"]
    }
  }
}
```

For LLM prompting guidance and few-shot examples, see [prompts/agent-prompt.md](prompts/agent-prompt.md).

## Development

```sh
npm test
npm run validate:examples
npm run typecheck
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the module map and layout invariants, [docs/preflight.md](docs/preflight.md) for CI checks, and [docs/releasing.md](docs/releasing.md) for the release process.

## License

[MIT](LICENSE)
