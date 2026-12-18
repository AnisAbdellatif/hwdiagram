// Canonical YAML formatter and unambiguous auto-fixer for hwdiagram specs.
// Mutates the yaml Document AST in place so comments and quoting are preserved.
import YAML from 'yaml';
import { REGISTRY } from './registry.mjs';
import {
  TOP_ORDER, DATAPATH_KEYS, FSM_KEYS, TIMING_KEYS, BITFIELD_KEYS, REGISTER_KEYS, FIELD_KEYS,
  TIME_KEYS, SIGNAL_KEYS, MARKER_KEYS, SPAN_KEYS, ARROW_KEYS,
  MODULE_KEYS, LAYOUT_KEYS, GROUP_KEYS, STATE_KEYS,
  COMMON_KEYS, TYPE_COMMON_KEYS, SIDES, sideOf, lev, fmtPath, badName, okWidth, splitTopLevelCommas,
} from './grammar.mjs';

const scalarKey = (pair) => (YAML.isScalar(pair.key) && typeof pair.key.value === 'string' ? pair.key.value : null);
const getPair = (map, key) => map.items.find((p) => scalarKey(p) === key);

const value = (map, key) => getPair(map, key)?.value;
const string = (node) => YAML.isScalar(node) && typeof node.value === 'string' ? node.value : null;
const entries = (node) => YAML.isMap(node) ? node.items.filter(p => scalarKey(p) !== null) : [];

function reorderMap(map, order) {
  // Moving an alias before its anchor makes the document impossible to serialize.
  let hasAlias = false;
  YAML.visit(map, { Alias() { hasAlias = true; return YAML.visit.BREAK; } });
  if (hasAlias) return;
  const rank = new Map(order.map((k, i) => [k, i]));
  const indexed = map.items.map((item, idx) => ({ item, idx, r: rank.get(scalarKey(item)) ?? order.length }));
  indexed.sort((a, b) => a.r - b.r || a.idx - b.idx);
  map.items = indexed.map((x) => x.item);
}

function fixKeyTypos(map, validKeys, path, fixes, aliases = {}) {
  const existing = new Set(map.items.map(scalarKey).filter((k) => k !== null));
  for (const p of map.items) {
    const k = scalarKey(p);
    if (k === null || p.key.anchor || k.length <= 1 || validKeys.includes(k)) continue;
    const synonym = Object.hasOwn(aliases, k) && aliases[k];
    if (synonym === 'n' && !(Number.isInteger(p.value?.value) && p.value.value >= 1 && p.value.value <= 16)) continue;
    if (synonym === 'en' && typeof p.value?.value !== 'boolean') continue;
    const matches = synonym ? validKeys.filter(v => v === synonym) : validKeys.filter(v => v.length > 1 && lev(k, v) === 1);
    if (matches.length === 1 && !existing.has(matches[0])) {
      const target = matches[0];
      p.key.value = target;
      existing.delete(k);
      existing.add(target);
      fixes.push({ code: synonym ? 'option-alias' : 'fix-key-typo', path: fmtPath([...path, k]), message: `renamed '${k}' to '${target}'` });
    }
  }
}

const typeAliases = new Map([
  ['register', 'reg'], ['flipflop', 'dff'], ['multiplexer', 'mux'], ['demultiplexer', 'demux'],
]);

function fixType(node, path, types, modules, fixes) {
  const name = string(node), target = typeAliases.get(name);
  if (!target || node.anchor || types.has(name) || modules.has(name)) return;
  node.value = target;
  fixes.push({ code: 'type-alias', path: fmtPath(path), message: `renamed '${name}' to '${target}'` });
}

function fixInputs(root, path, fixes) {
  const pair = getPair(root, 'inputs'), seq = pair?.value;
  if (!YAML.isSeq(seq) || seq.anchor) return;
  const names = seq.items.map(string);
  if (names.some(n => !n || badName(n)) || new Set(names).size !== names.length) return;
  const map = new YAML.YAMLMap();
  map.flow = seq.flow;
  map.comment = seq.comment;
  map.commentBefore = seq.commentBefore;
  map.items = seq.items.map(key => new YAML.Pair(key, new YAML.Scalar(1)));
  pair.value = map;
  fixes.push({ code: 'input-list', path: fmtPath([...path, 'inputs']), message: 'assigned one bit to each input' });
}

