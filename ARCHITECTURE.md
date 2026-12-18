# Architecture

`hwdiagram` is a zero-build Node ESM package (Node >= 20) that turns a small YAML/object diagram spec into SVG (and optionally PNG/PDF via `rsvg-convert`).

## Data Flow

```text
Yosys JSON ──► yosys.mjs ──┐
                           ▼
YAML / object ──► spec.mjs ◄──► modules.mjs (validate & expand)
                     │
                     ▼  Model (datapath | fsm | timing)
                layout.mjs ──► ELK (datapath, FSM engine: elk)
                     │     ├──► dot.mjs ──► @hpcc-js/wasm-graphviz (FSM default)
                     │     └──► timing.mjs (timing deterministic timeline)
                     ▼  LayoutGraph (flat children, groups, edges, selfLoops)
                render.mjs ──► fsm.mjs (when mode === 'fsm')
                     │     ├──► timing.mjs (when mode === 'timing')
                     │     └──► svg.mjs ──► debug.mjs (optional --debug overlay)
                     ▼  SVG string + info { labels, dropped, canvas }
                metrics.mjs (optional; skipped when opts.metrics === false)
                     │
                     ▼  optional PNG/PDF
                convert.mjs ──► rsvg-convert (stdin -> Buffer)
```

Independent passes:
- `format.mjs`: mutates the `yaml` Document AST in place (preserves comments/anchors) for canonical formatting and `--fix` repairs.
- `reference.mjs` / `schema.mjs`: derive `describe()`, `types()`, and the Draft 2020-12 JSON Schema directly from `registry.mjs`, `grammar.mjs`, `themes.mjs`, and `measure.mjs`.

Entry points:
- `index.mjs` -> public library barrel (`api.mjs`, `spec.mjs`, `render.mjs`, `reference.mjs`, `schema.mjs`, `registry.mjs`, `themes.mjs`, `yosys.mjs`).
- `cli.mjs` (invoked by `bin/hwdiagram.mjs`) -> CLI commands, batching, atomic file writes, `watch`, lazy-loads `mcp.mjs`.
- `mcp.mjs` -> stdio JSON-RPC 2.0 MCP server (8 tools, cancellation, backpressure-aware writes).

## Module Map

