// Parse + validate the YAML spec (text or pre-parsed object). Returns { model, errors, warnings }; diagnostics are objects an LLM can act on.
import YAML from 'yaml';
import { DEFAULT_THEME } from './measure.mjs';
import { REGISTRY, TYPES, SHAPES } from './registry.mjs';
import { THEMES } from './themes.mjs';
import { expandModules } from './modules.mjs';

export { TYPES };
const COMMON_KEYS = ['type', 'label', 'ports', 'fill', 'stroke', 'dash', 'size', 'layer'];   // allowed on every block / type def
const TOP_KEYS = ['title', 'mode', 'inputs', 'outputs', 'blocks', 'nets', 'states', 'transitions', 'theme', 'types', 'clock', 'layout', 'groups', 'modules'];
export const MODES = ['datapath', 'fsm'];
export const STATE_SHAPES = ['ellipse', 'circle', 'rounded', 'rect'];
const STATE_KEYS = ['label', 'outputs', 'initial', 'accepting', 'shape', 'fill', 'stroke', 'dash', 'layer'];
const DATAPATH_KEYS = ['inputs', 'outputs', 'blocks', 'nets', 'types', 'clock', 'modules'];
export const LAYOUT = { direction: ['right', 'down', 'left', 'up'], density: ['compact', 'normal', 'wide'], placement: ['straight', 'compact'], engine: ['auto', 'grid', 'dot', 'elk'], layer: ['first', 'last'] };
// Measured: compact (NETWORK_SIMPLEX) placement goes past ~1-2 s above ~60 nodes and up to 15 s at 120.
export const COMPACT_MAX_NODES = 60;
const LAYOUT_KEYS = ['direction', 'spacing', 'density', 'placement', 'engine', 'elk'];
export const NET_STYLES = ['dashed', 'bidir', 'thick', 'color=<colour>'];
const GROUP_KEYS = ['label', 'members', 'groups', 'fill', 'stroke', 'dash'];
const nl = (s) => s.replace(/\\n/g, '\n');   // a literal backslash-n in a label is a line break too
const SIDE_ALIAS = { west: 'W', east: 'E', north: 'N', south: 'S' };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const okWidth = (w) => Number.isSafeInteger(w) && w > 0;
export const badName = (s) => !s || /[\s.,:[\]]|->/.test(s);
const okDash = (v) => (typeof v === 'number' ? v > 0 && Number.isFinite(v) : /^\d+(\.\d+)?([ ,]+\d+(\.\d+)?)*$/.test(String(v)));
const okColour = (v) => typeof v === 'string' && !!v.trim() && !/["'<>]/.test(v);

const lev = (a, b) => {
  let p = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = c;
  }
  return p[b.length];
};
/** closest candidate within distance 2 (and not a total rewrite), else undefined */
const closest = (s, list) => {
  s = String(s).toLowerCase();
  let best, bd = 3;
  for (const v of list) { const d = lev(s, String(v).toLowerCase()); if (d < bd && d < s.length) { bd = d; best = v; } }
  return best;
};
const fmt = (p) => p.map((k, i) => (typeof k === 'number' ? `[${k}]` : i ? `.${k}` : k)).join('');