// Index once per scope. Cache failed lookups and cycles as well as entire resolved chains.
function typeResolver(types) {
  const bases = new Map();
  return (name) => {
    const seen = new Set();
    while (types.has(name) && !bases.has(name) && !seen.has(name)) {
      seen.add(name);
      const def = types.get(name);
      const ext = YAML.isMap(def) ? value(def, 'extends') : null;
      name = ext === undefined ? 'box' : string(ext);
    }
    let resolved = Object.hasOwn(REGISTRY, name) ? { base: name, defaults: {} } : bases.get(name) ?? null;
    for (const t of [...seen].reverse()) {
      if (resolved) resolved = { base: resolved.base, defaults: { ...resolved.defaults, ...options(types.get(t)) } };
      bases.set(t, resolved);
    }
    return resolved;
  };
}

function portName(node) {
  if (string(node) !== null) return node.value.split(':', 1)[0].trim();
  if (YAML.isMap(node)) return string(value(node, 'name')) ?? (node.items.length === 1 ? scalarKey(node.items[0]) : null);
  return null;
}

function normalizePorts(portsMap, path, fix, fixes) {
  const existing = new Set(portsMap.items.map(scalarKey).filter((k) => k !== null));
  for (const p of portsMap.items) {
    const raw = scalarKey(p);
    if (raw === null) continue;
    const side = sideOf(raw);
    if (!SIDES.includes(side) || p.key.anchor) continue;
    const canonical = fix || raw.length === 1 ? side : raw.toLowerCase();
    if (canonical && raw !== canonical && !existing.has(canonical)) {
      p.key.value = canonical;
      existing.delete(raw);
      existing.add(canonical);
      if (fix) fixes.push({ code: 'normalize-side', path: fmtPath([...path, raw]), message: `normalized port side '${raw}' to '${canonical}'` });
    }
  }
  reorderMap(portsMap, SIDES);
  if (!fix) return;

  const seen = new Set();
  for (const p of portsMap.items) {
    const side = scalarKey(p);
    if (!SIDES.includes(sideOf(side))) continue;
    const sp = [...path, side];
    if (YAML.isScalar(p.value) && typeof p.value.value === 'string' && p.value.value.trim() !== '') {
      const val = p.value.value;
      const item = p.value;
      const seq = new YAML.YAMLSeq();
      seq.flow = true;
      seq.comment = item.comment ?? null;
      item.comment = null;
      seq.items.push(item);
      p.value = seq;
      fixes.push({ code: 'wrap-port-list', path: fmtPath(sp), message: `wrapped single port '${val}' in a list` });
    }
    if (YAML.isSeq(p.value)) {
      const kept = [];
      for (const item of p.value.items) {
        const name = portName(item);
        if (name) {
          if (seen.has(name) && !item.anchor) {
            fixes.push({ code: 'dedupe-port', path: fmtPath(sp), message: `removed duplicate port '${name}'` });
            continue;
          }
          seen.add(name);
        }
        kept.push(item);
      }
      p.value.items = kept;
    }
  }
}

// Keep the AST for custom ports, which may be in any of four declaration forms.
function options(map) {
  return Object.fromEntries(entries(map).map(p => [scalarKey(p), scalarKey(p) === 'ports' ? p.value : p.value?.toJSON()]));
}

function endpointIndex(root, resolve, modules, transition) {
  const names = new Set(), folded = new Map();
  function add(name) {
    if (!name || names.has(name)) return;
    names.add(name);
    const key = name.toLowerCase();
    folded.set(key, folded.has(key) ? null : name);
  }
  const ios = (scope, prefix = '') => {
    for (const k of ['inputs', 'outputs']) for (const p of entries(value(scope, k))) add(prefix + scalarKey(p));
  };
  if (transition) {
    for (const p of entries(value(root, 'states'))) add(scalarKey(p));
  } else {
    ios(root);
    const clock = string(value(root, 'clock'));
    if (clock && clock !== 'implicit') add(clock);
    for (const p of entries(value(root, 'blocks'))) {
      if (!YAML.isMap(p.value)) continue;
      const prefix = scalarKey(p) + '.', type = string(value(p.value, 'type'));
      const resolved = resolve(type), args = { ...resolved?.defaults, ...options(p.value) };
      if (args.ports !== undefined) {
        for (const side of entries(args.ports)) if (YAML.isSeq(side.value)) {
          for (const item of side.value.items) {
            const name = portName(item);
            if (name) add(prefix + name);
          }
        }
      } else if (YAML.isMap(modules.get(type))) ios(modules.get(type), prefix);
      else if (resolved) {
        const entry = REGISTRY[resolved.base];
        if (clock === 'implicit' && entry.options.clk) args.clk = false;
        else if (clock && clock !== 'implicit' && args.clk !== false && entry.options.clk) args.clk = true;
        for (const name of Object.values(entry.ports(args)).flat()) add(prefix + name);
      }
    }
  }
  return name => names.has(name) ? name : folded.get(name.toLowerCase()) ?? name;
}

