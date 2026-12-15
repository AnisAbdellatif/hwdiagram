// Canonical YAML formatter and unambiguous auto-fixer for rtldraw specs.
// Mutates the yaml Document AST in place so comments and quoting are preserved.
import YAML from 'yaml';
import { REGISTRY } from './registry.mjs';
import {
  TOP_ORDER, DATAPATH_KEYS, FSM_KEYS, MODULE_KEYS, LAYOUT_KEYS, GROUP_KEYS, STATE_KEYS,
  COMMON_KEYS, TYPE_COMMON_KEYS, SIDES, sideOf, lev, fmtPath,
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

function fixKeyTypos(map, validKeys, path, fixes) {
  const existing = new Set(map.items.map(scalarKey).filter((k) => k !== null));
  for (const p of map.items) {
    const k = scalarKey(p);
    if (k === null || p.key.anchor || k.length <= 1 || validKeys.includes(k)) continue;
    const matches = validKeys.filter((v) => v.length > 1 && lev(k, v) === 1);
    if (matches.length === 1 && !existing.has(matches[0])) {
      const target = matches[0];
      p.key.value = target;
      existing.delete(k);
      existing.add(target);
      fixes.push({ code: 'fix-key-typo', path: fmtPath([...path, k]), message: `renamed '${k}' to '${target}'` });
    }
  }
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
    const base = Object.hasOwn(REGISTRY, name) ? name : bases.get(name) ?? null;
    for (const t of seen) bases.set(t, base);
    return base;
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

function normalizeStyle(body) {
  return body
    .split(',')
    .map((x) => x.trim().replace(/\s*=\s*/, '='))
    .filter(Boolean)
    .join(', ');
}

function normalizeConnectionString(str, isTransition) {
  let style = null;
  const stripped = str.replace(/\s*\{([^{}]*)\}\s*$/, (_, body) => {
    style = normalizeStyle(body);
    return '';
  });
  let out;
  if (isTransition) {
    const m = /^\s*(\S+?)\s*->\s*([^:\s]+)\s*(?::\s*(.*))?$/s.exec(stripped);
    if (!m) return str;
    const [, from, to, tail = ''] = m;
    const trimmed = tail.trim();
    out = `${from} -> ${to}${trimmed ? ` : ${trimmed}` : ''}`;
  } else {
    const m = /^\s*(\S+?)\s*->\s*((?:[^:[]|\[[^\]]*\])*?)\s*(?::\s*(.*))?$/s.exec(stripped);
    if (!m) return str;
    const [, from, toList, tail = ''] = m;
    const tos = toList.split(',').map((s) => s.trim());
    if (!tos.length || tos.some((s) => !s)) return str;
    const trimmed = tail.trim();
    out = `${from} -> ${tos.join(', ')}${trimmed ? ` : ${trimmed}` : ''}`;
  }
  if (style !== null) out += ` {${style}}`;
  return out;
}

function normalizeConnections(seq, sectionName, path, fix, fixes) {
  const isTransition = sectionName === 'transitions';
  for (let i = 0; i < seq.items.length; i++) {
    const item = seq.items[i];
    if (YAML.isMap(item) && item.items.length === 1) {
      const pair = item.items[0];
      if (string(pair.key)?.includes('->') && !item.anchor && !pair.key.anchor && !pair.value?.anchor && (pair.value === null || YAML.isScalar(pair.value))) {
        const k = String(pair.key.value ?? '');
        const v = pair.value?.value == null ? '' : String(pair.value.value);
        const normalized = normalizeConnectionString(`${k}: ${v}`, isTransition);
        const scalar = new YAML.Scalar(normalized);
        scalar.commentBefore = item.commentBefore ?? pair.key.commentBefore ?? null;
        scalar.comment = item.comment ?? pair.value?.comment ?? pair.key.comment ?? null;
        seq.items[i] = scalar;
        if (fix) {
          fixes.push({
            code: 'quote-net',
            path: fmtPath([...path, sectionName, i]),
            message: `quoted unquoted ${isTransition ? 'transition' : 'net'} as string`,
          });
        }
      }
    } else if (!item?.anchor && string(item) !== null) {
      const normalized = normalizeConnectionString(item.value, isTransition);
      if (normalized !== item.value) item.value = normalized;
    }
  }
}

function rootKeys(root) {
  const mode = string(value(root, 'mode'));
  const fsm = mode === 'fsm' || (mode !== 'datapath' && FSM_KEYS.some(k => getPair(root, k)));
  return TOP_ORDER.filter(k => !(fsm ? DATAPATH_KEYS : FSM_KEYS).includes(k));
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
  const resolve = typeResolver(types);
  for (const section of ['types', 'blocks']) {
    const isType = section === 'types';
    for (const p of isType ? defs : entries(value(root, section))) {
      if (!YAML.isMap(p.value)) continue;
      const name = scalarKey(p), here = [...path, section, name];
      if (fix) {
        if (!isType) fixKeyTypos(p.value, ['type'], here, fixes);
        const type = isType ? name : string(value(p.value, 'type'));
        const instance = !isType && modules.has(type);
        const base = instance ? 'box' : resolve(type);
        // An unknown type may come from config. Its options must remain intact.
        if (base) {
          const common = isType ? TYPE_COMMON_KEYS : COMMON_KEYS;
          fixKeyTypos(p.value, [...common, ...Object.keys(REGISTRY[base].options), ...(instance ? ['expand'] : [])], here, fixes);
        }
      }
      const ports = value(p.value, 'ports');
      if (YAML.isMap(ports)) normalizePorts(ports, [...here, 'ports'], fix, fixes);
    }
  }

  if (fix) {
    const layout = value(root, 'layout');
    if (!path.length && YAML.isMap(layout)) fixKeyTypos(layout, LAYOUT_KEYS, ['layout'], fixes);
    for (const [section, valid] of [['groups', GROUP_KEYS], ['states', STATE_KEYS]]) {
      for (const p of entries(value(root, section))) {
        if (YAML.isMap(p.value)) fixKeyTypos(p.value, valid, [...path, section, scalarKey(p)], fixes);
      }
    }
  }
  for (const section of ['nets', 'transitions']) {
    const seq = value(root, section);
    if (YAML.isSeq(seq)) normalizeConnections(seq, section, path, fix, fixes);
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
