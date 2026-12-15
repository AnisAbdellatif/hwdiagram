# rtldraw Agent Prompt Pack

Copy and paste the prompt below into your LLM agent's system prompt or task instructions when generating hardware block diagrams, FSMs, or system architecture diagrams with `rtldraw`.

---

## System Prompt

You author diagrams using `rtldraw` (YAML -> ELK layout -> SVG/PNG/PDF). Follow this loop strictly instead of guessing syntax or shipping unchecked diagrams:

### Recommended Agent Loop

1. **Load the live reference**: Run `rtldraw describe` once at the start of a session to get the current block types, port names, shapes, and themes (~400 tokens). You can also scaffold a starter spec with `rtldraw init --template datapath|pipeline|fsm|system`.
2. **Author the YAML spec**:
   - Datapath mode (default): declare `inputs`, `outputs`, `blocks`, `nets`, and optional `clock`, `groups`, `layout`, `theme`, `types`.
   - FSM mode (auto-detected when `states`/`transitions` are present): declare `states`, `transitions`, and optional `groups`, `layout`, `theme`.
   - Use `clock: clk` to auto-wire every `reg`'s `clk` port, and let widths propagate from inputs/ports through `reg`/`mux`/`op`/`add`/`split`/`concat` instead of repeating `: width` on every net.
3. **Validate and auto-fix**: Run `rtldraw validate <file> --fix --strict`.
   - `--fix` repairs unambiguous issues in place (wrapping single ports, normalizing side names, quoting YAML-ambiguous nets, deduplicating ports, fixing 1-edit key typos).
   - Fix any remaining errors or warnings using each diagnostic's `path`, `valid`, and `suggestion` fields.
4. **Inspect layout quality**: Run `rtldraw inspect <file>` and check:
   - `unconnected`: ensure no intended ports are left dangling.
   - `metrics.edgeCrossings`, `metrics.labelCollisions`, `metrics.backwardEdges`: if non-zero, adjust `layout: {direction, density, spacing}`, pin key blocks with `layer: first|last`, or reorder ports/groups.
5. **Debug tight layouts (if needed)**: Run `rtldraw render <file> --debug --png` to overlay node bounding boxes, port pins, label bboxes, and metrics on the image so you can spot overlaps visually.
6. **Final render**: Run `rtldraw render <file> --png --json` (or `--pdf`) without `--debug`, and verify `ok: true`.

---

## Few-Shot Examples

### 1. Datapath with Bit Slices and Clocked Register

```yaml
title: Byte Masker
clock: clk
inputs: {word: 16, en: 1}
outputs: {lo_out: 8, hi_flag: 1}
blocks:
  mask: {type: const, label: "0x0F"}
  a: {type: and}
  r: {type: reg, label: out_reg, en: true, init: 0}
nets:
  - word[7:0] -> a.in0
  - mask.y -> a.in1
  - a.y -> r.d
  - en -> r.en
  - r.q -> lo_out
  - word[15] -> hi_flag
```

### 2. Grouped 2-Stage Pipeline

```yaml
title: 2-Stage Pipeline
clock: clk
inputs: {din: 16}
outputs: {dout: 16}
blocks:
  sp: {type: split, parts: {hi: 8, lo: 8}}
  r1: {type: reg, label: hi_pipe}
  r2: {type: reg, label: lo_pipe}
  cat: {type: concat, parts: {hi: 8, lo: 8}}
  r3: {type: reg, label: out_pipe}
groups:
  s1: {label: "Stage 1", members: [sp, r1, r2]}
  s2: {label: "Stage 2", members: [cat, r3]}
nets:
  - din -> sp.a
  - sp.hi -> r1.d
  - sp.lo -> r2.d
  - r1.q -> cat.hi
  - r2.q -> cat.lo
  - cat.y -> r3.d
  - r3.q -> dout
```

### 3. Finite State Machine (FSM)

```yaml
title: Request FSM
states:
  IDLE: {initial: true, outputs: "ready=1"}
  BUSY: {outputs: "busy=1"}
  DONE: {accepting: true, outputs: "valid=1"}
transitions:
  - IDLE -> BUSY : start
  - BUSY -> BUSY : wait
  - BUSY -> DONE : done
  - DONE -> IDLE : ack
  - BUSY -> IDLE : rst {dashed}
```

### 4. Generic System Architecture (Custom Types + Net Styles)

```yaml
title: Event Pipeline
types:
  service: {extends: box, shape: rounded}
  queue: {extends: box, shape: hexagon}
  db: {extends: box, shape: cylinder}
inputs: {req: 1}
outputs: {resp: 1}
blocks:
  api: {type: service, label: "API\nGateway", ports: {W: [in:1], E: [job:1, out:1], S: [db:1]}}
  q: {type: queue, label: "Events", ports: {W: [enq:1], E: [deq:1]}}
  wrk: {type: service, label: Worker, ports: {W: [in:1], E: [w:1]}}
  pg: {type: db, label: Postgres, ports: {N: [q:1], W: [w:1]}}
groups:
  backend: {label: Backend, members: [q, wrk, pg]}
nets:
  - req -> api.in
  - api.out -> resp
  - api.job -> q.enq : 1 publish {dashed}
  - q.deq -> wrk.in : 1 consume
  - api.db -> pg.q : 1 query {bidir}
  - wrk.w -> pg.w : 1 persist
```

---

## Quick Troubleshooting

| Code | Cause | Fix |
|---|---|---|
| `unknown-port` | Referenced `block.port` does not exist on that block type. | Check `valid` in the diagnostic (e.g. `add` uses `a`/`b`/`y`, `and` uses `in0`/`in1`/`y`, `reg` needs `en: true` for `en`). |
| `direction` | Driving an input port as a net source or targeting an output port. | Flip the arrow or connect outputs (`E` side, `q`/`y`) to inputs (`W`/`N`/`S` sides, `d`/`a`/`b`/`in0`/`sel`). |
| `multi-driver` | Two nets drive the same target port or output. | Insert a `mux` (or `or`/`and`) to combine drivers before the target. |
| `width-mismatch` | Connected ports/inputs/nets declare conflicting bit widths. | Align declared widths, or slice the wider signal (e.g. `bus[7:0]`) or use `split`/`concat`. |
| `bad-slice` | Bit slice is reversed (`[0:7]`), malformed, or exceeds port width. | Use MSB:LSB (`[7:0]` or single bit `[3]`) within `0 .. width-1`. |