function repairEndpoint(ref, lookup, report) {
  const slice = /\[(\d+)(?::(\d+))?\]$/.exec(ref);
  const name = slice ? ref.slice(0, slice.index) : ref;
  const match = lookup(name);
  if (name !== match) report('endpoint-case', `corrected '${name}' to '${match}'`);
  if (!slice) return match;
  const [, hi, lo] = slice;
  if (Number.isSafeInteger(+lo) && Number.isSafeInteger(+hi) && +lo > +hi) {
    report('reverse-slice', `reversed '${slice[0]}' to '[${lo}:${hi}]'`);
    return `${match}[${lo}:${hi}]`;
  }
  return match + slice[0];
}

function objectNet(item) {
  // A scalar cannot preserve field-level comments or nested anchors.
  let unsafe = false;
  YAML.visit(item, (_, node) => {
    if (node !== item && (node?.anchor || node?.comment || node?.commentBefore)) {
      unsafe = true;
      return YAML.visit.BREAK;
    }
  });
  if (unsafe) return;
  if (item.items.some(p => !['from', 'to', 'width', 'label'].includes(scalarKey(p)))) return;
  const src = string(value(item, 'from')), to = value(item, 'to');
  const targets = YAML.isSeq(to) ? to.items.map(string) : [string(to)];
  const width = value(item, 'width'), label = value(item, 'label');
  if (!targets.length || [src, ...targets].some(s => !s || !/^[^\s,:\[\]{}]+(?:\[\d+(?::\d+)?\])?$/.test(s) || s.includes('->'))) return;
  if (width && (!YAML.isScalar(width) || !okWidth(width.value))) return;
  if (label && (!string(label)?.trim() || /\{[^{}]*\}\s*$/.test(label.value) ||
      (!width && /^[-+]?\d*\.?\d+(?:\s|$)/.test(label.value.trim())))) return;
  const tail = [width?.value, label?.value].filter(v => v !== undefined).join(' ');
  return `${src} -> ${targets.join(', ')}${tail ? ' : ' + tail : ''}`;
}

const STYLE_WORDS = ['dashed', 'bidir', 'thick'];

function normalizeStyle(body) {
  return splitTopLevelCommas(body)
    .map((x) => x.trim().replace(/\s*=\s*/, '='))
    .filter(Boolean)
    .join(', ');
}

function normalizeConnectionString(str, isTransition, lookup, report) {
  const alternate = lookup && !str.includes('->') && str.split('=>').length === 2;
  const endpoint = ref => lookup ? repairEndpoint(ref, lookup, report) : ref;
  let style = null;
  const stripped = (alternate ? str.replace('=>', '->') : str).replace(/\s*\{([^{}]*)\}\s*$/, (all, body, off, whole) => {
    const items = splitTopLevelCommas(body).map((x) => x.trim()).filter(Boolean);
    // Match spec.mjs: after ': label', braces without style words are label text (e.g. Verilog {hdr, data}).
    if (whole.slice(0, off).replace(/\[[^\]]*\]/g, '').includes(':')
      && !items.some((it) => STYLE_WORDS.includes(it) || /^colou?r\s*=/.test(it))) return all;
    style = normalizeStyle(body);
    return '';
  });
  let out;
  if (isTransition) {
    const m = /^\s*(\S+?)\s*->\s*([^:\s]+)\s*(?::\s*(.*))?$/s.exec(stripped);
    if (!m) return str;
    const [, from, to, tail = ''] = m;
    const trimmed = tail.trim();
    out = `${endpoint(from)} -> ${endpoint(to)}${trimmed ? ` : ${trimmed}` : ''}`;
  } else {
    const m = /^\s*(\S+?)\s*->\s*((?:[^:[]|\[[^\]]*\])*?)\s*(?::\s*(.*))?$/s.exec(stripped);
    if (!m) return str;
    const [, from, toList, tail = ''] = m;
    const tos = toList.split(',').map((s) => s.trim());
    if (!tos.length || tos.some((s) => !s)) return str;
    const trimmed = tail.trim();
    out = `${endpoint(from)} -> ${tos.map(endpoint).join(', ')}${trimmed ? ` : ${trimmed}` : ''}`;
  }
  if (alternate) report('fix-arrow', "replaced '=>' with '->'");
  if (style !== null) out += ` {${style}}`;
  return out;
}

