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
    'rtldraw: YAML -> SVG (datapath or FSM). Datapath ports sit on fixed sides (W in, E out); wires auto-route.',
    'keys: title, mode? (datapath|fsm), inputs, outputs, blocks, nets, states, transitions, layout, groups, theme, types, clock, modules.',
    'net: "from -> to[, to2] [: width [label]] [{dashed, bidir, thick, color=<c>}]"; slices: a[7:0], blk.q[3]; \\n breaks lines.',
    'fsm (auto on states/transitions): states {name: null|"lbl"|{label?, outputs?, initial?, accepting?, shape?: ellipse|circle|rounded|rect, fill?, stroke?, dash?, layer?}}, transitions ["from -> to [: lbl] [{style}]"]; self-loops & groups supported.',
    'layout: {direction?: right|down|left|up, density?: compact|normal|wide, placement?: straight|compact, spacing?: px, elk?: {opt: str}}. groups: {name: {label?, members?, groups?, fill?, stroke?, dash?}}.',
    'ports: {W/E/N/S: [names]} overrides block ports (width: a:8 or {name, width}). clock: implicit | <name> (wires reg clk; clk/rst dashed).',
    'block types [default ports]:', ...rows,
    `shapes (box): ${t.shapes.join(', ')}`,
    `theme: preset (${t.theme.presets.join(', ')}) or {preset?, ${Object.keys(t.theme.keys).join(', ')}}`,
    'types: {name: {extends: <type>, ...}} defines user types.',
    'modules: {name: {inputs, outputs, blocks, nets, types?}} sub-circuits; block {type: <module>} draws a box (W inputs, E outputs); expand: true inlines it as blocks inst/blk in group inst.',
    'ex: {inputs: {a: 8}, outputs: {y: 8}, blocks: {r: {type: reg, label: acc}}, nets: ["a -> r.d : 8", "r.q -> y : 8"]}',
  ].join('\n');
}
