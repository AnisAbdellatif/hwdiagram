# Architecture

`hwdiagram` is a zero-build Node ESM package (Node >= 22) that turns a small YAML/object diagram spec into SVG (and optionally PNG/PDF via `rsvg-convert`).

## Data Flow

```text
Yosys JSON   ──► yosys.mjs    ──┐
VCD waveform ──► vcd.mjs      ──┼──► spec.mjs ◄──► modules.mjs (validate & expand)
WaveDrom     ──► wavedrom.mjs ──┘       │
                                        ▼  Model (datapath | fsm | timing | bitfield)
                                   layout.mjs ──► ELK (datapath, FSM engine: elk)
                                        │     ├──► dot.mjs ──► @hpcc-js/wasm-graphviz (FSM default)
                                        │     ├──► grid.mjs (FSM engine: grid)
                                        │     ├──► timing-layout.mjs (timing deterministic timeline)
                                        │     └──► bitfield.mjs (register/bitfield layout)
                                        ▼  LayoutGraph (flat children, groups, edges, selfLoops)
                                   render.mjs ──► fsm.mjs / fsmlabels.mjs (mode === 'fsm')
                                        │     ├──► timing-render.mjs (mode === 'timing')
                                        │     ├──► bitfield.mjs (mode === 'bitfield')
                                        │     └──► svg.mjs ──► debug.mjs (optional --debug overlay)
                                        ▼  SVG string + info { labels, dropped, canvas, audit, viewBox, clipChecks }
                                   metrics.mjs (optional; skipped when opts.metrics === false)
                                        │        └─► auditGeometry() -> metrics.issues
                                        ▼  optional PNG/PDF
                                   convert.mjs ──► rsvg-convert (stdin -> Buffer)
```

Independent passes:
- `format.mjs`: mutates the `yaml` Document AST in place (preserves comments/anchors) for canonical formatting and `--fix` repairs.
- `reference.mjs` / `schema.mjs`: derive `describe()`, `types()`, and the Draft 2020-12 JSON Schema directly from `registry.mjs`, `grammar.mjs`, `themes.mjs`, and `measure.mjs`.

Entry points:
- `index.mjs` -> public library barrel (`api.mjs`, `spec.mjs`, `render.mjs`, `reference.mjs`, `schema.mjs`, `registry.mjs`, `themes.mjs`, `yosys.mjs`, `vcd.mjs`, `wavedrom.mjs`).
- `cli.mjs` (invoked by `bin/hwdiagram.mjs`) -> CLI commands (`init`, `validate`, `audit`, `fmt`, `render`, `watch`, `inspect`, `import`, `types`, `schema`, `describe`, `mcp`), batching, atomic file writes, `--crop`, `--id-prefix`, `--stable-ids`.
- `mcp.mjs` -> stdio JSON-RPC 2.0 MCP server (8 tools, cancellation, backpressure-aware writes, compact `summary` and `crop` on `hwdiagram_render`).

## Module Map

