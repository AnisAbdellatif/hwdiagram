// Language reference generated from the registry: structured (types) and compact text (describe).
import { REGISTRY, SHAPES } from './registry.mjs';
import { THEMES } from './themes.mjs';
import { DEFAULT_THEME } from './measure.mjs';

export function types() {
  return {
    types: Object.entries(REGISTRY).map(([name, t]) => {
      const raw = t.ports({}), ports = { W: [], E: [], N: [], S: [], ...raw }, dirs = t.dirs(raw);
      return { name, ports, portDirs: dirs, options: t.options, example: t.example, doc: t.doc };
    }),
    shapes: Object.keys(SHAPES),
    theme: { presets: Object.keys(THEMES), keys: DEFAULT_THEME },
  };
}

export function describe() {
  const t = types(), side = (p) => ['W', 'E', 'N', 'S'].filter((s) => p[s].length).map((s) => `${s}:${p[s].join(',')}`).join(' ') || 'none (set ports:)';
  const rows = t.types.map((x) => {
    const o = Object.entries(x.options).map(([k, v]) => `${k}:${v}`).join(' ');
    return `- ${x.name} [${side(x.ports)}]${o ? ` opts ${o}` : ''}: ${x.doc}`;
  });
  return [
    'hwdraw: YAML spec -> block diagram SVG. Ports sit on fixed sides (W in, E out by default); wires auto-route.',
    'top keys: title, inputs {name: width}, outputs {name: width}, blocks {name: {type, label?, ports?, fill?, stroke?, dash?, size?, layer?: first|last, <options>}}, nets [..], layout, groups, theme, types, clock.',
    'net: "from -> to[, to2] [: width [label]] [{dashed, bidir, thick, color=<colour>}]"; endpoint = input/output name or block.port; fan-out with commas; one driver per target; width >1 draws a bus; omitted widths are inferred. Slices: a[7:0], blk.q[3]. Labels support \\n.',
    'layout: {direction?: right|down|left|up, density?: compact|normal|wide, spacing?: px, elk?: {opt: str}}. groups: {name: {label?, members?: [names], groups?: [names], fill?, stroke?, dash?}}.',
    'ports: {W: [names], E: [...], N: [...], S: [...]} overrides default ports on any block; a port may carry a width: a:8 or {name: a, width: 8}.',
    "clock: implicit (hide reg clk ports) | <name> (1-bit input wired to every reg clk); clk/rst wires draw dashed.",
    'block types [default ports]:', ...rows,
    `shapes (box shape:): ${t.shapes.join(', ')}`,
    `theme: preset name (${t.theme.presets.join(', ')}) or {preset?, ${Object.keys(t.theme.keys).join(', ')}}`,
    'types: {name: {extends: <type>, shape, fill, ports, label, ...}} defines reusable user types.',
    'example: {inputs: {a: 8}, outputs: {y: 8}, blocks: {r: {type: reg, label: acc}}, nets: ["a -> r.d : 8", "r.q -> y : 8"]}',
  ].join('\n');
}