| Module | Role | Direct `src/` imports |
|---|---|---|
| `grammar.mjs` | Single source of spec keys, enums, side aliases, `CLOCKED`, `okWidth`/`okLayer`/`badName`, Levenshtein `closest`. Leaf module. | *(none)* |
| `measure.mjs` | `DEFAULT_THEME`, per-glyph ASCII + wide/non-ASCII text measurement, `fonts()`, `bands()`, `scaleOf()`/`validScale()`. | `grammar` |
| `themes.mjs` | Named theme presets (`light`, `dark`, `mono`, `print`, `blueprint`). | `measure` |
| `registry.mjs` | Block-type definitions (`REGISTRY`, `SHAPES`, `TYPES`): options, ports, dirs, fixed widths, `widthGroups`, sizing, SVG drawing, docs. | `grammar`, `measure` |
| `spec.mjs` | YAML parsing, validation, theme/layout/group resolution, width inference worklist, bit-range multi-driver checking, diagnostics. | `grammar`, `measure`, `registry`, `themes`, `modules` |
| `modules.mjs` | Standalone module validation (DAG/depth/summaries), private module types, module groups, bounded expansion (`expand: true`) with slice composition. | `grammar`, `registry`, `spec` |
| `layout.mjs` | Builds ELK hierarchical graphs (datapath + FSM `engine: elk`), resolves layer pins/partitions/I/O reversals, flattens coordinates, dispatches `dot`. | `measure`, `registry`, `dot` |
| `dot.mjs` | Builds Graphviz DOT for FSMs (synthetic ids, measured HTML-table label boxes, rank/stage constraints, clusters), parses JSON output into `LayoutGraph`. | `measure` |
| `metrics.mjs` | Sweep-line `edgeCrossings`, `bendCount`, `backwardEdges`, `labelCollisions`, `sampleCurve`, shared `overlap`/`blockBoxes`. Leaf module. | *(none)* |
| `debug.mjs` | Optional `--debug` SVG overlay (group/node/label boxes, port pins, ELK bend points, dot control polygons & label anchors). | `metrics` |
| `svg.mjs` | Shared SVG context (`esc`, `num`, `S`, `idOf`, `text`, `el`, `marker`, `groups`, `finish` with content-hash `idPrefix`). | `measure`, `debug` |
| `fsm.mjs` | Draws FSM states, initial arrows, accepting rings, Moore dividers, transitions (ELK polylines or dot Beziers), self-loops. | `measure`, `svg` |
| `render.mjs` | Datapath renderer: dispatches FSM to `fsm.mjs` and timing to `timing.mjs`, draws I/Os/blocks/wires/junctions/hop-overs, places slice and bus labels on a spatial grid. | `measure`, `registry`, `fsm`, `timing`, `svg` |
| `timing.mjs` | Multi-rate timing diagram parser, clock/edge resolver, deterministic timeline layout, and waveform/marker/span/arrow SVG renderer. | `grammar`, `measure`, `svg` |
| `format.mjs` | AST-preserving YAML canonicalizer and unambiguous `--fix` engine (aliases, list inputs, object nets, `=>`, case typos, reversed slices, modules). | `grammar`, `registry` |
| `yosys.mjs` | Converts Yosys `write_json` netlists to validated hwdiagram spec objects (submodules, polarities, reset init, `inout` bidir, memory clocks). | `grammar`, `registry`, `modules` |
| `convert.mjs` | Async `rsvg-convert` wrapper: pipes SVG on stdin with 60 s timeout and 256 MiB cap (`ConvertError`). Leaf module. | *(none)* |
| `reference.mjs` | Generates `types()` JSON and prompt-sized `describe()` text from the live registry. | `registry`, `themes`, `measure` |
| `schema.mjs` | Generates Draft 2020-12 JSON Schema (`schema/hwdiagram.schema.json`). | `grammar`, `registry`, `themes`, `measure` |
| `templates.mjs` | Starter YAML templates for `hwdiagram init`. Leaf module. | *(none)* |
| `api.mjs` | Public `render`, `validate`, `inspect`, `layout`, `format`/`formatSpec`, plus internal `renderModel`, `validateWithFix`, `writeTo`. | `spec`, `format`, `measure` *(lazy: `layout`, `render`, `metrics`)* |
| `cli.mjs` | CLI argument validation, batching, atomic writes, `watch`, error/exit-code mapping. | `api`, `convert`, `grammar`, `themes`, `spec`, `reference`, `schema`, `format`, `templates`, `measure`, `yosys` *(lazy: `mcp`)* |
| `mcp.mjs` | Stdio MCP server with schema-checked tool arguments, async render queue, `ping`/cancellation handling. | `api`, `convert`, `grammar`, `yosys`, `measure`, `format`, `reference`, `schema` |

## Load-Bearing Cross-Module Invariants

### 1. LayoutGraph geometry (`layout.mjs`, `dot.mjs`, `render.mjs`, `fsm.mjs`, `metrics.mjs`, `debug.mjs`)
- **Top-left nodes & groups**: Both ELK (`flatten()` in `layout.mjs`) and Graphviz (`dot.mjs`) normalize nodes and groups to absolute top-left `{ x, y, width, height }` in Y-down SVG coordinates. `dot.mjs` flips Graphviz's Y-up origin (`H - y`) and converts node centres (`pos`) to top-left.
- **Cluster paint order**: `dot.mjs` sorts `groups` by descending area (`width * height`) so outer clusters render before inner ones; `layout.mjs` walks the ELK tree pre-order to achieve the same outer-first order. Empty groups (no descendant blocks/I/Os/states) are omitted before layout so they never paint floating labels.
- **Label coordinates (ELK top-left vs `dot` centre)**: ELK edge labels carry `{ x, y, width, height }` from top-left; `dot.mjs` emits `{ x: lp.x, y: lp.y, width: 0, height: 0 }` at the label centre. `fsm.mjs` draws at `(lb.x + lb.width / 2, lb.y + lb.height / 2 + f.bus * 0.35)`, which handles both without branching.
- **Bezier `curve` format (`3n + 1`)**: `dot.mjs` parses Graphviz's B-spline `pos` into `e.curve` with `3n + 1` points (`p0`, then triples `c1, c2, p_end`) plus optional `e.tip` for the final straight arrow segment. `fsm.mjs`, `debug.mjs`, and `metrics.mjs` (`sampleCurve()`) all assume this exact format.
- **`dot` label sizing**: `dot.mjs` passes empty HTML `<table width=... height=...>` labels sized by `measure()` so Graphviz reserves hwdiagram's measured box instead of its own font metrics. Dimensions above 65535 pt throw early (Graphviz silently drops larger tables), surfacing as `layout-failed`.