function normalizeConnections(seq, sectionName, path, fixes, lookup) {
  const isTransition = sectionName === 'transitions';
  for (const [i, item] of seq.items.entries()) {
    if (item?.anchor) continue;
    const report = (code, message) => fixes.push({ code, path: fmtPath([...path, sectionName, i]), message });
    if (YAML.isMap(item)) {
      let raw;
      const [pair] = item.items;
      if (item.items.length === 1 && !pair.key?.anchor && !pair.value?.anchor &&
          (string(pair.key)?.includes('->') || (lookup && string(pair.key)?.includes('=>'))) &&
          (pair.value === null || YAML.isScalar(pair.value))) {
        raw = `${pair.key.value}: ${pair.value?.value ?? ''}`;
        if (lookup) report('quote-net', `quoted unquoted ${isTransition ? 'transition' : 'net'} as string`);
      } else if (lookup && !isTransition) {
        raw = objectNet(item);
        if (raw) report('object-net', 'converted from/to mapping to a net string');
      }
      if (!raw) continue;
      const scalar = new YAML.Scalar(normalizeConnectionString(raw, isTransition, lookup, report));
      scalar.commentBefore = item.commentBefore ?? pair.key.commentBefore ?? null;
      scalar.comment = item.comment ?? pair.value?.comment ?? pair.key.comment ?? null;
      seq.items[i] = scalar;
    } else if (string(item) !== null) {
      item.value = normalizeConnectionString(item.value, isTransition, lookup, report);
    }
  }
}

function rootKeys(root) {
  const mode = string(value(root, 'mode'));
  const fsm = mode === 'fsm' || (!mode && FSM_KEYS.some(k => getPair(root, k)));
  if (fsm) return TOP_ORDER.filter(k => !DATAPATH_KEYS.includes(k) && !TIMING_KEYS.includes(k) && !BITFIELD_KEYS.includes(k));
  const timing = mode === 'timing' || (!mode && TIMING_KEYS.some(k => getPair(root, k)));
  if (timing) return TOP_ORDER.filter(k => !DATAPATH_KEYS.includes(k) && !FSM_KEYS.includes(k) && !BITFIELD_KEYS.includes(k));
  const bitfield = mode === 'bitfield' || (!mode && BITFIELD_KEYS.some(k => getPair(root, k)));
  if (bitfield) return TOP_ORDER.filter(k => !DATAPATH_KEYS.includes(k) && !FSM_KEYS.includes(k) && !TIMING_KEYS.includes(k));
  return TOP_ORDER.filter(k => !FSM_KEYS.includes(k) && !TIMING_KEYS.includes(k) && !BITFIELD_KEYS.includes(k));
}

