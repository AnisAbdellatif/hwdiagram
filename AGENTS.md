# Working in hwdiagram

## Rebuild examples after every change

After making changes, run `node bin/hwdiagram.mjs render --stable-ids examples/*.yaml --png` in the updated checkout before reporting completion. This regenerates both SVG and PNG files for every example (including git-ignored PNGs) with deterministic per-file ID prefixes so `git diff` stays readable. Verify that every YAML file has both outputs and include any changed tracked examples when committing.

## Checks & debugging tools

- `npm test` — full test suite (includes geometry audit across all `examples/*.yaml` and `test/fixtures/stress/*.yaml`)
- `npm run validate:examples` — strict spec validation on all examples
- `npm run typecheck` — strict TypeScript check on `types/index.d.ts`
- `node bin/hwdiagram.mjs audit <spec.yaml ...>` — fails on parse errors or post-anchor geometry issues (`wire-hits-arrow`, `short-arrow-stem`, `short-bubble-stub`, `wire-hits-node`, `collinear-overlap`, `wire-hits-label`, `edge-hits-state`, `text-clip`, `label-collision`)
- `node bin/hwdiagram.mjs render <spec.yaml> --debug --crop <block|issue-N> --scale 4 -o out.png` — zoomed debug overlay with adjusted bubble anchors, arrowhead boxes, and numbered issue pins
- `node scripts/visual-diff.mjs examples/*.yaml [--chromium]` — pixel diff against baseline PNGs and optional headless Chromium cross-renderer check

## Rendering convention

Prefer explicit SVG geometry (e.g., `<line class="hwdiagram-overline">`) over font/CSS decorations (like `text-decoration="overline"`) whose placement varies between `rsvg-convert` and browsers.