/** parse(spec, { defaults: { types, theme }, theme: presetName }): defaults merge under the spec (spec wins); `theme` forces a preset */
export function parse(input, { defaults = {}, theme: forcePreset, _skip } = {}) {
  const diags = [];
  let doc = null, lc, root = input;
  if (typeof input === 'string') {
    lc = new YAML.LineCounter();
    doc = YAML.parseDocument(input, { lineCounter: lc });
    if (doc.errors.length) {
      const e = doc.errors[0], [l] = e.linePos ?? [];
      return { model: null, errors: [{ code: 'yaml', severity: 'error', message: e.message, path: '', line: l?.line ?? null, col: l?.col ?? null }], warnings: [] };
    }
    root = doc.toJS() ?? {};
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
  const add = (severity) => (code, message, path, extra = {}) => {
    for (const k in extra) if (extra[k] === undefined) delete extra[k];
    diags.push({ code, severity, message, path: fmt(path), ...where(path), ...extra });
  };
  const err = add('error'), warn = add('warning');
  const fail = () => ({ model: null, errors: diags.filter((d) => d.severity === 'error'), warnings: [] });

  if (!isObj(root)) { err('bad-structure', 'the spec must be a mapping with inputs/outputs/blocks/nets or states/transitions', []); return fail(); }
  for (const k of Object.keys(root)) if (!TOP_KEYS.includes(k)) warn('unknown-key', `unknown top-level key '${k}'`, [k], { valid: TOP_KEYS, suggestion: closest(k, TOP_KEYS) });
  const section = (name, isType, what, dflt) => {
    const v = root[name];
    if (v === undefined) return dflt;
    if (!isType(v)) { err('bad-structure', `'${name}' must be ${what}`, [name]); return dflt; }
    return v;
  };
  let mode = root.states !== undefined || root.transitions !== undefined ? 'fsm' : 'datapath';
  if (root.mode !== undefined) {
    if (MODES.includes(root.mode)) mode = root.mode;
    else err('bad-option', `mode must be 'datapath' or 'fsm', got ${JSON.stringify(root.mode)}`, ['mode'], { valid: MODES, suggestion: closest(root.mode, MODES) });
  }
  if (mode === 'fsm') {
    for (const k of DATAPATH_KEYS) if (root[k] !== undefined) err('mixed-mode', `'${k}' is only valid in datapath mode, not fsm mode`, [k]);
  } else {
    for (const k of ['states', 'transitions']) if (root[k] !== undefined) err('mixed-mode', `'${k}' is only valid in fsm mode, not datapath mode`, [k]);
  }

  const asTheme = (v) => (typeof v === 'string' ? { preset: v } : isObj(v) ? v : {});
  const themeIn = section('theme', (v) => isObj(v) || typeof v === 'string', `a preset name (${Object.keys(THEMES).join(', ')}) or a mapping`, {});
  const { preset, ...theme } = { ...asTheme(defaults.theme), ...asTheme(themeIn), ...(forcePreset ? { preset: forcePreset } : {}) };
  const THEME_KEYS = Object.keys(DEFAULT_THEME), PRESETS = Object.keys(THEMES);
  if (preset !== undefined && !Object.hasOwn(THEMES, preset)) err('bad-theme', `unknown theme preset ${JSON.stringify(preset)}`, typeof root.theme === 'string' ? ['theme'] : ['theme', 'preset'], { valid: PRESETS, suggestion: closest(preset, PRESETS) });
  for (const [k, v] of Object.entries(theme)) {
    const tp = ['theme', k], d = DEFAULT_THEME[k];
    if (d === undefined) warn('unknown-key', `unknown theme key '${k}'`, tp, { valid: ['preset', ...THEME_KEYS], suggestion: closest(k, ['preset', ...THEME_KEYS]) });
    else if (typeof d === 'number') { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) err('bad-theme', `theme.${k} must be a positive number, got ${JSON.stringify(v)}`, tp); }
    else if (k === 'font') { if (typeof v !== 'string' || !v.trim()) err('bad-theme', `theme.font must be a non-empty font-family string`, tp); }
    else if (!okColour(v)) err('bad-theme', `theme.${k} must be a colour string like '#dbe9f7' (no quotes or angle brackets), got ${JSON.stringify(v)}`, tp);
  }
  if (Object.hasOwn(THEMES, preset ?? '')) Object.assign(theme, { ...THEMES[preset], ...theme });

  // shared helpers for trailing {style}, layout, and groups
  const parseStyle = (str, who, path) => {
    let style = null;
    const line = String(str).replace(/\s*\{([^{}]*)\}\s*$/, (_, body) => {
      style = {};
      for (const it of body.split(',').map((x) => x.trim()).filter(Boolean)) {
        const [k, v] = it.split('=').map((x) => x.trim());
        if (k === 'color' || k === 'colour') { if (okColour(v ?? '')) style.color = v; else err('bad-net-style', `${who}: color must be a colour like color=#c00 (no quotes or angle brackets), got ${JSON.stringify(v ?? '')}`, path); }
        else if (v === undefined && ['dashed', 'bidir', 'thick'].includes(k)) style[k] = true;
        else err('bad-net-style', `${who}: unknown style '${it}'`, path, { valid: NET_STYLES, suggestion: closest(k, ['dashed', 'bidir', 'thick', 'color']) });
      }
      return '';
    });
    return { line, style: style && Object.keys(style).length ? style : null };
  };
  const parseLayout = (nodeCount) => {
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
    if (out.placement === 'compact' && nodeCount > COMPACT_MAX_NODES) {
      warn('slow-layout', `layout.placement 'compact' is slow above ${COMPACT_MAX_NODES} nodes (this diagram has ${nodeCount}); using 'straight'`, ['layout', 'placement'], { suggestion: 'straight' });
      out.placement = 'straight';
    }
    return out;
  };
  const parseGroups = (memberNames, rawNames, dupLabel, memberKind) => {
    const gdefs = section('groups', isObj, 'a mapping of name: {label, members: [names]}', {}), groups = Object.create(null), parent = new Map();
    const memberSet = new Set(memberNames);
    for (const [gn, g] of Object.entries(gdefs)) {
      const gp = ['groups', gn];
      if (badName(gn)) err('bad-name', `'${gn}' is not a valid group name (no whitespace, '.', ',', ':', '[', ']' or '->')`, gp);
      if (memberSet.has(gn) || Object.hasOwn(rawNames, gn)) err('duplicate', `group '${gn}' has the same name as a ${dupLabel}`, gp);
      if (!isObj(g)) { err('bad-structure', `group '${gn}' must be a mapping like {label: Control, members: [a, b]}`, gp); continue; }
      for (const k of Object.keys(g)) if (!GROUP_KEYS.includes(k)) warn('unknown-key', `group '${gn}': unknown key '${k}'`, [...gp, k], { valid: GROUP_KEYS, suggestion: closest(k, GROUP_KEYS) });
      if (g.label !== undefined && typeof g.label !== 'string') err('bad-option', `group '${gn}': label must be a string`, [...gp, 'label']);
      for (const k of ['fill', 'stroke']) if (g[k] !== undefined && !okColour(g[k])) err('bad-option', `group '${gn}': ${k} must be a colour string like '#eef'`, [...gp, k]);
      if (g.dash !== undefined && !okDash(g.dash)) err('bad-option', `group '${gn}': dash must be a positive number or a list like '4 2'`, [...gp, 'dash']);
      const members = [];
      for (const k of ['members', 'groups']) {
        if (g[k] === undefined) continue;
        if (!Array.isArray(g[k])) { err('bad-structure', `group '${gn}': ${k} must be a list of names`, [...gp, k]); continue; }
        g[k].forEach((m, j) => {
          const mp = [...gp, k, j], names = [...memberNames, ...Object.keys(gdefs)];
          const ok = typeof m === 'string' && (k === 'groups' ? Object.hasOwn(gdefs, m) : memberSet.has(m) || Object.hasOwn(gdefs, m));
          if (!ok) { if (!(typeof m === 'string' && Object.hasOwn(rawNames, m))) err('unknown-member', `group '${gn}': ${JSON.stringify(m)} is not a ${k === 'groups' ? 'group' : memberKind} name`, mp, { valid: k === 'groups' ? Object.keys(gdefs) : names, suggestion: closest(m, k === 'groups' ? Object.keys(gdefs) : names) }); return; }
          if (m === gn) { err('bad-group', `group '${gn}' cannot contain itself`, mp); return; }
          if (parent.has(m)) { if (parent.get(m) !== gn) err('member-in-two-groups', `'${m}' is a member of both '${parent.get(m)}' and '${gn}'`, mp); return; }
          parent.set(m, gn); members.push(m);
        });
      }
      groups[gn] = { name: gn, label: typeof g.label === 'string' ? nl(g.label) : gn, members, ...Object.fromEntries(['fill', 'stroke', 'dash'].filter((k) => g[k] !== undefined).map((k) => [k, g[k]])) };
    }
    for (const gn of Object.keys(groups)) {   // nesting cycles: a -> b -> a
      const seen = [gn];
      for (let p = parent.get(gn); p; p = parent.get(p)) {
        if (seen.includes(p)) { if (p === gn) err('bad-group', `group nesting cycle ${[...seen, p].join(' -> ')}`, ['groups', gn]); break; }
        seen.push(p);
      }
    }
    for (const gn of Object.keys(groups)) if (!groups[gn].members.length) warn('empty-group', `group '${gn}' has no members`, ['groups', gn]);
    return { groups, parent };
  };

  if (mode === 'fsm') {
    const sdefs = section('states', isObj, 'a mapping of name: {label, outputs, initial, accepting, ...}', {});
    const trDefs = section('transitions', Array.isArray, 'a list of transition strings', []);
    const states = Object.create(null);
    for (const [name, s0] of Object.entries(sdefs)) {
      const sp = ['states', name];
      if (badName(name)) err('bad-name', `'${name}' is not a valid state name (no whitespace, '.', ',', ':', '[', ']' or '->')`, sp);
      if (s0 === null || s0 === undefined) { states[name] = { name, label: name, shape: 'ellipse' }; continue; }
      if (typeof s0 === 'string') { states[name] = { name, label: nl(s0), shape: 'ellipse' }; continue; }
      if (!isObj(s0)) { err('bad-structure', `state '${name}' must be null, a label string, or a mapping`, sp); continue; }
      for (const [k, v] of Object.entries(s0)) {
        const kp = [...sp, k];
        if (!STATE_KEYS.includes(k)) warn('unknown-key', `state '${name}': unknown key '${k}'`, kp, { valid: STATE_KEYS, suggestion: closest(k, STATE_KEYS) });
        else if (k === 'label' || k === 'outputs') { if (typeof v !== 'string') err('bad-option', `state '${name}': ${k} must be a string`, kp); }
        else if (k === 'initial' || k === 'accepting') { if (typeof v !== 'boolean') err('bad-option', `state '${name}': ${k} must be true or false`, kp); }
        else if (k === 'shape') { if (!STATE_SHAPES.includes(v)) err('bad-option', `state '${name}': shape must be one of ${STATE_SHAPES.join(', ')}, got ${JSON.stringify(v)}`, kp, { valid: STATE_SHAPES, suggestion: closest(v, STATE_SHAPES) }); }
        else if (k === 'fill' || k === 'stroke') { if (!okColour(v)) err('bad-option', `state '${name}': ${k} must be a colour string like '#eef' (no quotes or angle brackets)`, kp); }
        else if (k === 'dash') { if (!okDash(v)) err('bad-option', `state '${name}': dash must be a positive number or a list like '4 2'`, kp); }
        else if (k === 'layer') { if (!LAYOUT.layer.includes(v)) err('bad-layout', `state '${name}': layer must be first or last`, kp, { valid: LAYOUT.layer, suggestion: closest(v, LAYOUT.layer) }); }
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
        ...(LAYOUT.layer.includes(s0.layer) && { layer: s0.layer }),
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
      const { line: stripped, style } = parseStyle(line, `transition #${i + 1}`, tp);
      const m = /^\s*(\S+?)\s*->\s*([^:\s]+)\s*(?::\s*(.*))?$/s.exec(stripped);
      if (!m) return bad();
      const [, from, to, tail = ''] = m;
      const okFrom = Object.hasOwn(states, from), okTo = Object.hasOwn(states, to);
      if (!okFrom) err('unknown-state', `transition #${i + 1}: unknown state '${from}'`, tp, { valid: stateNames, suggestion: closest(from, stateNames) });
      if (!okTo) err('unknown-state', `transition #${i + 1}: unknown state '${to}'`, tp, { valid: stateNames, suggestion: closest(to, stateNames) });
      if (okFrom && okTo) { connected.add(from); connected.add(to); }
      const label = tail.trim();
      transitions.push({ from, to, label: label ? nl(label) : null, index: i + 1, ...(style && { style }) });
    });
    const layoutOut = parseLayout(stateNames.length);
    const { groups, parent } = parseGroups(stateNames, sdefs, 'state', 'state or group');
    if (!stateNames.length && !Object.keys(sdefs).length) err('empty-spec', 'the spec declares no states', []);
    if (stateNames.length > 1) for (const sn of stateNames) if (!connected.has(sn)) warn('unconnected-state', `state '${sn}' has no transitions`, ['states', sn]);
    return {
      model: { mode: 'fsm', title: root.title ?? null, states, transitions, ios: {}, blocks: {}, nets: [], theme, layout: layoutOut, groups, parent: Object.fromEntries(parent) },
      errors: diags.filter((d) => d.severity === 'error'),
      warnings: diags.filter((d) => d.severity === 'warning'),
    };
  }

  if (root.modules !== undefined) root = expandModules(root, err, { defaults, skip: _skip });   // _skip: internal, set when validating a module
  const inputs = section('inputs', isObj, 'a mapping of name: width', {});
  const outputs = section('outputs', isObj, 'a mapping of name: width', {});
  const bdefs = section('blocks', isObj, 'a mapping of name: {type, ...}', {});
  const netDefs = section('nets', Array.isArray, 'a list of net strings', []);

  // user types: {name: {extends: <type>, ...defaults}}, resolved to a built-in base + merged defaults
  const tdefs = { ...(isObj(defaults.types) ? defaults.types : {}), ...section('types', isObj, 'a mapping of name: {extends: box, shape, fill, ports, ...}', {}) };
  const checkFields = (obj, base, path, who, extra = []) => {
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
        const ws = Array.isArray(v) ? v : isObj(v) ? Object.values(v) : [];
        if (!ws.length || ws.length > 64 || !ws.every(okWidth) || (isObj(v) && Object.keys(v).some(badName))) err('bad-option', `${who}: ${k} must be a list of widths like [8, 8] or a mapping like {hi: 8, lo: 8}`, kp);
      }
      else if (kind === 'list') { if (!Array.isArray(v)) err('bad-option', `${who}: ${k} must be a list`, kp); }
      else if (kind === 'shape') { if (!Object.hasOwn(SHAPES, v)) err('unknown-shape', `${who}: unknown shape ${JSON.stringify(v)}`, kp, { valid: Object.keys(SHAPES), suggestion: closest(v, Object.keys(SHAPES)) }); }
      else if (k === 'label') { if (typeof v !== 'string') err('bad-option', `${who}: label must be a string`, kp); }
      else if (k === 'fill' || k === 'stroke') { if (!okColour(v)) err('bad-option', `${who}: ${k} must be a colour string like '#eef' (no quotes or angle brackets)`, kp); }
      else if (k === 'layer') { if (!LAYOUT.layer.includes(v)) err('bad-layout', `${who}: layer must be first or last`, kp, { valid: LAYOUT.layer, suggestion: closest(v, LAYOUT.layer) }); }
      else if (k === 'dash') { if (!okDash(v)) err('bad-option', `${who}: dash must be a positive number or a list like '4 2'`, kp); }
      else if (k === 'size') { if (!(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0))) err('bad-option', `${who}: size must be [width, height] with positive numbers`, kp); }
    }
  };
  const utypes = Object.create(null);   // name -> { base, def }
  for (const [tn, d] of Object.entries(tdefs)) {
    const tp = ['types', tn], names = [...TYPES, ...Object.keys(tdefs)];
    if (Object.hasOwn(REGISTRY, tn)) { err('bad-type-def', `types.${tn}: '${tn}' is a built-in type and cannot be redefined`, tp); continue; }
    if (badName(tn)) err('bad-name', `'${tn}' is not a valid type name (no whitespace, '.', ',', ':', '[', ']' or '->')`, tp);
    if (!isObj(d)) { err('bad-type-def', `types.${tn} must be a mapping like {extends: box, shape: rounded}`, tp); continue; }
    const ext = d.extends ?? 'box';
    if (typeof ext !== 'string' || !names.includes(ext)) { err('bad-type-def', `types.${tn}: unknown extends ${JSON.stringify(ext)}`, [...tp, 'extends'], { valid: names, suggestion: closest(ext, names) }); continue; }
    const chain = [tn];
    for (let cur = ext; !Object.hasOwn(REGISTRY, cur); cur = tdefs[cur].extends ?? 'box') {
      if (chain.includes(cur)) { err('bad-type-def', `types.${tn}: extends cycle ${[...chain, cur].join(' -> ')}`, [...tp, 'extends']); chain.length = 0; break; }
      if (!isObj(tdefs[cur]) || !names.includes(tdefs[cur].extends ?? 'box')) { chain.length = 0; break; }   // reported on that type
      chain.push(cur);
    }
    if (!chain.length) continue;
    let base = tdefs[chain.at(-1)].extends ?? 'box';
    const { extends: _, ...def } = Object.assign({}, ...chain.reverse().map((n) => tdefs[n]));
    checkFields(d, base, tp, `type '${tn}'`, ['extends']);
    utypes[tn] = { base, def };
  }
  // modules: a collapsed instance is a box with W = module inputs, E = module outputs (known directions)
  for (const [mn, m] of Object.entries(isObj(root.modules) ? root.modules : {})) {
    const mp = ['modules', mn];
    if (Object.hasOwn(REGISTRY, mn)) { if (!_skip) err('bad-type-def', `modules.${mn}: '${mn}' is a built-in type and cannot be redefined`, mp); continue; }
    if (Object.hasOwn(tdefs, mn)) { if (!_skip) err('duplicate', `module '${mn}' has the same name as a user type`, mp); continue; }
    if (!isObj(m)) continue;
    const side = (defs) => Object.entries(isObj(defs) ? defs : {}).map(([k, v]) => { const w = isObj(v) ? v.width : v; return okWidth(w) ? `${k}:${w}` : k; });
    const W = side(m.inputs), E = side(m.outputs), name = (p) => p.split(':')[0];
    utypes[mn] = { base: 'box', def: { label: mn, ports: { W, E } }, module: true, dirs: Object.fromEntries([...W.map((p) => [name(p), 'in']), ...E.map((p) => [name(p), 'out'])]) };
  }
  const allTypes = [...TYPES, ...Object.keys(utypes)];

  const ios = Object.create(null);   // name -> { dir: 'in'|'out', width }
  for (const [sec, dir, defs] of [['inputs', 'in', inputs], ['outputs', 'out', outputs]]) {
    for (const [k, v] of Object.entries(defs)) {
      // name: width, or name: {width, label}
      const w = isObj(v) ? v.width : v, label = isObj(v) ? v.label : undefined;
      if (badName(k)) err('bad-name', `'${k}' is not a valid name (no whitespace, '.', ',', ':', '[', ']' or '->')`, [sec, k]);
      if (!okWidth(w)) err('bad-width', `${sec}.${k}: width must be a positive integer, got ${JSON.stringify(w)}`, [sec, k]);
      if (label !== undefined && typeof label !== 'string') err('bad-option', `${sec}.${k}: label must be a string`, [sec, k, 'label']);
      if (isObj(v)) for (const x of Object.keys(v)) if (x !== 'width' && x !== 'label') warn('unknown-key', `${sec}.${k}: unknown key '${x}'`, [sec, k, x], { valid: ['width', 'label'], suggestion: closest(x, ['width', 'label']) });
      if (ios[k]) err('duplicate', `'${k}' is declared as both input and output`, [sec, k]);
      ios[k] = { dir, width: okWidth(w) ? w : 1, ...(typeof label === 'string' && { label: nl(label) }) };
    }
  }
  // clock: implicit (no clk ports) | <name> (a 1-bit input auto-wired to every clocked block's clk port)
  const clock = section('clock', (v) => typeof v === 'string' && (v === 'implicit' || !badName(v)), "'implicit' or the name of a 1-bit clock input", undefined);
  const clockName = clock && clock !== 'implicit' ? clock : null;
  if (clockName) {
    if (!ios[clockName]) ios[clockName] = { dir: 'in', width: 1 };
    else if (ios[clockName].dir !== 'in' || ios[clockName].width !== 1) err('bad-clock', `clock '${clockName}' must be a 1-bit input`, ['clock']);
  }

  const blocks = Object.create(null), dirs = new Map();   // dirs: block -> Map(port -> 'in'|'out'), only for built-in default ports
  for (const [name, b0] of Object.entries(bdefs)) {
    const bp = ['blocks', name];
    if (badName(name)) err('bad-name', `'${name}' is not a valid block name (no whitespace, '.', ',', ':', '[', ']' or '->')`, bp);
    if (ios[name]) err('duplicate', `block '${name}' has the same name as an input/output`, bp);
    if (!isObj(b0)) { err('bad-structure', `block '${name}' must be a mapping with at least 'type'`, bp); continue; }
    const ut = typeof b0.type === 'string' ? utypes[b0.type] : undefined, base = ut ? ut.base : b0.type;
    if (!Object.hasOwn(REGISTRY, base ?? '')) {
      if (!Object.hasOwn(tdefs, b0.type ?? '')) err('block-type', `block '${name}': unknown type '${b0.type}'`, [...bp, 'type'], { valid: allTypes, suggestion: closest(b0.type, allTypes) });
      continue;   // a broken user type is reported on its definition
    }
    checkFields(b0, base, bp, `block '${name}'`, ut?.module ? ['expand'] : []);
    if (ut?.module && b0.expand !== undefined && typeof b0.expand !== 'boolean') err('bad-option', `block '${name}': expand must be true or false`, [...bp, 'expand']);
    const ent = REGISTRY[base], b = { ...ut?.def, ...b0, type: base, ...(ut && { utype: b0.type }) };
    const n = Number.isInteger(b.n) && b.n >= 1 && b.n <= 16 ? b.n : undefined;
    const clk = 'clk' in ent.options && (clock === 'implicit' ? false : clockName ? b.clk !== false : !!b.clk);
    const custom = b.ports !== undefined, args = { ...b, n, clk };
    let raw = custom ? b.ports : ent.ports(args);
    const dm = ut?.dirs && b0.ports === undefined ? ut.dirs : custom ? null : ent.dirs(raw);
    if (dm) dirs.set(name, new Map(Object.entries(dm)));
    if (!isObj(raw)) { err('bad-structure', `block '${name}': ports must be a mapping of side -> [names]`, [...bp, 'ports']); raw = {}; }
    const ports = { W: [], E: [], N: [], S: [] }, seen = new Set(), widths = {};
    for (const [side0, list] of Object.entries(raw)) {
      const sp = [...bp, 'ports', side0];
      const side = 'WENS'.includes(side0) && side0.length === 1 ? side0 : SIDE_ALIAS[side0.toLowerCase()] ?? ('WENS'.includes(side0.toUpperCase()) && side0.length === 1 ? side0.toUpperCase() : null);
      if (!side) { err('port-side', `block '${name}': port side '${side0}' must be W, E, N or S`, sp, { valid: ['W', 'E', 'N', 'S'], suggestion: SIDE_ALIAS[closest(side0, Object.keys(SIDE_ALIAS))] }); continue; }
      const shape = () => err('bad-structure', `block '${name}': ports.${side0} must be a list of port names, e.g. [a, 'b:8', {name: c, width: 4}]`, sp);
      if (!Array.isArray(list)) { shape(); continue; }
      for (const p0 of list) {
        // 'name', 'name:width', {name, width} or {name: width}
        let p = p0, w;
        if (isObj(p0)) [p, w] = 'name' in p0 ? [p0.name, p0.width] : Object.keys(p0).length === 1 ? Object.entries(p0)[0] : [];
        else if (typeof p0 === 'string' && p0.includes(':')) [p, w] = [p0.slice(0, p0.indexOf(':')).trim(), Number(p0.slice(p0.indexOf(':') + 1).trim() || NaN)];
        if (typeof p !== 'string') { shape(); continue; }
        if (w !== undefined && !okWidth(w)) err('bad-width', `block '${name}': port '${p}' width must be a positive integer, got ${JSON.stringify(w)}`, sp);
        else if (w !== undefined) widths[p] = w;
        if (badName(p)) err('bad-name', `block '${name}': '${p}' is not a valid port name (no whitespace, '.', ',', ':', '[', ']' or '->')`, sp);
        if (seen.has(p)) err('duplicate-port', `block '${name}': port '${p}' is declared more than once`, sp);
        seen.add(p);
        ports[side].push(p);
      }
    }
    const fixed = Object.entries(ent.widths?.(args) ?? {}).filter(([p]) => seen.has(p));
    blocks[name] = { ...b, name, ports, widths: { ...Object.fromEntries(fixed), ...widths }, portDirs: dm, label: typeof b.label === 'string' ? nl(b.label) : ent.label?.(name) ?? base };
  }

  const portSet = (bn) => Object.values(blocks[bn].ports).flat();
  const nets = [], lines = [];
  netDefs.forEach((line, i) => {
    const np = ['nets', i], bad = () => err('net-syntax', `net #${i + 1} ${JSON.stringify(line)}: expected 'from -> to[, to2] [: width [label]]'`, np);
    if (isObj(line)) {                                         // unquoted "a -> b : 16" parses as a YAML map
      const e = Object.entries(line);
      if (e.length !== 1 || (e[0][1] !== null && typeof e[0][1] === 'object')) return bad();
      line = `${e[0][0]}: ${e[0][1] ?? ''}`;
    }
    const { line: stripped, style } = parseStyle(line, `net #${i + 1}`, np);
    const m = /^\s*(\S*?)\s*->\s*((?:[^:[]|\[[^\]]*\])*?)\s*(?::\s*(.*))?$/s.exec(stripped);
    if (!m) return bad();
    const [, from, toList, tail = ''] = m;
    const tm = /^(?:([-+]?\d*\.?\d+)(?=\s|$))?\s*(.*)$/s.exec(tail.trim());
    let width = null;
    if (tm[1] !== undefined) {
      width = Number(tm[1]);
      if (!okWidth(width)) { err('bad-width', `net #${i + 1}: width '${tm[1]}' must be a positive integer`, np); width = null; }
    }
    const tos = toList.split(',').map((s) => s.trim());
    if (tos.some((s) => !s)) err('bad-ref', `net #${i + 1}: empty target in '${toList}'`, np);
    lines.push({ from, tos: tos.filter(Boolean), width, label: tm[2] ? nl(tm[2]) : null, index: i + 1, path: np, style });
  });

  // clocked blocks: clk: <name> or top-level clock: <name> wires the clk port unless a net already drives it
  const explicitTo = new Set(lines.flatMap((l) => l.tos));
  for (const b of Object.values(blocks)) {
    if (!('clk' in REGISTRY[b.type].options) || !portSet(b.name).includes('clk')) continue;
    const src = typeof b.clk === 'string' ? b.clk : clockName, to = `${b.name}.clk`;
    if (src && !explicitTo.has(to)) lines.push({ from: src, tos: [to], width: null, label: null, index: `${to} (auto)`, path: typeof b.clk === 'string' ? ['blocks', b.name, 'clk'] : ['clock'] });
  }

  const used = new Set(), driven = new Set();
  const resolve = (ref, role, n, report) => {                 // true if the endpoint is valid; strips a [hi:lo] / [bit] slice into n.fs / n.ts
    const e = report ? err : () => {};
    const sm = /^(.*?)\[(\d+)(?::(\d+))?\]$/.exec(ref);
    if (sm) {
      const hi = Number(sm[2]), lo = Number(sm[3] ?? sm[2]);
      if (lo > hi) { e('bad-slice', `net #${n.index}: slice '${ref}' must be [hi:lo] with hi >= lo`, n.path); return false; }
      ref = sm[1];
      n[role === 'from' ? 'fs' : 'ts'] = { hi, lo, text: sm[3] === undefined ? `[${hi}]` : `[${hi}:${lo}]` };
    } else if (/[[\]]/.test(ref)) { e('bad-slice', `net #${n.index}: '${ref}' has a malformed slice; use name[7:0] or name[3]`, n.path); return false; }
    n[role] = ref;
    const parts = ref.split('.');
    if (parts.length > 2 || parts.some((p) => !p) || /\s|->/.test(ref)) { e('bad-ref', `net #${n.index}: '${ref}' is not 'name' or 'block.port'`, n.path); return false; }
    const [bn, pn] = parts;
    if (pn === undefined) {
      const io = ios[bn];
      if (!io) { e('unknown-endpoint', `net #${n.index}: '${ref}' is neither a declared input/output nor 'block.port'`, n.path, { valid: Object.keys(ios), suggestion: closest(bn, Object.keys(ios)) }); return false; }
      if ((role === 'from') !== (io.dir === 'in')) { e('io-direction', `net #${n.index}: '${ref}' is an ${io.dir}put and cannot be a ${role === 'from' ? 'source' : 'target'}`, n.path); return false; }
      used.add(bn);
      return true;
    }
    if (!blocks[bn]) { e('unknown-block', `net #${n.index}: no block '${bn}'`, n.path, { valid: Object.keys(blocks), suggestion: closest(bn, Object.keys(blocks)) }); return false; }
    if (!portSet(bn).includes(pn)) { e('unknown-port', `net #${n.index}: block '${bn}' has no port '${pn}'`, n.path, { valid: portSet(bn), suggestion: closest(pn, portSet(bn)) }); return false; }
    const d = dirs.get(bn)?.get(pn);
    if (d && d !== (role === 'from' ? 'out' : 'in')) { e('direction', `net #${n.index}: '${ref}' is an ${d}put port and cannot be a ${role === 'from' ? 'source' : 'target'}`, n.path); return false; }
    used.add(ref);
    return true;
  };
  for (const l of lines) {
    l.tos.forEach((to, k) => {
      const n = { from: l.from, to, width: l.width, label: l.label, index: l.index, path: l.path, line: l };
      const a = resolve(l.from, 'from', n, k === 0), b = resolve(to, 'to', n, true);
      // shortcut: multi-driver compares refs textually, so overlapping slices (x[7:0], x[3:0]) are not caught
      if (b && driven.has(to)) err('multi-driver', `net #${n.index}: '${to}' is driven by more than one net`, n.path);
      if (b) driven.add(to);
      n.ok = a && b;
      nets.push(n);
    });
    if (!l.tos.length) resolve(l.from, 'from', { ...l }, true);
  }

  // width inference: known port widths (ios, declared, fixed by the type) flow along nets, then through widthGroups, to a fixed point
  const pw = new Map(Object.entries(ios).map(([k, io]) => [k, io.width]));
  for (const b of Object.values(blocks)) for (const [p, w] of Object.entries(b.widths)) pw.set(`${b.name}.${p}`, w);
  const ok = nets.filter((n) => n.ok), sw = (n, r) => { const sl = n[r === 'from' ? 'fs' : 'ts']; return sl ? sl.hi - sl.lo + 1 : pw.get(n[r]); };
  const fill = (ref, w) => (w == null || pw.has(ref) ? false : (pw.set(ref, w), true));
  for (let more = true; more;) {
    more = false;
    for (let ch = true; ch;) {
      ch = false;
      for (const n of ok) {
        const k = n.width ?? sw(n, 'from') ?? sw(n, 'to');
        if (!n.fs) ch = fill(n.from, k) || ch;
        if (!n.ts) ch = fill(n.to, k) || ch;
      }
    }
    for (const b of Object.values(blocks)) for (const g of REGISTRY[b.type].widthGroups?.(b) ?? []) {
      const refs = g.filter((p) => portSet(b.name).includes(p)).map((p) => `${b.name}.${p}`), k = refs.map((r) => pw.get(r)).find((w) => w != null);
      for (const r of refs) more = fill(r, k) || more;
    }
  }
  const reported = new Set();
  for (const n of nets) {
    const f = n.ok ? sw(n, 'from') : null, t = n.ok ? sw(n, 'to') : null, x = n.width, ft = n.line.from, tt = n.to + (n.ts?.text ?? '');
    for (const [r, sl, txt] of [[n.from, n.fs, ft], [n.to, n.ts, tt]]) {
      if (n.ok && sl && pw.has(r) && sl.hi >= pw.get(r)) err('bad-slice', `net #${n.index}: '${txt}' is out of range; '${r}' is ${pw.get(r)} bits wide`, n.path);
    }
    const msg = x != null && f != null && x !== f ? `'${ft}' is ${f} bits wide but the net says ${x}`
      : x != null && t != null && x !== t ? `'${tt}' is ${t} bits wide but the net says ${x}`
        : f != null && t != null && f !== t ? `'${ft}' is ${f} bits wide but '${tt}' is ${t}` : null;
    if (msg && !reported.has(msg)) { reported.add(msg); err('width-mismatch', `net #${n.index}: ${msg}`, n.path); }
    n.width = x ?? f ?? t;
    if (n.width == null) {
      n.width = 1;
      if (n.ok && !reported.has(n.line)) { reported.add(n.line); warn('width-unknown', `net #${n.index}: no width is known for '${ft}' -> '${tt}'; assuming 1 (add ': width' or a port width like 'name:8')`, n.path); }
    }
  }
  const pn = (r) => r.split('.').at(-1);
  const role = (n) => (pn(n.from) === 'clk' || pn(n.to) === 'clk' || n.from === clockName ? 'clock' : pn(n.from) === 'rst' || pn(n.to) === 'rst' ? 'reset' : null);
  nets.forEach((n, i) => {
    const r = n.ok && role(n);
    nets[i] = { from: n.from, to: n.to, width: n.width, label: n.label, index: n.index, ...(n.fs && { fromSlice: n.fs.text }), ...(n.ts && { toSlice: n.ts.text }), ...(r && { role: r }), ...(n.line.style && { style: n.line.style }) };
  });
  for (const b of Object.values(blocks)) b.widths = Object.fromEntries(Object.values(b.ports).flat().filter((p) => pw.has(`${b.name}.${p}`)).map((p) => [p, pw.get(`${b.name}.${p}`)]));
  for (const [name, io] of Object.entries(ios)) if (!used.has(name)) warn('unused-io', `${io.dir}put '${name}' is not connected to any net`, [io.dir === 'in' ? 'inputs' : 'outputs', name]);
  for (const b of Object.values(blocks)) for (const [side, list] of Object.entries(b.ports)) for (const p of list) {
    if (!used.has(`${b.name}.${p}`)) warn('unconnected-port', `block '${b.name}': port '${p}' is not connected to any net`, ['blocks', b.name, 'ports', side]);
  }
  const layoutOut = parseLayout(Object.keys(ios).length + Object.keys(blocks).length);
  const { groups, parent } = parseGroups([...Object.keys(blocks), ...Object.keys(ios)], bdefs, 'block or input/output', 'block, input/output or group');

  if (!Object.keys(ios).length && !Object.keys(blocks).length && !Object.keys(bdefs).length) err('empty-spec', 'the spec declares no inputs, outputs or blocks', []);

  return {
    model: { mode: 'datapath', title: root.title ?? null, ios, blocks, nets, theme, layout: layoutOut, groups, parent: Object.fromEntries(parent) },
    errors: diags.filter((d) => d.severity === 'error'),
    warnings: diags.filter((d) => d.severity === 'warning'),
  };
}