### 2. ELK port IDs, edge reversals, and layer constraints (`layout.mjs`)
- **I/O port IDs (`name:io`)**: Every datapath I/O node uses port id `${name}:io` rather than `name`, because ELK ignores `elk.port.side` when a port shares its parent node's id.
- **Contra-flow and same-side I/O edges**: ELK rejects edges leaving `LAST` / entering `FIRST` nodes and edges between two `FIRST` or two `LAST` nodes. `layout.mjs` reverses edges touching contra-flow I/Os and splits same-side I/O-to-I/O edges through a temporary `,e<i>` midpoint node (straightening and re-joining after `elk.layout()`).
- **Safe layer pins**: When blocks are pinned `first`/`last`, I/Os move to `FIRST_SEPARATE`/`LAST_SEPARATE`. `graphOpts()` lifts layers onto enclosing groups (`first` > `last` > earliest stage) and drops pins ELK cannot honour (e.g. an edge between two `FIRST` nodes) so valid specs never fail layout.

### 3. `CLOCKED` vs `clk` auto-wiring (`grammar.mjs`, `registry.mjs`, `measure.mjs`, `spec.mjs`)
- `CLOCKED` (`reg`, `dff`, `counter`, `pipereg`, `dcfifo`) governs register fill (`theme.reg`), default clock triangles, and `init` header bands (`bands()`).
- Top-level `clock: <name>` auto-wires every block type whose registry entry declares a `clk` option (`reg`, `dff`, `counter`, `pipereg`, `ram`, `rom`, `fifo`). `ram`/`rom`/`fifo` are auto-wired by `clock:` yet keep `box` fill and no default clock triangle unless `clocks: [clk]` is set; `dcfifo` is in `CLOCKED` with `clocks: ['wclk', 'rclk']` and no `clk` option.

### 4. `spec.mjs` ↔ `modules.mjs` cycle and internal parse options
- `spec.mjs` and `modules.mjs` form the only mutual import in `src/`. `expandModules()` calls `parse(specObj, { defaults, _skip, _nested: true })` to validate module bodies against lightweight interface summaries (memoized in `spec.mjs`'s `IFACES` `WeakMap` keyed by `_skip`) and to validate the root authored graph collapsed before removing expanded instances.
- Expanded block and group names contain `/` (`<inst>/<blk>`, `<inst>/<group>`), which `badName()` permits. `expandModules()` attaches `netOrigins` (mapping flattened net index -> authored `nets[i]`) and `_utypes` (preserving private module-local type names for `inspect()`).

### 5. SVG escaping and `idPrefix` (`svg.mjs`)
- `esc()` strips XML 1.0 illegal controls (including `\x01`) from all user strings. Generated element/marker/title IDs and `url(#...)` references embed `\x01` as a sentinel prefix, replaced once in `finish()` with either the encoded `opts.idPrefix` or a 96-bit FNV content digest `r<digest>-` so multiple SVGs inline safely in one HTML document.

### 6. Lazy loading and non-throwing API boundary (`api.mjs`, `spec.mjs`)
- `api.mjs` lazy-imports `layout.mjs`, `render.mjs`, and `metrics.mjs` so parse/validate/format callers and MCP startup avoid loading `elkjs` and `wasm-graphviz`.
- `parse()` catches unexpected exceptions as `internal` diagnostics; `render()` and `inspect()` return `layout-failed` / `bad-option` diagnostics instead of rejecting.

### 7. Documented `shortcut:` deferrals
Current intentional simplifications marked with `shortcut:` in `src/`:
- `src/cli.mjs`: `import` emits a relative `$schema` header only for destinations inside the `hwdiagram` package until a hosted schema URL exists.
- `src/layout.mjs`: Cross-flow I/O sides (`N`/`S` on left-to-right diagrams) only turn the port face; a group mixing `first` and `last` members pins `first`; intermediate integer stages inside a group rely on edge reversal rather than global pre-boxing ranks.
- `src/dot.mjs`: Reachability for grouped `first`/`last` states ignores which forward edge Graphviz reverses to break an unlayered cycle.
- `src/render.mjs`: Slice-tap pairing and hop-over intersection checks are pairwise (adequate for hand-sized diagrams; swap to `metrics.mjs`'s sweep if needed for huge specs).
- `src/metrics.mjs`: Curve crossings that fall exactly on a sampled Bezier vertex can be missed (increase `steps` if counts look low).
