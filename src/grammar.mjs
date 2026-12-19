// Single source of the spec grammar shared by the parser (spec.mjs), formatter/fixer (format.mjs), modules and schema.
// Leaf module: imports nothing from src/, so any module may import it without cycles.

export const MODES = ['datapath', 'fsm', 'timing', 'bitfield'];
export const STATE_SHAPES = ['ellipse', 'circle', 'rounded', 'rect'];
export const GROUP_SHAPES = ['rect', 'ellipse', 'circle'];
// layer: also a stage index 0..MAX_LAYER on blocks, states and groups (checked by okLayer)
export const MAX_LAYER = 1000;
export const okLayer = (v) => LAYOUT.layer.includes(v) || (Number.isSafeInteger(v) && v >= 0 && v <= MAX_LAYER);
export const LAYOUT = { direction: ['right', 'down', 'left', 'up'], density: ['compact', 'normal', 'wide'], placement: ['straight', 'compact'], engine: ['auto', 'grid', 'dot', 'circular', 'elk'], hops: [true, false], alignLabels: [true, false], layer: ['first', 'last'] };
export const LAYOUT_KEYS = ['direction', 'spacing', 'density', 'placement', 'engine', 'elk', 'hops', 'alignLabels'];

// {style} on nets and transitions: flag words, color=, and (transitions only) label/arc overrides
export const STYLE_WORDS = ['dashed', 'bidir', 'thick'];
export const LABEL_SIDES = ['left', 'right', 'on'];
export const LOOP_SIDES = ['top', 'right', 'bottom', 'left', 'top-right', 'bottom-right', 'bottom-left', 'top-left'];
export const TRANSITION_STYLE_KEYS = ['pos', 'side', 'rotate', 'dx', 'dy', 'bend', 'loop'];
export const TRANSITION_STYLES = ['pos=<0..1>', 'side=left|right|on', 'rotate=auto|<deg>', 'dx=<px>', 'dy=<px>', 'bend=<deg>', `loop=${LOOP_SIDES.join('|')}`];
/** a {style} item: after ': label', braces holding none of these are label text (a Verilog concatenation like {hdr, data}) */
const STYLE_KEY = new RegExp(`^(colou?r|${TRANSITION_STYLE_KEYS.join('|')})\\s*=`);
export const isStyleItem = (it) => STYLE_WORDS.includes(it) || STYLE_KEY.test(it);

// allowed on every block / type def (type defs use `extends` instead of `type`)
// invert: active-low ports drawn with a bubble; clocks: ports drawn and routed as clocks; nc: ports intentionally left unconnected
// notes: free text kept in the model (not drawn)
export const COMMON_KEYS = ['type', 'label', 'ports', 'fill', 'stroke', 'dash', 'size', 'layer', 'invert', 'clocks', 'nc', 'notes'];
export const PORT_LIST_KEYS = ['invert', 'clocks', 'nc'];
export const TYPE_COMMON_KEYS = ['extends', ...COMMON_KEYS.slice(1)];
export const TOP_KEYS = ['title', 'caption', 'notes', 'mode', 'inputs', 'outputs', 'blocks', 'nets', 'states', 'transitions', 'time', 'signals', 'markers', 'spans', 'arrows', 'bits', 'lanes', 'msbFirst', 'order', 'bitWidth', 'legend', 'fields', 'registers', 'theme', 'types', 'clock', 'layout', 'groups', 'modules'];
// canonical key order used by `fmt`
export const TOP_ORDER = ['title', 'caption', 'notes', 'mode', 'theme', 'clock', 'layout', 'types', 'modules', 'inputs', 'outputs', 'blocks', 'nets', 'states', 'transitions', 'time', 'signals', 'markers', 'spans', 'arrows', 'bits', 'lanes', 'msbFirst', 'order', 'bitWidth', 'legend', 'fields', 'registers', 'groups'];
export const DATAPATH_KEYS = ['inputs', 'outputs', 'blocks', 'nets', 'types', 'clock', 'modules'];
export const FSM_KEYS = ['states', 'transitions'];
export const TIMING_KEYS = ['time', 'signals', 'markers', 'spans', 'arrows'];
export const BITFIELD_KEYS = ['bits', 'lanes', 'msbFirst', 'order', 'bitWidth', 'legend', 'fields', 'registers'];
export const REGISTER_KEYS = ['name', 'label', 'offset', 'bits', 'lanes', 'msbFirst', 'order', 'fields'];
export const FIELD_KEYS = ['name', 'label', 'bits', 'width', 'range', 'access', 'reset', 'attr', 'desc', 'reserved', 'type', 'fill', 'stroke', 'dash', 'rotate'];
export const TIME_KEYS = ['unit', 'start', 'duration', 'grid', 'bands', 'lines', 'ticks', 'width'];
export const SIGNAL_KEYS = ['label', 'sub', 'freq', 'period', 'phase', 'duty', 'invert', 'init', 'clock', 'edge', 'start', 'bits', 'seq', 'end', 'at', 'fill', 'stroke'];
export const MARKER_KEYS = ['at', 'label', 'pos', 'from', 'to', 'color', 'dash'];
export const SPAN_KEYS = ['from', 'to', 'label', 'pos', 'color', 'fill'];
export const ARROW_KEYS = ['from', 'to', 'label', 'color', 'dash'];
export const TIME_UNITS = ['ps', 'ns', 'us', 'ms', 's'];
export const STATE_KEYS = ['label', 'outputs', 'initial', 'accepting', 'shape', 'fill', 'stroke', 'dash', 'layer'];
export const GROUP_KEYS = ['label', 'members', 'groups', 'shape', 'fill', 'stroke', 'dash', 'layer'];
export const IO_KEYS = ['width', 'label', 'side'];   // object form of an inputs:/outputs: entry
export const MODULE_KEYS = ['inputs', 'outputs', 'blocks', 'nets', 'types', 'groups'];
export const NET_STYLES = ['dashed', 'bidir', 'thick', 'color=<colour>'];

