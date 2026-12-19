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
  const t = types(), side = (p) => ['W', 'E', 'N', 'S'].filter((s) => p[s].length).map((s) => `${s}:${p[s].join(',')}`).join(' ') || 'ports:';
  const rows = t.types.map((x) => {
    const o = Object.entries(x.options).map(([k, v]) => `${k}:${v}`).join(' ');
    return `- ${x.name} [${side(x.ports)}]${o ? ` ${o}` : ''}: ${x.doc}`;
  });
  return [
    'hwdiagram: YAML -> SVG (datapath:ELK, FSM:dot/circular/grid/ELK, timing, bitfield).',
    'keys: title, caption, notes, mode(datapath|fsm|timing|bitfield), inputs, outputs, blocks, nets, layout, groups, theme, types, clock, modules (+ below).',
    'io: {name: w|{width,label,side}} (W/E/N/S). net: "a->b[,c] [:w [lbl]] [{dashed,bidir,thick,color=<c>}]"; slices a[7:0]; \\n wraps.',
    'block: label, ports, fill, stroke, dash, size:[w,h], layer:first|last|0..1000, invert/clocks/nc:[ports], notes.',
    'fsm: states {name: null|"lbl"|{label,outputs,initial,accepting,shape:ellipse|circle|rounded|rect,fill,stroke,dash,layer}}, transitions ["a->b [:lbl] [{style}]"] (style adds pos=0..1,side=left|right|on,rotate=auto|deg,dx,dy,bend=deg,loop=top|right|...|top-left); metrics.transitionLabels.',
    'timing: time {unit,duration,grid,bands,lines,ticks}, signals {name:{freq|period,phase,duty,init,clock,edge,start,bits|seq|at}}, markers, spans(fill), arrows, groups.',
    'bitfield: bits, lanes, msbFirst, order, legend, fields:[{bits:"hi:lo"|w,name,access,reset,desc,reserved,type,fill,rotate}] | registers:[{name,offset,bits,fields}].',
    'layout: {direction:right|down|left|up, density:compact|normal|wide, placement:straight|compact, engine:auto|grid|dot|circular|elk, spacing, hops, alignLabels, elk:{k:v}}.',
    'groups: {name:{label,members,groups,shape,fill,stroke,dash,layer}}. ports: {W/E/N/S:[a,a:8,{name,width}]}. clock: implicit|<name>.',
    'block types:', ...rows,
    `shapes: ${t.shapes.join(', ')}`,
    `theme: ${t.theme.presets.join('|')} or {preset,${Object.keys(t.theme.keys).join(',')}}`,
    'types: {name:{extends:<type>}}. modules: {name:{inputs,outputs,blocks,nets,types,groups}} (expand:true).',
    'ex: {inputs:{a:8}, outputs:{y:8}, blocks:{r:{type:reg}}, nets:["a->r.d:8","r.q->y:8"]}',
  ].join('\n');
}
