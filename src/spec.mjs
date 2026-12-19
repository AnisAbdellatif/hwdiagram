// Parse + validate the YAML spec (text or pre-parsed object). Returns { model, errors, warnings }; diagnostics are objects an LLM can act on.
import YAML from 'yaml';
import { DEFAULT_THEME } from './measure.mjs';
import { REGISTRY, TYPES, SHAPES } from './registry.mjs';
import { THEMES } from './themes.mjs';
import { expandModules, expandedOwner, EXPANSION } from './modules.mjs';
import { COMMON_KEYS, TOP_KEYS, MODES, STATE_SHAPES, GROUP_SHAPES, STATE_KEYS, DATAPATH_KEYS, FSM_KEYS, TIMING_KEYS, BITFIELD_KEYS, LAYOUT, LAYOUT_KEYS, GROUP_KEYS, IO_KEYS, PORT_LIST_KEYS, MAX_LAYER, okLayer, NET_STYLES, SIDES, SIDE_ALIAS, sideOf, XML_BAD, isObj, okWidth, badName, BAD_NAME_HINT, closest, fmtPath as fmt, splitTopLevelCommas, STYLE_WORDS, isStyleItem, LABEL_SIDES, LOOP_SIDES, TRANSITION_STYLE_KEYS, TRANSITION_STYLES } from './grammar.mjs';
import { parseTiming } from './timing.mjs';
import { parseBitfield } from './bitfield.mjs';

export { TYPES };
export { MODES, STATE_SHAPES, GROUP_SHAPES, LAYOUT } from './grammar.mjs';
// Measured: compact (NETWORK_SIMPLEX) placement goes past ~1-2 s above ~60 nodes and up to 15 s at 120.
export const COMPACT_MAX_NODES = 60;
const nl = (s) => s.replace(/\\n/g, '\n');   // a literal backslash-n in a label is a line break too
const okDash = (v) => {
  if (typeof v === 'number') return v > 0 && Number.isFinite(v);
  const s = String(v);
  return s.length <= 128 && /^\d+(?:\.\d+)?(?:[ ,]+\d+(?:\.\d+)?)*$/.test(s);
};
// CSS colour syntax only: hex, a CSS named colour, or a colour function of 3-4 numeric arguments (no url() paints or markup)
const NAMED = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue '
  + 'chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki '
  + 'darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise '
  + 'darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod '
  + 'gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral '
  + 'lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey '
  + 'lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen '
  + 'mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive '
  + 'olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple '
  + 'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow '
  + 'springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent currentcolor none').split(' '));
const CSS_ARG = /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:%|deg|grad|rad|turn)?|none)$/;
const okColour = (v) => {
  if (typeof v !== 'string' || v.length > 128) return false;
  const s = v.trim().toLowerCase(), fn = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(([^()]*)\)$/.exec(s), args = fn?.[1].split(/[\s,/]+/).filter(Boolean);
  return /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(s) || NAMED.has(s) || (!!args && args.length >= 3 && args.length <= 4 && args.every((a) => CSS_ARG.test(a)));
};
const COLOUR = "a CSS colour like '#dbe9f7', 'red' or 'rgb(20, 40, 60)'";
const THEME_RANGE = { fontSize: [6, 72], wire: [0, 20], bus: [0, 20] };   // [min, max]; 0 means 'positive'
const MAX_SIZE = 4000;
const MAX_VALID = 40;   // longer `valid` name lists are left out of diagnostics (the suggestion stays)
const BUS = { split: 'a', concat: 'y' };   // the whole-bus port of split/concat
const noop = () => {};
const IFACES = new WeakMap();
// a collapsed module instance: W = module inputs, E = module outputs, with known directions
const iface = (m) => {
  const side = (defs) => Object.entries(isObj(defs) ? defs : {}).map(([k, v]) => { const w = isObj(v) ? v.width : v; return okWidth(w) ? `${k}:${w}` : k; });
  const W = side(m.inputs), E = side(m.outputs), name = (p) => p.split(':')[0];
  return { ports: { W, E }, dirs: Object.fromEntries([...W.map((p) => [name(p), 'in']), ...E.map((p) => [name(p), 'out'])]) };
};
const okParts = (v) => { const ws = Array.isArray(v) ? v : isObj(v) ? Object.values(v) : []; return ws.length > 0 && ws.length <= 64 && ws.every(okWidth) && !(isObj(v) && Object.keys(v).some(badName)); };
const LAYER_MSG = `layer must be first, last or a stage index 0..${MAX_LAYER}`;


const diag = (code, message, line = null, col = null) => ({ code, severity: 'error', message, path: '', line, col });

/** parse(spec, { defaults: { types, theme }, theme: presetName }): defaults merge under the spec (spec wins); `theme` forces a preset.
 *  Never throws: an unexpected failure on odd input becomes an `internal` error diagnostic. */
export function parse(input, opts) {
  try { return parseSpec(input, opts); }
  catch (e) { return { model: null, errors: [diag('internal', `hwdiagram could not process this spec: ${e?.message ?? e}`)], warnings: [] }; }
}