export const SIDES = ['W', 'E', 'N', 'S'];
// lower-cased spelling -> canonical side; in/out follow the default datapath flow (inputs west, outputs east)
export const SIDE_ALIAS = { w: 'W', west: 'W', left: 'W', in: 'W', e: 'E', east: 'E', right: 'E', out: 'E', n: 'N', north: 'N', top: 'N', s: 'S', south: 'S', bottom: 'S' };
export const sideOf = (s) => { const k = typeof s === 'string' ? s.trim().toLowerCase() : ''; return Object.hasOwn(SIDE_ALIAS, k) ? SIDE_ALIAS[k] : undefined; };

// block types drawn with a clock triangle and auto-wired by `clock:`
export const CLOCKED = new Set(['reg', 'dff', 'counter', 'pipereg', 'dcfifo']);

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const okWidth = (w) => Number.isSafeInteger(w) && w > 0;
// characters XML 1.0 forbids (an SVG containing them does not load)
export const XML_BAD = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/;
export const badName = (s) => !s || /[\s\x00-\x1F.,:[\]\\]|->/.test(s) || XML_BAD.test(s) || Object.hasOwn(Object.prototype, s);
export const BAD_NAME_HINT = "no whitespace, '.', ',', ':', '[', ']', '\\', '->' or Object.prototype names like 'constructor'";

export const lev = (a, b) => {
  let p = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = c;
  }
  return p[b.length];
};
const MAX_CLOSEST_LEN = 128;
function levBounded(a, b, maxD, budget) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > maxD) return maxD + 1;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= Math.min(n, maxD); j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    const lo = Math.max(1, i - maxD);
    const hi = Math.min(n, i + maxD);
    if (budget && (budget.rem -= (hi - lo + 1)) <= 0) return maxD + 1;
    curr[0] = i;
    if (lo > 1) curr[lo - 1] = maxD + 1;
    let rowMin = lo === 1 ? i : maxD + 1;
    for (let j = lo; j <= hi; j++) {
      const above = j <= i - 1 + maxD ? prev[j] + 1 : maxD + 1;
      const left = curr[j - 1] + 1;
      const diag = prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1);
      const v = above < left ? (above < diag ? above : diag) : (left < diag ? left : diag);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxD) return maxD + 1;
    const tmp = prev; prev = curr; curr = tmp;
  }
  return prev[n];
}
/** closest candidate within distance 2 (and not a total rewrite), else undefined */
export const closest = (s, list, budget) => {
  if (budget && budget.rem <= 0) return undefined;
  const rawS = String(s);
  if (!rawS || rawS.length > MAX_CLOSEST_LEN) return undefined;
  s = rawS.toLowerCase();
  if (s.length > MAX_CLOSEST_LEN) return undefined;
  let best, bd = 3;
  for (const v of list) {
    if (budget && --budget.rem <= 0) return best;
    const rawV = String(v);
    if (rawV.length > MAX_CLOSEST_LEN) continue;
    const vl = rawV.toLowerCase();
    if (vl.length > MAX_CLOSEST_LEN || Math.abs(s.length - vl.length) >= bd) continue;
    const d = levBounded(s, vl, bd - 1, budget);
    if (d < bd && d < s.length) { bd = d; best = v; if (bd === 0) break; }
  }
  return best;
};
const MAX_PATH_SEG = 64;
const MAX_PATH_LEN = 256;
export const fmtPath = (p) => {
  const s = p.map((k, i) => {
    if (typeof k === 'number') return `[${k}]`;
    const seg = String(k);
    const short = seg.length > MAX_PATH_SEG ? `${seg.slice(0, MAX_PATH_SEG - 3)}...` : seg;
    return i ? `.${short}` : short;
  }).join('');
  return s.length > MAX_PATH_LEN ? `${s.slice(0, MAX_PATH_LEN - 3)}...` : s;
};

/** Single-pass O(N) split on commas outside parentheses (e.g. keeps rgb(1, 2, 3) intact without regex lookahead). */
export function splitTopLevelCommas(body) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    else if (ch === ',' && depth === 0) {
      out.push(body.slice(start, i));
      start = i + 1;
    }
  }
  out.push(body.slice(start));
  return out;
}