function formatScope(root, path, fix, fixes, parentTypes = new Map(), modules = new Map()) {
  const keys = path.length ? MODULE_KEYS : rootKeys(root);
  if (fix) fixKeyTypos(root, keys, path, fixes);
  reorderMap(root, TOP_ORDER);
  if (!path.length) modules = new Map(entries(value(root, 'modules')).map(p => [scalarKey(p), p.value]));

  const types = new Map(parentTypes);
  const defs = entries(value(root, 'types'));
  for (const p of defs) {
    const name = scalarKey(p);
    types.set(name, p.value);
    // Resolve only after repairing all inheritance links, including forward references.
    if (fix && YAML.isMap(p.value)) fixKeyTypos(p.value, ['extends'], [...path, 'types', name], fixes);
  }
  if (fix) {
    fixInputs(root, path, fixes);
    for (const p of defs) if (YAML.isMap(p.value)) {
      fixType(value(p.value, 'extends'), [...path, 'types', scalarKey(p), 'extends'], types, modules, fixes);
    }
  }
  const resolve = typeResolver(types);
  for (const section of ['types', 'blocks']) {
    const isType = section === 'types';
    for (const p of isType ? defs : entries(value(root, section))) {
      if (!YAML.isMap(p.value)) continue;
      const name = scalarKey(p), here = [...path, section, name];
      if (fix) {
        if (!isType) {
          fixKeyTypos(p.value, ['type'], here, fixes);
          fixType(value(p.value, 'type'), [...here, 'type'], types, modules, fixes);
        }
        const type = isType ? name : string(value(p.value, 'type'));
        const instance = !isType && modules.has(type);
        const base = instance ? 'box' : resolve(type)?.base;
        // An unknown type may come from config. Its options must remain intact.
        if (base) {
          const common = isType ? TYPE_COMMON_KEYS : COMMON_KEYS;
          const aliases = { enable: 'en', reset: 'rst', clock: 'clk' };
          if (base === 'mux') aliases.inputs = 'n';
          if (base === 'demux') aliases.outputs = 'n';
          fixKeyTypos(p.value, [...common, ...Object.keys(REGISTRY[base].options), ...(instance ? ['expand'] : [])], here, fixes, aliases);
        }
      }
      const ports = value(p.value, 'ports');
      if (YAML.isMap(ports)) normalizePorts(ports, [...here, 'ports'], fix, fixes);
    }
  }

  if (fix) {
    const layout = value(root, 'layout');
    if (!path.length && YAML.isMap(layout)) fixKeyTypos(layout, LAYOUT_KEYS, ['layout'], fixes);
    for (const [section, valid] of [['groups', GROUP_KEYS], ['states', STATE_KEYS], ['signals', SIGNAL_KEYS]]) {
      for (const p of entries(value(root, section))) {
        if (YAML.isMap(p.value)) fixKeyTypos(p.value, valid, [...path, section, scalarKey(p)], fixes);
      }
    }
    const timeMap = value(root, 'time');
    if (!path.length && YAML.isMap(timeMap)) fixKeyTypos(timeMap, TIME_KEYS, ['time'], fixes);
    for (const [section, valid] of [['markers', MARKER_KEYS], ['spans', SPAN_KEYS], ['arrows', ARROW_KEYS], ['fields', FIELD_KEYS]]) {
      const seq = value(root, section);
      if (!path.length && YAML.isSeq(seq)) seq.items.forEach((it, idx) => {
        if (YAML.isMap(it)) fixKeyTypos(it, valid, [section, idx], fixes);
      });
    }
    const regs = value(root, 'registers');
    if (!path.length && (YAML.isSeq(regs) || YAML.isMap(regs))) {
      const regItems = YAML.isSeq(regs)
        ? regs.items.map((it, idx) => [idx, it])
        : entries(regs).map((p) => [scalarKey(p), p.value]);
      for (const [rk, rv] of regItems) {
        if (!YAML.isMap(rv)) continue;
        fixKeyTypos(rv, REGISTER_KEYS, ['registers', rk], fixes);
        const fseq = value(rv, 'fields');
        if (YAML.isSeq(fseq)) fseq.items.forEach((it, idx) => {
          if (YAML.isMap(it)) fixKeyTypos(it, FIELD_KEYS, ['registers', rk, 'fields', idx], fixes);
        });
      }
    }
  }
  for (const section of ['nets', 'transitions']) {
    const seq = value(root, section);
    if (YAML.isSeq(seq)) {
      const lookup = fix && endpointIndex(root, resolve, modules, section === 'transitions');
      normalizeConnections(seq, section, path, fixes, lookup);
    }
  }
  if (!path.length) for (const [name, body] of modules) {
    if (YAML.isMap(body)) formatScope(body, ['modules', name], fix, fixes, types, modules);
  }
}

export function formatSpec(input, { fix = false } = {}) {
  const fail = (errors) => ({
    ok: false, text: input, changed: false, fixes: [],
    errors: errors.map(e => ({
      code: 'yaml', severity: 'error', message: e.message, path: '',
      line: e.linePos?.[0]?.line ?? null, col: e.linePos?.[0]?.col ?? null,
    })),
  });
  try {
    const doc = YAML.parseDocument(input, { lineCounter: new YAML.LineCounter() });
    if (doc.errors.length) return fail(doc.errors);
    if (!YAML.isMap(doc.contents)) return { ok: true, text: input, changed: false, fixes: [] };
    const fixes = [];
    formatScope(doc.contents, [], fix, fixes);
    const text = doc.toString({ indent: 2, lineWidth: 120 });
    return { ok: true, text, changed: text !== input, fixes };
  } catch (e) {
    return fail([e]);
  }
}