| Module | Role | Direct `src/` imports |
|---|---|---|
| `grammar.mjs` | Single source of spec keys, enums, side aliases, `CLOCKED`, `okWidth`/`okLayer`/`badName`, Levenshtein `closest`. Leaf module. | *(none)* |
| `measure.mjs` | `DEFAULT_THEME`, per-glyph ASCII + wide/non-ASCII `measure()` and unpadded `advanceWidth()`, `fonts()`, `bands()`, `scaleOf()`/`validScale()`. | `grammar` |
| `themes.mjs` | Named theme presets (`light`, `dark`, `mono`, `print`, `blueprint`). | `measure` |
| `registry.mjs` | Block-type definitions (`REGISTRY`, `SHAPES`, `TYPES`): options, ports, dirs, fixed widths, `widthGroups`, sizing, SVG drawing (passes bubble metadata to `c.anchor`), docs. | `grammar`, `measure` |
| `spec.mjs` | YAML parsing, validation, theme/layout/group resolution, width inference worklist, bit-range multi-driver checking, diagnostics. | `grammar`, `measure`, `registry`, `themes`, `modules`, `timing`, `bitfield` |
| `modules.mjs` | Standalone module validation (DAG/depth/summaries), private module types, module groups, bounded expansion (`expand: true`) with slice composition. | `grammar`, `registry`, `spec` |
| `layout.mjs` | Builds ELK hierarchical graphs (datapath + FSM `engine: elk`, explicit `edgeNodeBetweenLayers`/`edgeEdgeBetweenLayers`/`nodeSelfLoop` spacing), resolves layer pins/partitions/I/O reversals, flattens coordinates, dispatches `dot`/`grid`/`timing`/`bitfield`. | `measure`, `registry`, `dot`, `grid`, `timing`, `bitfield` |
| `dot.mjs` | Builds Graphviz DOT for FSMs (synthetic ids, measured HTML-table label boxes, rank/stage constraints, clusters), parses JSON output into `LayoutGraph`. | `measure` |
| `grid.mjs` | Deterministic grid layout engine for FSMs (`layout.engine: grid`). | `measure` |
| `metrics.mjs` | Sweep-line `edgeCrossings`, `bendCount`, `backwardEdges`, `labelCollisions`, `sampleCurve`, post-anchor `auditGeometry()` (`metrics.issues`), shared `overlap`/`blockBoxes`. Leaf module. | *(none)* |
| `debug.mjs` | Optional `--debug` SVG overlay (group/node/label boxes, raw port pins, adjusted bubble anchors, tight arrowhead exclusion boxes, ELK bend points, dot control polygons, red issue highlights & pins). | `metrics` |
| `svg.mjs` | Shared SVG context (`esc`, `num`, `S`, `idOf`, `text` with explicit `<line class="hwdiagram-overline">`, `el`, `marker`, `groups`, `finish` with `viewBox`/`cropBox` and `idPrefix`). | `measure`, `debug` |
| `fsm.mjs` | Draws FSM states, initial arrows, accepting rings, Moore dividers, transitions (ELK polylines or dot Beziers), self-loops; records `info.auditFsm`. | `measure`, `svg`, `metrics`, `fsmlabels` |
| `fsmlabels.mjs` | FSM transition label geometry, oriented bounding boxes, placement cost, and per-label overlap report. | `measure` |
| `render.mjs` | Datapath renderer: dispatches FSM/timing/bitfield, draws I/Os/blocks/wires/junctions/hop-overs, places slice and bus labels on a spatial grid, records `info.audit`. | `measure`, `registry`, `fsm`, `timing`, `bitfield`, `svg` |
| `timing.mjs` | Facade re-exporting `timing-parse.mjs`, `timing-layout.mjs`, and `timing-render.mjs`. | `timing-parse`, `timing-layout`, `timing-render` |
| `timing-parse.mjs` | Timing diagram parser, time/freq parsing, clock segment expansion, and edge/marker/span/arrow validation. | `grammar`, `measure` |
| `timing-layout.mjs` | Deterministic timeline layout and lane packing for markers, spans, and arrows. | `measure`, `timing-parse` |
| `timing-render.mjs` | Timing SVG renderer (waveforms, bands, X regions, markers, spans, arrows, groups). | `measure`, `svg`, `timing-parse` |
| `bitfield.mjs` | Bitfield / register map parser, sequential/range layout, legend table, and SVG renderer (emits `info.clipChecks`). | `grammar`, `measure`, `svg` |
| `format.mjs` | AST-preserving YAML canonicalizer and unambiguous `--fix` engine (aliases, list inputs, object nets, `=>`, case typos, reversed slices, modules). | `grammar`, `registry` |
| `yosys.mjs` | Converts Yosys `write_json` netlists to validated hwdiagram spec objects. | `grammar`, `registry`, `modules` |
| `vcd.mjs` | Converts IEEE 1364 VCD waveform dumps to validated timing specs. | `grammar`, `timing` |
| `wavedrom.mjs` | Converts WaveDrom timing/bitfield JSON to validated hwdiagram specs. | `grammar`, `timing` |
| `convert.mjs` | Async `rsvg-convert` wrapper: pipes SVG on stdin with 60 s timeout and 256 MiB cap (`ConvertError`). Leaf module. | *(none)* |
| `reference.mjs` | Generates `types()` JSON and prompt-sized `describe()` text from the live registry. | `registry`, `themes`, `measure` |
| `schema.mjs` | Generates Draft 2020-12 JSON Schema (`schema/hwdiagram.schema.json`). | `grammar`, `registry`, `themes`, `measure` |
| `templates.mjs` | Starter YAML templates for `hwdiagram init`. Leaf module. | *(none)* |
| `api.mjs` | Public `render`, `validate`, `audit`, `inspect`, `layout`, `format`/`formatSpec`, plus internal `renderModel` (`crop` support), `validateWithFix`, `writeTo`. | `spec`, `format`, `measure` *(lazy: `layout`, `render`, `metrics`)* |
| `cli.mjs` | CLI argument validation, batching, atomic writes, `watch`, `audit`, `--crop`, `--id-prefix`, `--stable-ids`, error/exit-code mapping. | `api`, `convert`, `grammar`, `themes`, `spec`, `reference`, `schema`, `format`, `templates`, `measure`, `yosys`, `vcd`, `wavedrom` *(lazy: `mcp`)* |
| `mcp.mjs` | Stdio MCP server with schema-checked tool arguments, async render queue, `ping`/cancellation handling, `crop` and compact `summary`. | `api`, `convert`, `grammar`, `yosys`, `vcd`, `wavedrom`, `measure`, `format`, `reference`, `schema` |

## Load-Bearing Cross-Module Invariants

