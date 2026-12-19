# Changelog

All notable changes to `hwdiagram` will be documented in this file.

## Unreleased

- Added `audit(spec, options)` to the library and declared the `render` option `crop` in TypeScript.
- Timing bus labels that do not fit now produce a `dropped-label` issue. This adds a case to `LayoutIssue.code` and causes `audit`, `render --strict` and `watch --strict` to reject affected diagrams.
- FSM audits check full transition segments and count each label collision once, including parallel transitions.
- Register crops include names and offsets. Signal crops include the full waveform.

- Datapath block diagrams (ELK layout, width inference, bit slices, clock/reset auto-wiring, hierarchical `modules:`).
- Finite state machines (`dot` default curved layout or `elk`, Moore outputs, accepting rings, self-loops).
- Multi-rate timing diagrams (physical-time waveforms, clock/edge expressions, markers, spans, causal arrows).
- CLI (`init`, `validate`, `fmt`, `render`, `watch`, `inspect`, `import`, `types`, `schema`, `describe`, `mcp`), Yosys `write_json` importer, JS/TS library API, and stdio MCP server.
- Release pipeline and npm packaging metadata.
