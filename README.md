# hwdraw

Lecture-slide style block diagrams (datapaths, small architectures) from a short YAML spec.
Ports sit on fixed block sides, wires are orthogonal (auto-routed with [ELK](https://github.com/kieler/elkjs)), buses are one thick wire with a width label.
Output: SVG (PDF/PNG via `rsvg-convert`). Designed to be written by humans or LLMs.

```
npm install
node bin/hwdraw.mjs validate examples/gain_control.yaml   # JSON {ok, errors[]}, exit 1 on errors
node bin/hwdraw.mjs render   examples/gain_control.yaml -o out.svg [--png] [--pdf] [--json] [--strict]
npm test
```

## Spec

```yaml
title: my_design
inputs:  {a: 16, en: 1}          # name: width
outputs: {y: 16}
blocks:
  s2p: {type: box, label: ser→par, ports: {W: [a], E: [data], S: [valid]}}
  m:   {type: mul}                # box reg mux op const add sub mul cmp and or xor not
  r:   {type: reg, label: acc, en: true}
nets:                             # from -> to[, to2] [: width [label]]
  - a -> s2p.a : 16
  - s2p.data -> m.a, r.d : 16
```

Default ports: gates/mux `in0..` (W) and `y` (E); arithmetic `a`,`b`,`y`; reg `d`,`q` (+`en`); op `a`,`y`. Box ports come from `ports:` (W/E/N/S).
`theme:` overrides colours/font. Errors name the problem and list valid ports/blocks, so an LLM can self-correct from `validate` output.

Not yet: timing diagrams (use WaveDrom), FSMs, Typst renderer.