### 1. LayoutGraph geometry (`layout.mjs`, `dot.mjs`, `grid.mjs`, `render.mjs`, `fsm.mjs`, `metrics.mjs`, `debug.mjs`)
- **Top-left nodes & groups**: Both ELK (`flatten()` in `layout.mjs`) and Graphviz (`dot.mjs`) normalize nodes and groups to absolute top-left `{ x, y, width, height }` in Y-down SVG coordinates. `dot.mjs` flips Graphviz's Y-up origin (`H - y`) and converts node centres (`pos`) to top-left.
- **Cluster paint order**: `dot.mjs` sorts `groups` by descending area (`width * height`) so outer clusters render before inner ones; `layout.mjs` walks the ELK tree pre-order to achieve the same outer-first order. Empty groups (no descendant blocks/I/Os/states) are omitted before layout so they never paint floating labels.
- **Label coordinates (ELK top-left vs `dot` centre)**: ELK edge labels carry `{ x, y, width, height }` from top-left; `dot.mjs` emits `{ x: lp.x, y: lp.y, width: 0, height: 0 }` at the label centre. `fsm.mjs` draws at `(lb.x + lb.width / 2, lb.y + lb.height / 2 + f.bus * 0.35)`, which handles both without branching.
- **Bezier `curve` format (`3n + 1`)**: `dot.mjs` parses Graphviz's B-spline `pos` into `e.curve` with `3n + 1` points (`p0`, then triples `c1, c2, p_end`) plus optional `e.tip` for the final straight arrow segment. `fsm.mjs`, `debug.mjs`, and `metrics.mjs` (`sampleCurve()`) all assume this exact format.
- **`dot` label sizing**: `dot.mjs` passes empty HTML `<table width=... height=...>` labels sized by `measure()` so Graphviz reserves hwdiagram's measured box instead of its own font metrics. Dimensions above 65535 pt throw early (Graphviz silently drops larger tables), surfacing as `layout-failed`.

### 2. Post-anchor audit & explicit overlines (`registry.mjs`, `render.mjs`, `fsm.mjs`, `bitfield.mjs`, `svg.mjs`, `metrics.mjs`, `debug.mjs`)
- **Adjusted endpoints**: `registry.mjs` reports bubble offsets via `c.anchor(p, x, y, { bubble })`. `render.mjs` stores post-anchor `edges`, `anchors`, and tight directional arrowhead boxes in `info.audit` so `auditGeometry()` and `debugOverlay()` evaluate the exact drawn geometry.
- **Explicit overlines**: `svg.mjs` `text()` draws negated `/SIGNAL` identifiers with explicit `<line class="hwdiagram-overline">` elements using `advanceWidth()` (unpadded Helvetica/Liberation Sans metrics), never `text-decoration="overline"`.

### 3. ELK port IDs, edge reversals, and layer constraints (`layout.mjs`)
- **I/O port IDs (`name:io`)**: Every datapath I/O node uses port id `${name}:io` rather than `name`, because ELK ignores `elk.port.side` when a port shares its parent node's id.
- **Contra-flow and same-side I/O edges**: ELK rejects edges leaving `LAST` / entering `FIRST` nodes and edges between two `FIRST` or two `LAST` nodes. `layout.mjs` reverses edges touching contra-flow I/Os and splits same-side I/O-to-I/O edges through a temporary `,e<i>` midpoint node (straightening and re-joining after `elk.layout()`).
- **Safe layer pins**: When blocks are pinned `first`/`last`, I/Os move to `FIRST_SEPARATE`/`LAST_SEPARATE`. `graphOpts()` lifts layers onto enclosing groups (`first` > `last` > earliest stage) and drops pins ELK cannot honour (e.g. an edge between two `FIRST` nodes) so valid specs never fail layout.
- **Clearance around ports/self-loops**: `spacingOpts` explicitly sets `elk.layered.spacing.edgeEdgeBetweenLayers`, `elk.layered.spacing.edgeNodeBetweenLayers`, and `elk.spacing.nodeSelfLoop` (instead of ELK's `10px` default) so bends stay clear of bubbles and arrowheads.

### 4. `CLOCKED` vs `clk` auto-wiring (`grammar.mjs`, `registry.mjs`, `measure.mjs`, `spec.mjs`)
- `CLOCKED` (`reg`, `dff`, `counter`, `pipereg`, `dcfifo`) governs register fill (`theme.reg`), default clock triangles, and `init` header bands (`bands()`).
- Top-level `clock: <name>` auto-wires every block type whose registry entry declares a `clk` option (`reg`, `dff`, `counter`, `pipereg`, `ram`, `rom`, `fifo`). `ram`/`rom`/`fifo` are auto-wired by `clock:` yet keep `box` fill and no default clock triangle unless `clocks: [clk]` is set; `dcfifo` is in `CLOCKED` with `clocks: ['wclk', 'rclk']` and no `clk` option.
