// Programmatic API: validate / render / inspect over a spec (YAML text or object).
import { parse } from './spec.mjs';
import { layout } from './layout.mjs';
import { renderSvg } from './render.mjs';
import { computeMetrics } from './metrics.mjs';
export { formatSpec, formatSpec as format } from './format.mjs';

/** lay out + draw a parsed model */
export async function renderModel(model, opts = {}) {
  const g = await layout(model), info = {};
  const svg = renderSvg(g, model, info, opts);
  return { svg, metrics: computeMetrics(g, info, model.layout?.direction) };
}

export function validate(spec, opts) {
  const { errors, warnings } = parse(spec, opts);
  return { ok: errors.length === 0, errors, warnings };
}

export async function render(spec, opts) {
  const { model, errors, warnings } = parse(spec, opts);
  if (errors.length) return { svg: null, errors, warnings, model: null, metrics: null };
  return { ...(await renderModel(model, opts)), errors, warnings, model };
}

/** resolved model (ports with directions, nets, unconnected ports) + layout metrics */
export async function inspect(spec, opts) {
  const { model, errors, warnings } = parse(spec, opts);
  if (errors.length) return { ok: false, errors, warnings };
  const groupList = Object.values(model.groups ?? {}).map((g) => ({ name: g.name, label: g.label, members: g.members }));
  if (model.mode === 'fsm') {
    const states = Object.values(model.states).map((s) => ({
      name: s.name, label: s.label, shape: s.shape,
      ...(s.outputs && { outputs: s.outputs }),
      ...(s.initial && { initial: true }),
      ...(s.accepting && { accepting: true }),
    }));
    const transitions = model.transitions.map((tr) => ({
      from: tr.from, to: tr.to, label: tr.label,
      ...(tr.style && { style: tr.style }),
    }));
    const { metrics } = await renderModel(model);
    return { ok: true, mode: 'fsm', errors, warnings, title: model.title, states, transitions, ...(groupList.length && { groups: groupList }), metrics };
  }
  const from = new Set(model.nets.map((n) => n.from)), to = new Set(model.nets.map((n) => n.to));
  const dir = (b, p) => b.portDirs?.[p] ?? (from.has(`${b.name}.${p}`) ? 'out' : to.has(`${b.name}.${p}`) ? 'in' : null);
  const blocks = Object.values(model.blocks).map((b) => ({
    name: b.name, type: b.type, ...(b.utype && { userType: b.utype }), label: b.label,
    ports: Object.fromEntries(Object.entries(b.ports).filter(([, l]) => l.length).map(([s, l]) => [s, l.map((name) => ({ name, dir: dir(b, name), width: b.widths[name] ?? null }))])),
  }));
  const groups = new Map();
  for (const n of model.nets) {
    const from = n.from + (n.fromSlice ?? ''), k = `${from}|${n.width}|${n.label ?? ''}`;
    (groups.get(k) ?? groups.set(k, { from, to: [], width: n.width, label: n.label, ...(n.role && { role: n.role }) }).get(k)).to.push(n.to + (n.toSlice ?? ''));
  }
  const nets = [...groups.values()].map((n) => ({ ...n, fanout: n.to.length }));
  const unconnected = Object.values(model.blocks).flatMap((b) => Object.values(b.ports).flat().map((p) => `${b.name}.${p}`))
    .concat(Object.keys(model.ios)).filter((r) => !from.has(r) && !to.has(r));
  const ios = Object.entries(model.ios).map(([name, io]) => ({ name, ...io }));
  const { metrics } = await renderModel(model);
  return { ok: true, errors, warnings, title: model.title, ios, blocks, nets, ...(groupList.length && { groups: groupList }), unconnected, metrics };
}

