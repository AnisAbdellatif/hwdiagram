// Canonical YAML formatter and unambiguous auto-fixer for rtldraw specs.
// Mutates the yaml Document AST in place so comments and quoting are preserved.
import YAML from 'yaml';
import { REGISTRY } from './registry.mjs';

const TOP_ORDER = ['title', 'mode', 'theme', 'clock', 'layout', 'types', 'modules', 'inputs', 'outputs', 'blocks', 'nets', 'states', 'transitions', 'groups'];
const LAYOUT_KEYS = ['direction', 'spacing', 'density', 'elk'];
const GROUP_KEYS = ['label', 'members', 'groups', 'fill', 'stroke', 'dash'];
const STATE_KEYS = ['label', 'outputs', 'initial', 'accepting', 'shape', 'fill', 'stroke', 'dash', 'layer'];
const COMMON_KEYS = ['type', 'label', 'ports', 'fill', 'stroke', 'dash', 'size', 'layer'];
const TYPE_COMMON_KEYS = ['extends', 'label', 'ports', 'fill', 'stroke', 'dash', 'size', 'layer'];
const SIDE_ORDER = ['W', 'E', 'N', 'S'];
const SIDE_MAP = { w: 'W', west: 'W', e: 'E', east: 'E', n: 'N', north: 'N', s: 'S', south: 'S' };

const lev = (a, b) => {
  let p = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = c;
  }
  return p[b.length];
};

const fmtPath = (p) => p.map((k, i) => (typeof k === 'number' ? `[${k}]` : i ? `.${k}` : k)).join('');
const scalarKey = (pair) => (YAML.isScalar(pair.key) && typeof pair.key.value === 'string' ? pair.key.value : null);
const getPair = (map, key) => map.items.find((p) => scalarKey(p) === key);

function reorderMap(map, order) {
  const rank = new Map(order.map((k, i) => [k, i]));
  const indexed = map.items.map((item, idx) => ({ item, idx, r: rank.get(scalarKey(item)) ?? order.length }));
  indexed.sort((a, b) => a.r - b.r || a.idx - b.idx);
  map.items = indexed.map((x) => x.item);
}