function parseSpec(input, { defaults = {}, theme: forcePreset, defaultsFile, _skip, _nested } = {}) {
  const nested = !!(_nested || _skip);   // a per-module validation inside an outer parse (internal)
  const diags = [];
  let doc = null, lc, root = input;
  if (typeof input === 'string') {
    lc = new YAML.LineCounter();
    doc = YAML.parseDocument(input, { lineCounter: lc });
    if (doc.errors.length) return { model: null, errors: doc.errors.map((e) => { const [l] = e.linePos ?? []; return diag('yaml', e.message, l?.line, l?.col); }), warnings: [] };
    try { root = doc.toJS({ maxAliasCount: 100 }) ?? {}; }
    catch (e) { return { model: null, errors: [diag('yaml', e.message)], warnings: [] }; }   // e.g. an alias bomb
  }
  const node = (a) => {
    if (!a.length) return doc.contents;
    const par = doc.getIn(a.slice(0, -1), true);
    return YAML.isMap(par) ? par.items.find((x) => x.key?.value === a.at(-1))?.key : doc.getIn(a, true);
  };
  const where = (p) => {
    if (doc) for (const a = [...p]; ; a.pop()) {
      const r = node(a)?.range;
      if (r) { const { line, col } = lc.linePos(r[0]); return { line, col }; }
      if (!a.length) break;
    }
    return { line: null, col: null };
  };
  // cfg: the diagnostic is about the config defaults, not the spec text: no spec location, and `file` when known
  let xm = null;   // set once modules are expanded: diagnostics then go to their owner (see modules.mjs)
  const MAX_DIAG_MSG = 300;
  const MAX_VALID_CHARS = 512;
  const MAX_SUGGESTION_LEN = 128;
  const fitValid = (list) => {
    if (!Array.isArray(list) || list.length > MAX_VALID) return undefined;
    let chars = 0;
    for (const item of list) {
      chars += String(item).length + 2;
      if (chars > MAX_VALID_CHARS) return undefined;
    }
    return list;
  };
  const add = (severity, cfg) => (code, message, path, extra = {}) => {
    if (xm && !cfg && !(path = expandedOwner(xm, code, path))) return;
    const ex = {};
    for (const k in extra) {
      let v = extra[k];
      if (v === undefined) continue;
      if (!nested) {
        if (k === 'valid') { v = fitValid(v); if (v === undefined) continue; }
        else if (k === 'suggestion' && typeof v === 'string' && v.length > MAX_SUGGESTION_LEN) continue;
        else if (k === 'driver' && typeof v === 'string' && v.length > MAX_SUGGESTION_LEN) v = `${v.slice(0, MAX_SUGGESTION_LEN - 3)}...`;
      }
      ex[k] = v;
    }
    const msg = !nested && typeof message === 'string' && message.length > MAX_DIAG_MSG
      ? `${message.slice(0, MAX_DIAG_MSG - 3)}...`
      : message;
    // nested (internal) parses keep the structured path for modules.mjs
    diags.push({ code, severity, message: msg, path: fmt(path), ...(cfg ? { line: null, col: null, ...(defaultsFile && { file: defaultsFile }) } : where(path)), ...ex, ...(nested && { _p: [...path] }) });
  };
  const err = add('error'), warn = add('warning'), cfgErr = add('error', true), cfgWarn = add('warning', true);
  const near = new WeakMap();   // list -> { map: Map(name -> closest), valid }
  const hintBudget = { rem: 250_000 };   // cumulative edit-distance work budget per parse
  const hint = (s, list) => {
    let entry = near.get(list);
    if (!entry) near.set(list, (entry = { map: new Map(), valid: fitValid(list) }));
    if (!entry.map.has(s)) entry.map.set(s, closest(s, list, hintBudget));
    return { valid: entry.valid, suggestion: entry.map.get(s) };
  };
  const fail = () => ({ model: null, errors: diags.filter((d) => d.severity === 'error'), warnings: [] });

  const scan = (v, path, seen, E) => {   // every user string may reach the SVG
    if (typeof v === 'string') { if (XML_BAD.test(v)) E('bad-char', `${fmt(path) || 'spec'}: control characters are not allowed (the SVG would not load)`, path); return; }
    if (v === null || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    for (const [k, x] of Object.entries(v)) scan(x, [...path, Array.isArray(v) ? Number(k) : k], seen, E);
  };
  if (!nested) {   // a nested module validation sees text the top-level parse already scanned
    scan(root, [], new Set(), err);
    scan({ types: defaults.types, theme: defaults.theme }, [], new Set(), cfgErr);
  }
  if (!isObj(root)) { err('bad-structure', 'the spec must be a mapping with inputs/outputs/blocks/nets or states/transitions', []); return fail(); }
  for (const k of Object.keys(root)) if (!TOP_KEYS.includes(k)) warn('unknown-key', `unknown top-level key '${k}'`, [k], { valid: TOP_KEYS, suggestion: closest(k, TOP_KEYS) });
  const section = (name, isType, what, dflt) => {
    const v = root[name];
    if (v === undefined) return dflt;
    if (!isType(v)) { err('bad-structure', `'${name}' must be ${what}`, [name]); return dflt; }
    return v;
  };
  let mode = root.states !== undefined || root.transitions !== undefined ? 'fsm'
    : TIMING_KEYS.some((k) => root[k] !== undefined) ? 'timing'
      : BITFIELD_KEYS.some((k) => root[k] !== undefined) ? 'bitfield' : 'datapath';
  if (root.mode !== undefined) {
    if (MODES.includes(root.mode)) mode = root.mode;
    else err('bad-option', `mode must be one of ${MODES.join(', ')}, got ${JSON.stringify(root.mode)}`, ['mode'], { valid: MODES, suggestion: closest(root.mode, MODES) });
  }
  if (mode === 'fsm') {
    for (const k of [...DATAPATH_KEYS, ...TIMING_KEYS, ...BITFIELD_KEYS]) if (root[k] !== undefined) err('mixed-mode', `'${k}' is not valid in fsm mode`, [k]);
  } else if (mode === 'timing') {
    for (const k of [...DATAPATH_KEYS, ...FSM_KEYS, ...BITFIELD_KEYS]) if (root[k] !== undefined) err('mixed-mode', `'${k}' is not valid in timing mode`, [k]);
  } else if (mode === 'bitfield') {
    for (const k of [...DATAPATH_KEYS, ...FSM_KEYS, ...TIMING_KEYS]) if (root[k] !== undefined) err('mixed-mode', `'${k}' is not valid in bitfield mode`, [k]);
  } else {
    for (const k of [...FSM_KEYS, ...TIMING_KEYS, ...BITFIELD_KEYS]) if (root[k] !== undefined) err('mixed-mode', `'${k}' is not valid in datapath mode`, [k]);
  }

  if (root.title != null && typeof root.title !== 'string' && !Number.isFinite(root.title)) err('bad-option', 'title must be a string', ['title']);
  if (root.caption != null && typeof root.caption !== 'string' && !Number.isFinite(root.caption)) err('bad-option', 'caption must be a string', ['caption']);
  if (root.notes != null && typeof root.notes !== 'string') err('bad-option', 'notes must be a string', ['notes']);
  const notes = typeof root.notes === 'string' ? { notes: root.notes } : {};
  const title = typeof root.title === 'string' ? nl(root.title) : Number.isFinite(root.title) ? String(root.title) : null;
  const caption = typeof root.caption === 'string' ? nl(root.caption) : Number.isFinite(root.caption) ? String(root.caption) : null;

  const asTheme = (v) => (typeof v === 'string' ? { preset: v } : isObj(v) ? v : {});
  const themeIn = section('theme', (v) => isObj(v) || typeof v === 'string', `a preset name (${Object.keys(THEMES).join(', ')}) or a mapping`, {});
  const cfgT = asTheme(defaults.theme), specT = asTheme(themeIn), THEME_KEYS = Object.keys(DEFAULT_THEME), PRESETS = Object.keys(THEMES);
  // spec wins: a preset the spec names (or the caller forces) starts from that preset, so config colours never mix into it
  const own = forcePreset !== undefined ? forcePreset : specT.preset, preset = own ?? cfgT.preset;
  if (preset !== undefined && !Object.hasOwn(THEMES, preset)) {
    (own === undefined ? cfgErr : err)('bad-theme', `unknown theme preset ${JSON.stringify(preset)}`, typeof root.theme === 'string' && forcePreset === undefined ? ['theme'] : ['theme', 'preset'], { valid: PRESETS, suggestion: closest(preset, PRESETS) });
  }
  let theme = {};
  for (const [T, E, W] of own !== undefined ? [[specT, err, warn]] : [[cfgT, cfgErr, cfgWarn], [specT, err, warn]]) for (const [k, v] of Object.entries(T)) {
    if (k === 'preset' || (T === cfgT && Object.hasOwn(specT, k))) continue;   // a config key the spec overrides is never used
    const tp = ['theme', k], d = Object.hasOwn(DEFAULT_THEME, k) ? DEFAULT_THEME[k] : undefined;
    if (d === undefined) { W('unknown-key', `unknown theme key '${k}'`, tp, { valid: ['preset', ...THEME_KEYS], suggestion: closest(k, ['preset', ...THEME_KEYS]) }); continue; }
    theme[k] = v;
    if (typeof d === 'number') {
      const [lo, hi] = THEME_RANGE[k] ?? [0, 1000];
      if (!(typeof v === 'number' && v > 0 && v >= lo && v <= hi)) E('bad-theme', `theme.${k} must be a number ${lo ? `from ${lo}` : 'above 0'} up to ${hi}, got ${JSON.stringify(v)}`, tp);
    }
    else if (k === 'font') { if (typeof v !== 'string' || !v.trim()) E('bad-theme', `theme.font must be a non-empty font-family string`, tp); }
    else if (!okColour(v)) E('bad-theme', `theme.${k} must be ${COLOUR}, got ${JSON.stringify(v)}`, tp);
  }
  if (Object.hasOwn(THEMES, preset ?? '')) theme = { ...THEMES[preset], ...theme };

  // shared helpers for trailing {style}, layout, and groups
  // transition-only overrides: label position/side/rotation/offset, arc bend, self-loop side
  const styleNum = (v, lo, hi) => { const n = /^[-+]?(\d+\.?\d*|\.\d+)$/.test(v ?? '') ? Number(v) : NaN; return n >= lo && n <= hi ? n : undefined; };
  const TR_STYLE = {
    pos: [(v) => styleNum(v, 0, 1), 'a number from 0 (at the source state) to 1 (at the target state)'],
    side: [(v) => (LABEL_SIDES.includes(v) ? v : undefined), `one of ${LABEL_SIDES.join(', ')} (seen along the arrow)`],
    rotate: [(v) => (v === 'auto' ? v : styleNum(v, -180, 180)), "'auto' (along the arrow) or degrees from -180 to 180 (0 = horizontal)"],
    dx: [(v) => styleNum(v, -1000, 1000), 'a shift in px from -1000 to 1000'],
    dy: [(v) => styleNum(v, -1000, 1000), 'a shift in px from -1000 to 1000'],
    bend: [(v) => styleNum(v, -80, 80), 'degrees from -80 to 80 (positive bends left of the arrow, 0 = straight)'],
    loop: [(v) => (LOOP_SIDES.includes(v) ? v : undefined), `one of ${LOOP_SIDES.join(', ')}`],
  };
  const parseStyle = (str, who, path, transition = false) => {
    let style = null;
    const line = String(str).replace(/\s*\{([^{}]*)\}\s*$/, (all, body, off, whole) => {
      const items = splitTopLevelCommas(body).map((x) => x.trim()).filter(Boolean);   // commas inside rgb(...) stay
      // after a ': label', braces without any style word are label text (a Verilog concatenation like {hdr, data})
      if (whole.slice(0, off).replace(/\[[^\]]*\]/g, '').includes(':') && !items.some(isStyleItem)) return all;
      style = {};
      const words = transition ? [...STYLE_WORDS, 'color', ...TRANSITION_STYLE_KEYS] : [...STYLE_WORDS, 'color'];
      for (const it of items) {
        const [k, v] = it.split('=').map((x) => x.trim());
        if (k === 'color' || k === 'colour') { if (okColour(v ?? '')) style.color = v; else err('bad-net-style', `${who}: color must be ${COLOUR}, e.g. color=#c00, got ${JSON.stringify(v ?? '')}`, path); }
        else if (v === undefined && STYLE_WORDS.includes(k)) style[k] = true;
        else if (transition && Object.hasOwn(TR_STYLE, k)) {
          const [check, want] = TR_STYLE[k], val = check(v);
          if (val === undefined) err('bad-net-style', `${who}: ${k} must be ${want}, got ${JSON.stringify(v ?? '')}`, path, k === 'side' || k === 'loop' ? { valid: k === 'side' ? LABEL_SIDES : LOOP_SIDES, suggestion: closest(v ?? '', k === 'side' ? LABEL_SIDES : LOOP_SIDES) } : {});
          else style[k] = val;
        }
        else err('bad-net-style', `${who}: unknown style '${it}'`, path, { valid: transition ? [...NET_STYLES, ...TRANSITION_STYLES] : NET_STYLES, suggestion: closest(k, words) });
      }
      return '';
    });
    return { line, style: style && Object.keys(style).length ? style : null };
  };
  const parseLayout = (nodeCount) => {
    if (mode === 'datapath' && isObj(root.layout)) {
      if (root.layout.engine !== undefined) warn('ignored-option', "layout.engine only applies to fsm mode; datapath diagrams are always laid out by ELK", ['layout', 'engine']);
      if (root.layout.alignLabels !== undefined) warn('ignored-option', "layout.alignLabels only applies to fsm mode", ['layout', 'alignLabels']);
    }
    const lay = section('layout', isObj, 'a mapping like {direction: right, spacing: 56, density: normal}', {}), out = {};
    for (const [k, v] of Object.entries(lay)) {
      const kp = ['layout', k];
      if (!LAYOUT_KEYS.includes(k)) warn('unknown-key', `unknown layout key '${k}'`, kp, { valid: LAYOUT_KEYS, suggestion: closest(k, LAYOUT_KEYS) });
      else if (LAYOUT[k]) { if (LAYOUT[k].includes(v)) out[k] = v; else err('bad-layout', `layout.${k} must be one of ${LAYOUT[k].join(', ')}, got ${JSON.stringify(v)}`, kp, { valid: LAYOUT[k], suggestion: closest(v, LAYOUT[k]) }); }
      else if (k === 'spacing') { if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1000) out.spacing = v; else err('bad-layout', `layout.spacing must be a positive number (px between layers), got ${JSON.stringify(v)}`, kp); }
      else if (!isObj(v)) err('bad-layout', 'layout.elk must be a mapping of ELK option -> string value', kp);
      else {
        out.elk = {};
        for (const [ek, ev] of Object.entries(v)) {
          if (typeof ev !== 'string' || !/^[\w.]+$/.test(ek)) err('bad-layout', `layout.elk.${ek}: ELK options are passed through as strings, e.g. 'elk.layered.spacing.nodeNodeBetweenLayers': '80'`, [...kp, ek]);
          else out.elk[ek.startsWith('elk.') || ek.startsWith('org.eclipse.elk.') ? ek : `elk.${ek}`] = ev;
        }
      }
    }
    const fsmEng = lay.engine ?? 'auto';
    if (mode === 'fsm') {
      if (lay.hops !== undefined) warn('ignored-option', 'layout.hops only applies to datapath mode', ['layout', 'hops']);
      if (fsmEng !== 'elk') {
        for (const k of ['placement', 'elk']) if (lay[k] !== undefined) warn('ignored-option', `layout.${k} only applies to the elk engine; this state machine uses ${fsmEng} (set layout.engine: elk to use it)`, ['layout', k]);
        if (fsmEng === 'circular' && lay.direction !== undefined) warn('ignored-option', 'layout.direction does not apply to the circular engine', ['layout', 'direction']);
      }
    }
    if (out.placement === 'compact' && nodeCount > COMPACT_MAX_NODES) {
      warn('slow-layout', `layout.placement 'compact' is slow above ${COMPACT_MAX_NODES} nodes (this diagram has ${nodeCount}); using 'straight'`, ['layout', 'placement'], { suggestion: 'straight' });
      out.placement = 'straight';
    }
    return out;
  };
  const parseGroups = (memberNames, rawNames, dupLabel, memberKind) => {
    const gdefs = section('groups', isObj, 'a mapping of name: {label, members: [names]}', {}), groups = Object.create(null), parent = new Map();
    const memberSet = new Set(memberNames), groupNames = Object.keys(gdefs), names = [...memberNames, ...groupNames];
    for (const [gn, g] of Object.entries(gdefs)) {
      const gp = ['groups', gn];
      const gd = gn.length > 48 ? `${gn.slice(0, 45)}...` : gn;
      if (badName(gn)) err('bad-name', `'${gd}' is not a valid group name (${BAD_NAME_HINT})`, gp);
      if (memberSet.has(gn) || Object.hasOwn(rawNames, gn)) err('duplicate', `group '${gd}' has the same name as a ${dupLabel}`, gp);
      if (!isObj(g)) { err('bad-structure', `group '${gd}' must be a mapping like {label: Control, members: [a, b]}`, gp); continue; }
      for (const k of Object.keys(g)) if (!GROUP_KEYS.includes(k)) warn('unknown-key', `group '${gd}': unknown key '${k}'`, [...gp, k], { valid: GROUP_KEYS, suggestion: closest(k, GROUP_KEYS) });
      if (g.label !== undefined && typeof g.label !== 'string') err('bad-option', `group '${gd}': label must be a string`, [...gp, 'label']);
      if (g.shape !== undefined && !GROUP_SHAPES.includes(g.shape)) err('bad-option', `group '${gd}': shape must be one of ${GROUP_SHAPES.join(', ')}, got ${JSON.stringify(g.shape)}`, [...gp, 'shape'], { valid: GROUP_SHAPES, suggestion: closest(g.shape, GROUP_SHAPES) });
      for (const k of ['fill', 'stroke']) if (g[k] !== undefined && !okColour(g[k])) err('bad-option', `group '${gd}': ${k} must be ${COLOUR}`, [...gp, k]);
      if (g.dash !== undefined && !okDash(g.dash)) err('bad-option', `group '${gd}': dash must be a positive number or a list like '4 2'`, [...gp, 'dash']);
      if (g.layer !== undefined && !okLayer(g.layer)) err('bad-layout', `group '${gd}': ${LAYER_MSG}`, [...gp, 'layer'], { valid: LAYOUT.layer, suggestion: closest(g.layer, LAYOUT.layer) });
      const members = [];
      for (const k of ['members', 'groups']) {
        if (g[k] === undefined) continue;
        if (!Array.isArray(g[k])) { err('bad-structure', `group '${gd}': ${k} must be a list of names`, [...gp, k]); continue; }
        g[k].forEach((m, j) => {
          const mp = [...gp, k, j];
          const ok = typeof m === 'string' && (k === 'groups' ? Object.hasOwn(gdefs, m) : memberSet.has(m) || Object.hasOwn(gdefs, m));
          if (!ok) { if (!(typeof m === 'string' && Object.hasOwn(rawNames, m))) err('unknown-member', `group '${gd}': ${JSON.stringify(typeof m === 'string' && m.length > 48 ? `${m.slice(0, 45)}...` : m)} is not a ${k === 'groups' ? 'group' : memberKind} name`, mp, hint(m, k === 'groups' ? groupNames : names)); return; }
          if (m === gn) { err('bad-group', `group '${gd}' cannot contain itself`, mp); return; }
          if (parent.has(m)) { if (parent.get(m) !== gn) err('member-in-two-groups', `'${m}' is a member of both '${parent.get(m)}' and '${gd}'`, mp); return; }
          parent.set(m, gn); members.push(m);
        });
      }
      groups[gn] = { name: gn, label: typeof g.label === 'string' ? nl(g.label) : gn, members, ...(GROUP_SHAPES.includes(g.shape) && { shape: g.shape }), ...Object.fromEntries(['fill', 'stroke', 'dash'].filter((k) => g[k] !== undefined).map((k) => [k, g[k]])), ...(okLayer(g.layer) && { layer: g.layer }) };
    }
    // O(G) 3-color cycle detection over the group parent pointers (0/undefined = unvisited, 1 = active, 2 = done)
    const visitState = new Map();
    for (const gn of Object.keys(groups)) {
      if (visitState.get(gn) === 2) continue;
      const chain = [];
      const chainIdx = new Map();
      let cur = gn;
      while (cur && visitState.get(cur) !== 2) {
        if (chainIdx.has(cur)) {
          const cycle = chain.slice(chainIdx.get(cur));
          err('bad-group', `group nesting cycle ${[...cycle, cur].join(' -> ')}`, ['groups', cur]);
          break;
        }
        chainIdx.set(cur, chain.length);
        chain.push(cur);
        visitState.set(cur, 1);
        cur = parent.get(cur);
      }
      for (const node of chain) visitState.set(node, 2);
    }
    for (const gn of Object.keys(groups)) if (!groups[gn].members.length) warn('empty-group', `group '${gn}' has no members`, ['groups', gn]);
    return { groups, parent };
  };

  if (mode === 'bitfield') {
    if (root.layout !== undefined) warn('ignored-option', 'layout does not apply to bitfield mode; use bitWidth or lanes', ['layout']);
    if (root.groups !== undefined) warn('ignored-option', 'groups do not apply to bitfield mode; use registers: to stack multiple registers', ['groups']);
    const bitfield = parseBitfield(root, { err, warn, okColour, okDash, nl });
    return {
      model: { mode: 'bitfield', title, caption, ...notes, bitfield, ios: {}, blocks: {}, nets: [], theme, layout: {}, groups: {}, parent: {} },
      errors: diags.filter((d) => d.severity === 'error'),
      warnings: diags.filter((d) => d.severity === 'warning'),
    };
  }

  if (mode === 'timing') {
    if (root.layout !== undefined) warn('ignored-option', 'layout only applies to datapath and fsm modes; use time.width in timing mode', ['layout']);
    const timing = parseTiming(root, { section, err, warn, hint, okColour, okDash, nl });
    const sigNames = timing.signals.map((s) => s.name);
    const rawSigs = isObj(root.signals) ? root.signals : {};
    const { groups, parent } = parseGroups(sigNames, rawSigs, 'signal', 'signal or group');
    return {
      model: { mode: 'timing', title, caption, ...notes, timing, ios: {}, blocks: {}, nets: [], theme, layout: {}, groups, parent: Object.fromEntries(parent) },
      errors: diags.filter((d) => d.severity === 'error'),
      warnings: diags.filter((d) => d.severity === 'warning'),
    };
  }

  if (mode === 'fsm') {
    const sdefs = section('states', isObj, 'a mapping of name: {label, outputs, initial, accepting, ...}', {});
    const trDefs = section('transitions', Array.isArray, 'a list of transition strings', []);
    const states = Object.create(null);
    for (const [name, s0] of Object.entries(sdefs)) {
      const sp = ['states', name];
      if (badName(name)) err('bad-name', `'${name}' is not a valid state name (${BAD_NAME_HINT})`, sp);
      if (s0 === null || s0 === undefined) { states[name] = { name, label: name, shape: 'ellipse' }; continue; }
      if (typeof s0 === 'string') { states[name] = { name, label: nl(s0), shape: 'ellipse' }; continue; }
      if (!isObj(s0)) { err('bad-structure', `state '${name}' must be null, a label string, or a mapping`, sp); continue; }
      for (const [k, v] of Object.entries(s0)) {
        const kp = [...sp, k];
        if (!STATE_KEYS.includes(k)) warn('unknown-key', `state '${name}': unknown key '${k}'`, kp, { valid: STATE_KEYS, suggestion: closest(k, STATE_KEYS) });
        else if (k === 'label' || k === 'outputs') { if (typeof v !== 'string') err('bad-option', `state '${name}': ${k} must be a string`, kp); }
        else if (k === 'initial' || k === 'accepting') { if (typeof v !== 'boolean') err('bad-option', `state '${name}': ${k} must be true or false`, kp); }
        else if (k === 'shape') { if (!STATE_SHAPES.includes(v)) err('bad-option', `state '${name}': shape must be one of ${STATE_SHAPES.join(', ')}, got ${JSON.stringify(v)}`, kp, { valid: STATE_SHAPES, suggestion: closest(v, STATE_SHAPES) }); }
        else if (k === 'fill' || k === 'stroke') { if (!okColour(v)) err('bad-option', `state '${name}': ${k} must be ${COLOUR}`, kp); }
        else if (k === 'dash') { if (!okDash(v)) err('bad-option', `state '${name}': dash must be a positive number or a list like '4 2'`, kp); }
        else if (k === 'layer') { if (!okLayer(v)) err('bad-layout', `state '${name}': ${LAYER_MSG}`, kp, { valid: LAYOUT.layer, suggestion: closest(v, LAYOUT.layer) }); }
      }
      states[name] = {
        name,
        label: typeof s0.label === 'string' ? nl(s0.label) : name,
        ...(typeof s0.outputs === 'string' && { outputs: nl(s0.outputs) }),
        ...(s0.initial === true && { initial: true }),
        ...(s0.accepting === true && { accepting: true }),
        shape: STATE_SHAPES.includes(s0.shape) ? s0.shape : 'ellipse',
        ...(okColour(s0.fill) && { fill: s0.fill }),
        ...(okColour(s0.stroke) && { stroke: s0.stroke }),
        ...(s0.dash !== undefined && okDash(s0.dash) && { dash: s0.dash }),
        ...(okLayer(s0.layer) && { layer: s0.layer }),
      };
    }
    const transitions = [], connected = new Set(), stateNames = Object.keys(states);
    trDefs.forEach((line, i) => {
      const tp = ['transitions', i], bad = () => err('transition-syntax', `transition #${i + 1} ${JSON.stringify(line)}: expected 'from -> to [: label] [{style}]'`, tp);
      if (isObj(line)) {
        const e = Object.entries(line);
        if (e.length !== 1 || (e[0][1] !== null && typeof e[0][1] === 'object')) return bad();
        line = `${e[0][0]}: ${e[0][1] ?? ''}`;
      }
      if (typeof line !== 'string') return bad();
      const { line: stripped, style } = parseStyle(line, `transition #${i + 1}`, tp, true);
      const m = /^\s*(\S+?)\s*->\s*([^:\s]+)\s*(?::\s*(.*))?$/s.exec(stripped);
      if (!m) return bad();
      const [, from, to, tail = ''] = m;
      const okFrom = Object.hasOwn(states, from), okTo = Object.hasOwn(states, to);
      if (!okFrom) err('unknown-state', `transition #${i + 1}: unknown state '${from}'`, tp, hint(from, stateNames));
      if (!okTo) err('unknown-state', `transition #${i + 1}: unknown state '${to}'`, tp, hint(to, stateNames));
      if (okFrom && okTo) { connected.add(from); connected.add(to); }
      const label = tail.trim();
      if (style?.bend != null && from === to) warn('ignored-option', `transition #${i + 1}: bend applies to transitions between two states; use loop=<side> for a self-loop`, tp);
      if (style?.loop != null && from !== to) warn('ignored-option', `transition #${i + 1}: loop applies to self-loops only; use bend=<deg> to curve this arrow`, tp);
      transitions.push({ from, to, label: label ? nl(label) : null, index: i + 1, ...(style && { style }) });
    });
    const layoutOut = parseLayout(stateNames.length);
    const fsmEngine = layoutOut.engine;
    if (fsmEngine === 'dot' || fsmEngine === 'elk') {
      const k = transitions.findIndex((t) => t.style?.bend != null || t.style?.loop != null);
      if (k >= 0) warn('ignored-option', `transition #${k + 1}: bend and loop only apply to the circular and grid engines; this state machine uses ${fsmEngine}`, ['transitions', k]);
    }
    const { groups, parent } = parseGroups(stateNames, sdefs, 'state', 'state or group');
    if (!stateNames.length && !Object.keys(sdefs).length) err('empty-spec', 'the spec declares no states', []);
    if (stateNames.length > 1) for (const sn of stateNames) if (!connected.has(sn)) warn('unconnected-state', `state '${sn}' has no transitions`, ['states', sn]);
    return {
      model: { mode: 'fsm', title, caption, ...notes, states, transitions, ios: {}, blocks: {}, nets: [], theme, layout: layoutOut, groups, parent: Object.fromEntries(parent) },
      errors: diags.filter((d) => d.severity === 'error'),
      warnings: diags.filter((d) => d.severity === 'warning'),
    };
  }

  if (root.modules !== undefined) { root = expandModules(root, err, { defaults, skip: _skip }); xm = root[EXPANSION] ?? null; }   // _skip: internal, set when validating a module
  const inputs = section('inputs', isObj, 'a mapping of name: width', {});
  const outputs = section('outputs', isObj, 'a mapping of name: width', {});
  const bdefs = section('blocks', isObj, 'a mapping of name: {type, ...}', {});
  const netDefs = section('nets', Array.isArray, 'a list of net strings', []);

  // user types: {name: {extends: <type>, ...defaults}}, resolved to a built-in base + merged defaults
  const specTypes = section('types', isObj, 'a mapping of name: {extends: box, shape, fill, ports, ...}', {});
  const tdefs = { ...(isObj(defaults.types) ? defaults.types : {}), ...specTypes };
  const checkFields = (obj, base, path, who, extra = [], err0 = err, warn0 = warn) => {
    const err = err0, warn = warn0;
    const ent = REGISTRY[base], keys = [...COMMON_KEYS, ...extra, ...Object.keys(ent.options)];
    for (const [k, v] of Object.entries(obj)) {
      const kp = [...path, k], kind = ent.options[k];
      if (!keys.includes(k)) warn('unknown-key', `${who}: unknown key '${k}'`, kp, { valid: keys, suggestion: closest(k, keys) });
      else if (kind === 'int') { if (!(Number.isInteger(v) && v >= 1 && v <= 16)) err('bad-option', `${who}: ${k} must be an integer 1..16`, kp); }
      else if (kind === 'bool') { if (typeof v !== 'boolean') err('bad-option', `${who}: ${k} must be true or false`, kp); }
      else if (kind === 'clock') { if (!(typeof v === 'boolean' || (typeof v === 'string' && !badName(v)))) err('bad-option', `${who}: ${k} must be true, false or the name of a clock input`, kp); }
      else if (kind === 'reset') { if (!(typeof v === 'boolean' || v === 'async' || v === 'sync')) err('bad-option', `${who}: ${k} must be true, false, async or sync`, kp, { valid: [true, false, 'async', 'sync'] }); }
      else if (kind === 'value') { if (!(typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)))) err('bad-option', `${who}: ${k} must be a number or a string`, kp); }
      else if (kind === 'parts') {
        if (!okParts(v)) err('bad-option', `${who}: ${k} must be a list of widths like [8, 8] or a mapping like {hi: 8, lo: 8}`, kp);
        else if (isObj(v) && Object.hasOwn(v, BUS[base])) err('bad-option', `${who}: part name '${BUS[base]}' clashes with the ${base} bus port '${BUS[base]}'; rename that part`, [...kp, BUS[base]]);
      }
      else if (kind === 'list') { if (!Array.isArray(v)) err('bad-option', `${who}: ${k} must be a list`, kp); }
      else if (kind === 'shape') { if (!Object.hasOwn(SHAPES, v)) err('unknown-shape', `${who}: unknown shape ${JSON.stringify(v)}`, kp, { valid: Object.keys(SHAPES), suggestion: closest(v, Object.keys(SHAPES)) }); }
      else if (k === 'label') { if (typeof v !== 'string') err('bad-option', `${who}: label must be a string`, kp); }
      else if (k === 'fill' || k === 'stroke') { if (!okColour(v)) err('bad-option', `${who}: ${k} must be ${COLOUR}`, kp); }
      else if (PORT_LIST_KEYS.includes(k)) { if (!(Array.isArray(v) && v.every((x) => typeof x === 'string'))) err('bad-option', `${who}: ${k} must be a list of port names like [rst_n]`, kp); }
      else if (k === 'notes') { if (typeof v !== 'string') err('bad-option', `${who}: notes must be a string`, kp); }
      else if (k === 'layer') { if (!okLayer(v)) err('bad-layout', `${who}: ${LAYER_MSG}`, kp, { valid: LAYOUT.layer, suggestion: closest(v, LAYOUT.layer) }); }
      else if (k === 'dash') { if (!okDash(v)) err('bad-option', `${who}: dash must be a positive number or a list like '4 2'`, kp); }
      else if (k === 'size') { if (!(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= MAX_SIZE))) err('bad-option', `${who}: size must be [width, height] with numbers above 0 up to ${MAX_SIZE}`, kp); }
    }
  };
  const parsePorts = (raw, path, who, e) => {   // ports: {side: ['name', 'name:width', {name, width}, {name: width}]}
    const ports = { W: [], E: [], N: [], S: [] }, seen = new Set(), widths = Object.create(null);
    if (!isObj(raw)) { e('bad-structure', `${who}: ports must be a mapping of side -> [names]`, path); return { ports, seen, widths }; }
    for (const [side0, list] of Object.entries(raw)) {
      const sp = [...path, side0], side = sideOf(side0);
      if (!side) { e('port-side', `${who}: port side '${side0}' must be W, E, N or S`, sp, { valid: SIDES, suggestion: sideOf(closest(side0, Object.keys(SIDE_ALIAS))) }); continue; }
      const shape = () => e('bad-structure', `${who}: ports.${side0} must be a list of port names, e.g. [a, 'b:8', {name: c, width: 4}]`, sp);
      if (!Array.isArray(list)) { shape(); continue; }
      for (const p0 of list) {
        let p = p0, w;
        if (isObj(p0)) [p, w] = typeof p0.name === 'string' ? [p0.name, p0.width] : Object.keys(p0).length === 1 ? Object.entries(p0)[0] : [];
        else if (typeof p0 === 'string' && p0.includes(':')) [p, w] = [p0.slice(0, p0.indexOf(':')).trim(), Number(p0.slice(p0.indexOf(':') + 1).trim() || NaN)];
        if (typeof p !== 'string') { shape(); continue; }
        if (w !== undefined && !okWidth(w)) e('bad-width', `${who}: port '${p}' width must be a positive integer, got ${JSON.stringify(w)}`, sp);
        else if (w !== undefined) widths[p] = w;
        if (badName(p)) e('bad-name', `${who}: '${p}' is not a valid port name (${BAD_NAME_HINT})`, sp);
        if (seen.has(p)) e('duplicate-port', `${who}: port '${p}' is declared more than once`, sp);
        seen.add(p);
        ports[side].push(p);
      }
    }
    return { ports, seen, widths };
  };
  const typePorts = (base, def) => {   // a type's port names; clocked bases count their clk port
    const ent = REGISTRY[base], n = Number.isInteger(def.n) && def.n >= 1 && def.n <= 16 ? def.n : undefined;
    if ((def.n !== undefined && n === undefined) || (def.parts !== undefined && !okParts(def.parts))) return null;
    return parsePorts(def.ports !== undefined ? def.ports : ent.ports({ ...def, n, clk: 'clk' in ent.options }), [], '', noop).seen;
  };
  const utypes = Object.create(null);   // name -> { base, def, ports }
  const err0 = err, warn0 = warn;
  const names = [...TYPES, ...Object.keys(tdefs)], typeSet = new Set(names);
  const res = new Map();   // type name -> { base, def }, filled for a whole extends chain at once
  const failed = new Map();   // type name -> cycle text (a member of a reported cycle) or '' (broken further up)
  for (const [tn, d] of Object.entries(tdefs)) {
    const tp = ['types', tn];
    // inherited defaults are reported by the outer parse (config) or the top-level spec, never again per module
    const [err, warn] = Object.hasOwn(specTypes, tn) ? [err0, warn0] : nested ? [noop, noop] : [cfgErr, cfgWarn];
    if (Object.hasOwn(REGISTRY, tn)) { err('bad-type-def', `types.${tn}: '${tn}' is a built-in type and cannot be redefined`, tp); continue; }
    if (badName(tn)) err('bad-name', `'${tn}' is not a valid type name (${BAD_NAME_HINT})`, tp);
    if (!isObj(d)) { err('bad-type-def', `types.${tn} must be a mapping like {extends: box, shape: rounded}`, tp); continue; }
    const ext = d.extends ?? 'box';
    if (typeof ext !== 'string' || !typeSet.has(ext)) { err('bad-type-def', `types.${tn}: unknown extends ${JSON.stringify(ext)}`, [...tp, 'extends'], hint(ext, names)); continue; }
    if (failed.has(tn)) { if (failed.get(tn)) err('bad-type-def', `types.${tn}: extends cycle ${failed.get(tn)}`, [...tp, 'extends']); continue; }
    if (!res.has(tn)) {
      const chain = [tn], pos = new Map([[tn, 0]]);
      let cur = ext;
      for (; !Object.hasOwn(REGISTRY, cur) && !res.has(cur); cur = tdefs[cur].extends ?? 'box') {
        if (pos.has(cur)) {   // every cycle member reports it once; types leading into the cycle stay quiet
          const cyc = chain.slice(pos.get(cur)), txt = cyc.length > 6 ? `${cyc.slice(0, 6).join(' -> ')} -> ... (${cyc.length} types)` : [...cyc, cur].join(' -> ');
          for (const c of chain) failed.set(c, cyc.includes(c) ? txt : '');
          if (cur === tn) err('bad-type-def', `types.${tn}: extends cycle ${txt}`, [...tp, 'extends']);
          chain.length = 0; break;
        }
        if (failed.has(cur) || !isObj(tdefs[cur]) || !typeSet.has(tdefs[cur].extends ?? 'box')) { for (const c of chain) failed.set(c, ''); chain.length = 0; break; }   // reported on that type
        pos.set(cur, chain.length); chain.push(cur);
      }
      if (!chain.length) continue;
      const up = res.get(cur) ?? { base: cur, def: {} };
      let def = up.def;
      for (const n of chain.reverse()) { const { extends: _, ...own } = tdefs[n]; def = { ...def, ...own }; res.set(n, { base: up.base, def }); }
    }
    const { base, def } = res.get(tn);
    checkFields(d, base, tp, `type '${tn}'`, ['extends'], err, warn);
    if (d.ports !== undefined) parsePorts(d.ports, [...tp, 'ports'], `type '${tn}'`, err);
    const tports = typePorts(base, def);   // null when the type's own shape options are invalid
    if (tports) for (const k of PORT_LIST_KEYS) (Array.isArray(def[k]) ? def[k] : []).forEach((p, j) => {
      if (typeof p !== 'string' || tports.has(p)) return;
      if (Object.hasOwn(d, k)) err('unknown-port', `type '${tn}': ${k} names no port '${p}'`, [...tp, k, j], hint(p, [...tports]));
      else if (Object.hasOwn(d, 'ports')) err('unknown-port', `type '${tn}': inherited ${k} names port '${p}', which these ports no longer have`, [...tp, 'ports']);
    });
    utypes[tn] = { base, def, ports: tports };
  }
  // module interface summaries are shared by the nested per-module validations of one top-level parse (they share _skip)
  const ifaces = _skip ? IFACES.get(_skip) ?? IFACES.set(_skip, new Map()).get(_skip) : new Map();
  // modules: a collapsed instance is a box with W = module inputs, E = module outputs (known directions)
  // ...unless a type is unknown: then every module name is needed for the typo suggestion
  const mods = isObj(root.modules) ? root.modules : {};
  const bt = new Set(Object.values(bdefs).map((b) => b?.type));
  const usedTypes = _skip && [...bt].every((t) => typeof t !== 'string' || Object.hasOwn(REGISTRY, t) || Object.hasOwn(tdefs, t) || Object.hasOwn(mods, t)) && bt;
  for (const [mn, m] of Object.entries(mods)) {
    if (usedTypes && !usedTypes.has(mn)) continue;   // a nested module validation needs only the modules it instantiates
    const mp = ['modules', mn];
    if (Object.hasOwn(REGISTRY, mn)) { if (!_skip) err('bad-type-def', `modules.${mn}: '${mn}' is a built-in type and cannot be redefined`, mp); continue; }
    if (Object.hasOwn(tdefs, mn)) { if (!_skip) err('duplicate', `module '${mn}' has the same name as a user type`, mp); continue; }
    if (!isObj(m)) continue;
    if (!ifaces.has(m)) ifaces.set(m, iface(m));
    const { ports, dirs } = ifaces.get(m);
    utypes[mn] = { base: 'box', def: { label: mn, ports }, module: true, dirs };
  }
  const allTypes = [...TYPES, ...Object.keys(utypes)];

  const ios = Object.create(null);   // name -> { dir: 'in'|'out', width }
  for (const [sec, dir, defs] of [['inputs', 'in', inputs], ['outputs', 'out', outputs]]) {
    for (const [k, v] of Object.entries(defs)) {
      // name: width, or name: {width, label, side}
      const w = isObj(v) ? v.width : v, label = isObj(v) ? v.label : undefined, side0 = isObj(v) ? v.side : undefined, side = sideOf(side0);
      if (badName(k)) err('bad-name', `'${k}' is not a valid name (${BAD_NAME_HINT})`, [sec, k]);
      if (!okWidth(w)) err('bad-width', `${sec}.${k}: width must be a positive integer, got ${JSON.stringify(w)}`, [sec, k]);
      if (label !== undefined && typeof label !== 'string') err('bad-option', `${sec}.${k}: label must be a string`, [sec, k, 'label']);
      if (side0 !== undefined && !side) err('bad-option', `${sec}.${k}: side must be W, E, N or S, got ${JSON.stringify(side0)}`, [sec, k, 'side'], { valid: SIDES, suggestion: sideOf(closest(side0, Object.keys(SIDE_ALIAS))) });
      if (isObj(v)) for (const x of Object.keys(v)) if (!IO_KEYS.includes(x)) warn('unknown-key', `${sec}.${k}: unknown key '${x}'`, [sec, k, x], { valid: IO_KEYS, suggestion: closest(x, IO_KEYS) });
      if (ios[k]) err('duplicate', `'${k}' is declared as both input and output`, [sec, k]);
      ios[k] = { dir, width: okWidth(w) ? w : 1, ...(typeof label === 'string' && { label: nl(label) }), ...(side && { side }) };
    }
  }
  // clock: implicit (no clk ports) | <name> (a 1-bit input auto-wired to every clocked block's clk port)
  const clock = section('clock', (v) => typeof v === 'string' && (v === 'implicit' || !badName(v)), "'implicit' or the name of a 1-bit clock input", undefined);
  const clockName = clock && clock !== 'implicit' ? clock : null;
  if (clockName) {
    if (!ios[clockName]) ios[clockName] = { dir: 'in', width: 1 };
    else if (ios[clockName].dir !== 'in' || ios[clockName].width !== 1) err('bad-clock', `clock '${clockName}' must be a 1-bit input`, ['clock']);
  }

  const blocks = Object.create(null), dirs = new Map(), badShape = new Set(), failedBlocks = new Set();   // failedBlocks: reported, so nets to them stay quiet   // dirs: block -> Map(port -> 'in'|'out'), only for built-in default ports
  for (const [name, b0] of Object.entries(bdefs)) {
    const bp = ['blocks', name];
    if (badName(name)) err('bad-name', `'${name}' is not a valid block name (${BAD_NAME_HINT})`, bp);
    if (ios[name]) err('duplicate', `block '${name}' has the same name as an input/output`, bp);
    if (!isObj(b0)) { err('bad-structure', `block '${name}' must be a mapping with at least 'type'`, bp); failedBlocks.add(name); continue; }
    if (typeof b0.type !== 'string') { err('block-type', `block '${name}': type must be a type name like reg or mux, got ${JSON.stringify(b0.type ?? null)}`, [...bp, 'type'], { valid: allTypes.length <= MAX_VALID ? allTypes : undefined }); failedBlocks.add(name); continue; }
    const ut = utypes[b0.type], base = ut ? ut.base : b0.type;
    if (!Object.hasOwn(REGISTRY, base)) {
      if (!Object.hasOwn(tdefs, b0.type)) err('block-type', `block '${name}': unknown type '${b0.type}'`, [...bp, 'type'], hint(b0.type, allTypes));
      failedBlocks.add(name);   // a broken user type is reported on its definition
      continue;
    }
    checkFields(b0, base, bp, `block '${name}'`, ut?.module ? ['expand'] : []);
    if (ut?.module && b0.expand !== undefined && typeof b0.expand !== 'boolean') err('bad-option', `block '${name}': expand must be true or false`, [...bp, 'expand']);
    // module-local types are inlined by expansion, which keeps their authored name for inspect
    const utype = xm?.utypes.get(name) ?? (ut ? b0.type : undefined);
    const ent = REGISTRY[base], b = { ...ut?.def, ...b0, type: base, ...(utype && { utype }) };
    const n = Number.isInteger(b.n) && b.n >= 1 && b.n <= 16 ? b.n : undefined;
    // a rejected n or parts never sizes port lists, and the made-up ports stay out of width inference and port warnings
    if ((b.n !== undefined && n === undefined) || (b.parts !== undefined && !okParts(b.parts))) badShape.add(name);
    if (n === undefined) delete b.n;
    const clk = 'clk' in ent.options && (clock === 'implicit' ? false : clockName ? b.clk !== false : ent.clocks?.includes('clk') ? b.clk !== false : !!b.clk);
    const custom = b.ports !== undefined, args = { ...b, n, clk };
    let raw = custom ? b.ports : ent.ports(args);
    const dm = ut?.dirs && b0.ports === undefined ? ut.dirs : custom ? null : ent.dirs(raw);
    if (dm) dirs.set(name, new Map(Object.entries(dm)));
    // only ports the block itself spells out are reported here; type ports were checked on the type, the rest are built in
    const { ports, seen, widths } = parsePorts(raw, [...bp, 'ports'], `block '${name}'`, b0.ports !== undefined ? err : noop);
    if (!okLayer(b.layer)) delete b.layer;
    if (typeof b.notes !== 'string') delete b.notes;
    const plist0 = [...seen];
    for (const k of PORT_LIST_KEYS) {   // lists of this block's port names; registry clocks (e.g. dcfifo wclk/rclk) count as clocks
      const user = Array.isArray(b[k]) ? b[k].filter((x) => typeof x === 'string') : [];
      user.forEach((p, j) => {   // a type's own list was checked on the type; here only what this block changes
        if (seen.has(p)) return;
        if (Object.hasOwn(b0, k)) err('unknown-port', `block '${name}': ${k} names no port '${p}'`, [...bp, k, j], hint(p, plist0));
        else if (ut?.ports?.has(p)) err('unknown-port', `block '${name}': ${k} from type '${b0.type}' names port '${p}', which this block's ports or options remove`, [...bp, Object.hasOwn(b0, 'ports') ? 'ports' : 'type']);
      });
      const list = [...new Set([...(k === 'clocks' ? ent.clocks ?? [] : []), ...user])].filter((p) => seen.has(p));
      if (list.length) b[k] = list; else delete b[k];
    }
    const fixed = Object.entries(ent.widths?.(args) ?? {}).filter(([p]) => seen.has(p));
    blocks[name] = { ...b, name, ports, widths: { ...Object.fromEntries(fixed), ...widths }, portDirs: dm, label: typeof b.label === 'string' ? nl(b.label) : ent.label?.(name) ?? base };
  }

  const ioNames = Object.keys(ios), blockNames = Object.keys(blocks);
  const plist = new Map(blockNames.map((bn) => [bn, Object.values(blocks[bn].ports).flat()])), pset = new Map([...plist].map(([bn, l]) => [bn, new Set(l)]));
  const nets = [], lines = [];
  netDefs.forEach((line, j) => {
    // after module expansion, report against the authored net (internal module nets: the nets section)
    const np = xm?.netOrigins?.[j] ?? ['nets', j], i = typeof np.at(-1) === 'number' ? np.at(-1) : j;   // expanded nets keep their authored origin
    const bad = () => err('net-syntax', `net #${i + 1} ${JSON.stringify(line)}: expected 'from -> to[, to2] [: width [label]]'`, np);
    if (isObj(line)) {                                         // unquoted "a -> b : 16" parses as a YAML map
      const e = Object.entries(line);
      if (e.length !== 1 || (e[0][1] !== null && typeof e[0][1] === 'object')) return bad();
      line = `${e[0][0]}: ${e[0][1] ?? ''}`;
    }
    if (typeof line !== 'string') return bad();
    const { line: stripped, style } = parseStyle(line, `net #${i + 1}`, np);
    const m = /^\s*(\S*?)\s*->\s*((?:[^:[]|\[[^\]]*\])*?)\s*(?::\s*(.*))?$/s.exec(stripped);
    if (!m) return /\[[^\]]*$/.test(stripped) ? err('bad-slice', `net #${i + 1} ${JSON.stringify(line)}: a slice is missing its closing ']'`, np) : bad();
    const [, from, toList, tail = ''] = m;
    const tm = /^(?:([-+]?\d*\.?\d+)(?=\s|$))?\s*(.*)$/s.exec(tail.trim());
    let width = null;
    if (tm[1] !== undefined) {
      width = Number(tm[1]);
      if (!okWidth(width)) { err('bad-width', `net #${i + 1}: width '${tm[1]}' must be a positive integer`, np); width = null; }
    }
    const tos = toList.split(',').map((s) => s.trim());
    if (tos.some((s) => !s)) err('bad-ref', `net #${i + 1}: empty target in '${toList}'`, np);
    lines.push({ from, tos: tos.filter(Boolean), width, label: tm[2] ? nl(tm[2]) : null, index: i + 1, who: `net #${i + 1}`, path: np, style });
  });

  // clocked blocks: clk: <name> or top-level clock: <name> wires the clk port unless a net already drives it
  const explicitTo = new Set(lines.flatMap((l) => l.tos.map((t) => t.replace(/\[[^\]]*\]$/, ''))));   // r.clk[0] drives r.clk too
  for (const b of Object.values(blocks)) {
    if (!('clk' in REGISTRY[b.type].options) || !pset.get(b.name).has('clk')) continue;
    const src = typeof b.clk === 'string' ? b.clk : clockName, to = `${b.name}.clk`;
    if (src && !explicitTo.has(to)) lines.push({ from: src, tos: [to], width: null, label: null, index: `${to} (auto)`, who: `auto-clock '${to}'`, path: typeof b.clk === 'string' ? ['blocks', b.name, 'clk'] : ['clock'] });
  }

  const used = new Set(), driven = new Map();
  const resolve = (ref, role, n, report) => {                 // true if the endpoint is valid; strips a [hi:lo] / [bit] slice into n.fs / n.ts
    const e = report ? err : noop;
    const sm = /^(.*?)\[(\d+)(?::(\d+))?\]$/.exec(ref);
    if (sm) {
      const hi = Number(sm[2]), lo = Number(sm[3] ?? sm[2]);
      if (!Number.isSafeInteger(hi)) { e('bad-slice', `${n.who}: slice index in '${ref}' is too large`, n.path); return false; }
      if (lo > hi) { e('bad-slice', `${n.who}: slice '${ref}' must be [hi:lo] with hi >= lo`, n.path); return false; }
      if (!okWidth(hi - lo + 1)) { e('bad-slice', `${n.who}: slice '${ref}' is too wide`, n.path); return false; }
      ref = sm[1];
      n[role === 'from' ? 'fs' : 'ts'] = { hi, lo, text: sm[3] === undefined ? `[${hi}]` : `[${hi}:${lo}]` };
    } else if (/[[\]]/.test(ref)) { e('bad-slice', `${n.who}: '${ref}' has a malformed slice; use name[7:0] or name[3]`, n.path); return false; }
    n[role] = ref;
    const parts = ref.split('.');
    if (parts.length > 2 || parts.some((p) => !p) || /\s|->/.test(ref)) { e('bad-ref', `${n.who}: '${ref}' is not 'name' or 'block.port'`, n.path); return false; }
    const [bn, pn] = parts;
    if (pn === undefined) {
      const io = ios[bn];
      if (!io) { if (report) err('unknown-endpoint', `${n.who}: '${ref}' is neither a declared input/output nor 'block.port'`, n.path, hint(bn, ioNames)); return false; }
      if ((role === 'from') !== (io.dir === 'in')) { e('io-direction', `${n.who}: '${ref}' is an ${io.dir}put and cannot be a ${role === 'from' ? 'source' : 'target'}`, n.path); return false; }
      used.add(bn);
      return true;
    }
    if (!blocks[bn]) {   // a block whose definition failed was already reported there
      if (report && !failedBlocks.has(bn)) err('unknown-block', `${n.who}: no block '${bn}'`, n.path, hint(bn, blockNames));
      return false;
    }
    if (!pset.get(bn).has(pn)) { if (report) err('unknown-port', `${n.who}: block '${bn}' has no port '${pn}'`, n.path, hint(pn, plist.get(bn))); return false; }
    if (report && blocks[bn].nc?.includes(pn)) err('nc-connected', `${n.who}: '${ref}' is listed in nc (intentionally unconnected) but a net uses it`, n.path);
    const d = dirs.get(bn)?.get(pn);
    if (d && d !== (role === 'from' ? 'out' : 'in')) { e('direction', `${n.who}: '${ref}' is an ${d}put port and cannot be a ${role === 'from' ? 'source' : 'target'}`, n.path); return false; }
    used.add(ref);
    return true;
  };
  for (const l of lines) {
    l.tos.forEach((to, k) => {
      const n = { from: l.from, to, width: l.width, label: l.label, index: l.index, who: l.who, path: l.path, line: l };
      const a = resolve(l.from, 'from', n, k === 0), b = resolve(to, 'to', n, true);
      if (b) {   // driven bit ranges per target, kept sorted and disjoint; a whole-bus target covers every bit
        const lo = n.ts?.lo ?? 0, hi = n.ts?.hi ?? Infinity, segs = driven.get(n.to) ?? driven.set(n.to, []).get(n.to);
        let i = 0, j = segs.length;
        while (i < j) { const m = (i + j) >> 1; if (segs[m].hi < lo) i = m + 1; else j = m; }   // first segment ending at or after lo
        const gaps = [], me = { by: l.from, who: l.who };
        let cur = lo, k = i;
        for (; k < segs.length && segs[k].lo <= hi; k++) { if (segs[k].lo > cur) gaps.push({ ...me, lo: cur, hi: segs[k].lo - 1 }); cur = segs[k].hi + 1; }
        if (k > i) err('multi-driver', `${n.who}: '${to}' is already driven by '${segs[i].by}' (${segs[i].who})`, n.path, { driver: segs[i].by });
        if (cur <= hi) gaps.push({ ...me, lo: cur, hi });
        segs.splice(i, k - i, ...[...gaps, ...segs.slice(i, k)].sort((p, q) => p.lo - q.lo));
      }
      n.ok = a && b;
      nets.push(n);
    });
    if (!l.tos.length) resolve(l.from, 'from', { ...l }, true);
  }

  // width inference: known port widths (ios, declared, fixed by the type) flow along nets, then through widthGroups, to a fixed point
  const pw = new Map(Object.entries(ios).map(([k, io]) => [k, io.width]));
  for (const b of Object.values(blocks)) for (const [p, w] of Object.entries(b.widths)) pw.set(`${b.name}.${p}`, w);
  const ok = nets.filter((n) => n.ok), sw = (n, r) => { const sl = n[r === 'from' ? 'fs' : 'ts']; return sl ? sl.hi - sl.lo + 1 : pw.get(n[r]); };
  // worklist: a ref that gets a width re-queues only the nets and width groups touching it; nets settle before groups
  const wgroups = [], netsAt = new Map(), groupsAt = new Map(), at = (m, r, x) => { const l = m.get(r); if (l) l.push(x); else m.set(r, [x]); };
  for (const b of Object.values(blocks)) if (!badShape.has(b.name)) for (const g of REGISTRY[b.type].widthGroups?.(b) ?? []) wgroups.push(g.filter((p) => pset.get(b.name).has(p)).map((p) => `${b.name}.${p}`));
  for (const n of ok) { at(netsAt, n.from, n); at(netsAt, n.to, n); }
  for (const g of wgroups) for (const r of g) at(groupsAt, r, g);
  const nq = [...ok], gq = [...wgroups];
  const fill = (ref, w) => {
    if (w == null || pw.has(ref)) return;
    pw.set(ref, w);
    for (const n of netsAt.get(ref) ?? []) nq.push(n);
    for (const g of groupsAt.get(ref) ?? []) gq.push(g);
  };
  for (let ni = 0, gi = 0; ni < nq.length || gi < gq.length;) {
    if (ni < nq.length) {
      const n = nq[ni++], k = n.width ?? sw(n, 'from') ?? sw(n, 'to');
      if (!n.fs) fill(n.from, k);
      if (!n.ts) fill(n.to, k);
    } else for (const end = gq.length; gi < end;) {   // one batch: groups see each other's fills only through nets, next round
      const g = gq[gi++], k = g.map((r) => pw.get(r)).find((w) => w != null);
      for (const r of g) fill(r, k);
    }
  }
  const reported = new Set();
  // plain boxes without declared widths are architecture sketches: an unknown width there is not worth a warning
  const boxy = (r) => { const i = r.indexOf('.'); return i > 0 && blocks[r.slice(0, i)]?.type === 'box'; };
  const shapeless = (r) => { const i = r.indexOf('.'); return i > 0 && badShape.has(r.slice(0, i)); };
  for (const n of nets) {
    const f = n.ok ? sw(n, 'from') : null, t = n.ok ? sw(n, 'to') : null, x = n.width, ft = n.line.from, tt = n.to + (n.ts?.text ?? '');
    for (const [r, sl, txt] of [[n.from, n.fs, ft], [n.to, n.ts, tt]]) {
      if (n.ok && sl && pw.has(r) && sl.hi >= pw.get(r)) err('bad-slice', `${n.who}: '${txt}' is out of range; '${r}' is ${pw.get(r)} bits wide`, n.path);
    }
    const msg = x != null && f != null && x !== f ? `'${ft}' is ${f} bits wide but the net says ${x}`
      : x != null && t != null && x !== t ? `'${tt}' is ${t} bits wide but the net says ${x}`
        : f != null && t != null && f !== t ? `'${ft}' is ${f} bits wide but '${tt}' is ${t}` : null;
    if (msg && !reported.has(`${n.index}\0${msg}`)) { reported.add(`${n.index}\0${msg}`); err('width-mismatch', `${n.who}: ${msg}`, n.path); }
    n.width = x ?? f ?? t;
    if (n.width == null) {
      n.width = 1;
      if (n.ok && !reported.has(n.line) && !(boxy(n.from) && boxy(n.to)) && !shapeless(n.from) && !shapeless(n.to)) { reported.add(n.line); warn('width-unknown', `${n.who}: no width is known for '${ft}' -> '${tt}'; assuming 1 (add ': width' or a port width like 'name:8')`, n.path); }
    }
  }
  const pn = (r) => r.split('.').at(-1);
  const isClk = (r) => { const i = r.indexOf('.'); return i > 0 && !!blocks[r.slice(0, i)]?.clocks?.includes(r.slice(i + 1)); };
  const role = (n) => (pn(n.from) === 'clk' || pn(n.to) === 'clk' || n.from === clockName || isClk(n.from) || isClk(n.to) ? 'clock' : pn(n.from) === 'rst' || pn(n.to) === 'rst' ? 'reset' : null);
  nets.forEach((n, i) => {
    const r = n.ok && role(n);
    nets[i] = { from: n.from, to: n.to, width: n.width, label: n.label, index: n.index, ...(n.fs && { fromSlice: n.fs.text }), ...(n.ts && { toSlice: n.ts.text }), ...(r && { role: r }), ...(n.line.style && { style: n.line.style }) };
  });
  for (const b of Object.values(blocks)) b.widths = Object.fromEntries(Object.values(b.ports).flat().filter((p) => pw.has(`${b.name}.${p}`)).map((p) => [p, pw.get(`${b.name}.${p}`)]));
  for (const [name, io] of Object.entries(ios)) if (!used.has(name)) warn('unused-io', `${io.dir}put '${name}' is not connected to any net`, [io.dir === 'in' ? 'inputs' : 'outputs', name]);
  for (const b of Object.values(blocks)) if (!badShape.has(b.name)) for (const [side, list] of Object.entries(b.ports)) for (const p of list) {
    if (!used.has(`${b.name}.${p}`) && !b.nc?.includes(p)) warn('unconnected-port', `block '${b.name}': port '${p}' is not connected to any net`, ['blocks', b.name, 'ports', side]);
  }
  const layoutOut = parseLayout(Object.keys(ios).length + Object.keys(blocks).length);
  const { groups, parent } = parseGroups([...Object.keys(blocks), ...Object.keys(ios)], bdefs, 'block or input/output', 'block, input/output or group');

  if (!Object.keys(ios).length && !Object.keys(blocks).length && !Object.keys(bdefs).length) err('empty-spec', 'the spec declares no inputs, outputs or blocks', []);

  return {
    model: { mode: 'datapath', title, caption, ...notes, ios, blocks, nets, theme, layout: layoutOut, groups, parent: Object.fromEntries(parent) },
    errors: diags.filter((d) => d.severity === 'error'),
    warnings: diags.filter((d) => d.severity === 'warning'),
  };
}