function fixKeyTypos(map, validKeys, path, fixes) {
  const existing = new Set(map.items.map(scalarKey).filter((k) => k !== null));
  for (const p of map.items) {
    const k = scalarKey(p);
    if (k === null || k.length <= 1 || validKeys.includes(k)) continue;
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

function resolveBaseType(typeName, typesMap) {
  if (!typeName) return null;
  if (Object.hasOwn(REGISTRY, typeName)) return typeName;
  if (!YAML.isMap(typesMap)) return null;
  const seen = new Set();
  let cur = typeName;
  while (cur && !Object.hasOwn(REGISTRY, cur)) {
    if (seen.has(cur)) return null;
    seen.add(cur);
    const tp = getPair(typesMap, cur);
    if (!tp || !YAML.isMap(tp.value)) return null;
    const ext = getPair(tp.value, 'extends');
    cur = ext && YAML.isScalar(ext.value) && typeof ext.value.value === 'string' ? ext.value.value : 'box';
  }
  return Object.hasOwn(REGISTRY, cur) ? cur : null;
}

function normalizePorts(portsMap, path, fix, fixes) {
  const existing = new Set(portsMap.items.map(scalarKey).filter((k) => k !== null));
  for (const p of portsMap.items) {
    const raw = scalarKey(p);
    if (raw === null) continue;
    const canonical = SIDE_MAP[raw.toLowerCase()];
    if (canonical && raw !== canonical && !existing.has(canonical)) {
      p.key.value = canonical;
      existing.delete(raw);
      existing.add(canonical);
      if (fix) fixes.push({ code: 'normalize-side', path: fmtPath([...path, raw]), message: `normalized port side '${raw}' to '${canonical}'` });
    }
  }
  reorderMap(portsMap, SIDE_ORDER);
  if (!fix) return;

  for (const p of portsMap.items) {
    const side = scalarKey(p) ?? '';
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
    } else if (YAML.isSeq(p.value)) {
      const seen = new Set();
      const kept = [];
      for (const item of p.value.items) {
        if (YAML.isScalar(item) && typeof item.value === 'string') {
          if (seen.has(item.value)) {
            fixes.push({ code: 'dedupe-port', path: fmtPath(sp), message: `removed duplicate port '${item.value}'` });
            continue;
          }
          seen.add(item.value);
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

function normalizeConnections(seq, sectionName, fix, fixes) {
  const isTransition = sectionName === 'transitions';
  for (let i = 0; i < seq.items.length; i++) {
    const item = seq.items[i];
    if (YAML.isMap(item) && item.items.length === 1) {
      const pair = item.items[0];
      if (YAML.isScalar(pair.key) && (pair.value === null || YAML.isScalar(pair.value))) {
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
            path: fmtPath([sectionName, i]),
            message: `quoted unquoted ${isTransition ? 'transition' : 'net'} as string`,
          });
        }
      }
    } else if (YAML.isScalar(item) && typeof item.value === 'string') {
      const normalized = normalizeConnectionString(item.value, isTransition);
      if (normalized !== item.value) item.value = normalized;
    }
  }
}

export function formatSpec(input, { fix = false } = {}) {
  const doc = YAML.parseDocument(input);
  if (doc.errors.length) {
    return {
      ok: false,
      text: input,
      changed: false,
      fixes: [],
      errors: doc.errors.map((e) => ({ code: 'yaml', message: e.message })),
    };
  }
  if (!YAML.isMap(doc.contents)) {
    return { ok: true, text: input, changed: false, fixes: [] };
  }

  const fixes = [];
  const root = doc.contents;

  if (fix) fixKeyTypos(root, TOP_ORDER, [], fixes);
  reorderMap(root, TOP_ORDER);

  const typesPair = getPair(root, 'types');
  const typesMap = typesPair && YAML.isMap(typesPair.value) ? typesPair.value : null;

  if (typesMap) {
    for (const tp of typesMap.items) {
      const tname = scalarKey(tp);
      if (tname === null || !YAML.isMap(tp.value)) continue;
      if (fix) {
        const ext = getPair(tp.value, 'extends');
        const extName = ext && YAML.isScalar(ext.value) && typeof ext.value.value === 'string' ? ext.value.value : 'box';
        const base = resolveBaseType(extName, typesMap);
        const validKeys = [...TYPE_COMMON_KEYS, ...Object.keys(REGISTRY[base]?.options ?? {})];
        fixKeyTypos(tp.value, validKeys, ['types', tname], fixes);
      }
      const pp = getPair(tp.value, 'ports');
      if (pp && YAML.isMap(pp.value)) normalizePorts(pp.value, ['types', tname, 'ports'], fix, fixes);
    }
  }

  const blocksPair = getPair(root, 'blocks');
  if (blocksPair && YAML.isMap(blocksPair.value)) {
    for (const bp of blocksPair.value.items) {
      const bname = scalarKey(bp);
      if (bname === null || !YAML.isMap(bp.value)) continue;
      if (fix) {
        let typePair = getPair(bp.value, 'type');
        if (!typePair) {
          const typCandidate = bp.value.items.find((p) => {
            const k = scalarKey(p);
            return k !== null && k.length > 1 && !COMMON_KEYS.includes(k) && lev(k, 'type') === 1;
          });
          if (typCandidate) {
            const oldK = typCandidate.key.value;
            typCandidate.key.value = 'type';
            fixes.push({ code: 'fix-key-typo', path: fmtPath(['blocks', bname, oldK]), message: `renamed '${oldK}' to 'type'` });
            typePair = typCandidate;
          }
        }
        const typeName = typePair && YAML.isScalar(typePair.value) && typeof typePair.value.value === 'string' ? typePair.value.value : null;
        const modulesPair = getPair(root, 'modules');
        const isModule = !!typeName && YAML.isMap(modulesPair?.value) && !!getPair(modulesPair.value, typeName);
        const base = isModule ? 'box' : resolveBaseType(typeName, typesMap);
        const validKeys = [...COMMON_KEYS, ...(isModule ? ['expand'] : []), ...Object.keys(REGISTRY[base]?.options ?? {})];
        fixKeyTypos(bp.value, validKeys, ['blocks', bname], fixes);
      }
      const pp = getPair(bp.value, 'ports');
      if (pp && YAML.isMap(pp.value)) normalizePorts(pp.value, ['blocks', bname, 'ports'], fix, fixes);
    }
  }

  if (fix) {
    const layoutPair = getPair(root, 'layout');
    if (layoutPair && YAML.isMap(layoutPair.value)) fixKeyTypos(layoutPair.value, LAYOUT_KEYS, ['layout'], fixes);

    const groupsPair = getPair(root, 'groups');
    if (groupsPair && YAML.isMap(groupsPair.value)) {
      for (const gp of groupsPair.value.items) {
        const gname = scalarKey(gp);
        if (gname !== null && YAML.isMap(gp.value)) fixKeyTypos(gp.value, GROUP_KEYS, ['groups', gname], fixes);
      }
    }

    const statesPair = getPair(root, 'states');
    if (statesPair && YAML.isMap(statesPair.value)) {
      for (const sp of statesPair.value.items) {
        const sname = scalarKey(sp);
        if (sname !== null && YAML.isMap(sp.value)) fixKeyTypos(sp.value, STATE_KEYS, ['states', sname], fixes);
      }
    }
  }

  for (const sec of ['nets', 'transitions']) {
    const p = getPair(root, sec);
    if (p && YAML.isSeq(p.value)) normalizeConnections(p.value, sec, fix, fixes);
  }

  const text = doc.toString({ indent: 2, lineWidth: 120 });
  return { ok: true, text, changed: text !== input, fixes };
}
