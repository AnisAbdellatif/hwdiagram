// Programmatic API: validate / render / inspect over a spec (YAML text or object).
import { parse } from './spec.mjs';
import { formatSpec } from './format.mjs';
import { validScale } from './measure.mjs';
export { formatSpec, formatSpec as format };

let layoutModule, drawing;
export async function layout(model) {
  const engine = await (layoutModule ??= import('./layout.mjs'));
  return engine.layout(model);
}

/** Lay out and draw a parsed model. Keep engine failures separate from I/O errors. */
export async function renderModel(model, opts = {}) {
  // a bad caller option is not a layout failure of the spec
  if (opts.scale !== undefined && !validScale(opts.scale)) {
    return { svg: null, metrics: null, errors: [{ code: 'bad-option', severity: 'error', message: `scale must be a finite number > 0 and <= 20 (got ${String(opts.scale)})`, path: 'opts.scale', line: null, col: null }] };
  }
  try {
    const g = await layout(model), info = {};
    const [{ renderSvg }, { computeMetrics }] = await (drawing ??= Promise.all([import('./render.mjs'), import('./metrics.mjs')]));
    const svg = renderSvg(g, model, info, opts);
    const metrics = opts.metrics === false ? null : computeMetrics(g, info, model.layout?.direction);
    return { svg, metrics, errors: [], warnings: g.warnings ?? [] };
  } catch (e) {
    const error = { code: 'layout-failed', severity: 'error', message: e?.message ?? String(e), path: 'layout', line: null, col: null };
    return { svg: null, metrics: null, errors: [error] };
  }
}

export function validate(spec, opts) {
  const { errors, warnings } = parse(spec, opts);
  return { ok: errors.length === 0, errors, warnings };
}

// CLI and MCP repair only semantic mistakes. Formatting alone is opt-in via fmt.
export function validateWithFix(text, opts) {
  if (!opts.fix) return validate(text, opts);
  const r = formatSpec(text, { fix: true });
  const fixed = r.ok && r.changed && r.fixes.length > 0;
  if (fixed) text = r.text;
  return { ...validate(text, opts), fixed, fixes: r.fixes, text };
}

export async function render(spec, opts) {
  const { model, errors, warnings } = parse(spec, opts);
  if (errors.length) return { ok: false, svg: null, errors, warnings, model: null, metrics: null };
  const result = await renderModel(model, opts);
  return { ...result, ok: !result.errors.length, warnings: [...warnings, ...(result.warnings ?? [])], model };
}

/** resolved model (ports with directions, nets, unconnected ports) + layout metrics */
export async function inspect(spec, opts) {
  const { model, errors, warnings } = parse(spec, opts);
  if (errors.length) return { ok: false, errors, warnings };
  let metrics = null, allWarnings = warnings;
  if (opts?.metrics !== false) {
    const result = await renderModel(model, opts);
    if (result.errors.length) return { ok: false, errors: result.errors, warnings };
    metrics = result.metrics;
    if (result.warnings?.length) allWarnings = [...warnings, ...result.warnings];
  }
  const groupList = Object.values(model.groups ?? {}).map((g) => ({ name: g.name, label: g.label, members: g.members }));
  if (model.mode === 'bitfield') {
    const registers = model.bitfield.registers.map((r) => ({
      ...(r.name && { name: r.name }),
      ...(r.label && { label: r.label }),
      ...(r.offset && { offset: r.offset }),
      bits: r.bits, lanes: r.lanes, msbFirst: r.msbFirst,
      fields: r.fields.map((f) => ({
        name: f.reserved ? null : f.name,
        hi: f.hi, lo: f.lo, width: f.width,
        ...(f.reserved && { reserved: true }),
        ...(f.access && { access: f.access }),
        ...(f.reset !== null && { reset: f.reset }),
        ...(f.desc && { desc: f.desc }),
      })),
    }));
    return { ok: true, mode: 'bitfield', errors, warnings: allWarnings, title: model.title, ...(model.caption != null && { caption: model.caption }), registers, metrics };
  }
  if (model.mode === 'timing') {
    const signals = model.timing.signals.map((s) => ({
      name: s.name, label: s.label, ...(s.sub && { sub: s.sub }), kind: s.kind,
      ...(s.periodNs && { periodNs: s.periodNs }),
      segments: s.segments.length,
    }));
    return { ok: true, mode: 'timing', errors, warnings: allWarnings, title: model.title, ...(model.caption != null && { caption: model.caption }), time: model.timing.time, signals, markers: model.timing.markers, spans: model.timing.spans, arrows: model.timing.arrows, ...(groupList.length && { groups: groupList }), metrics };
  }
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
    return { ok: true, mode: 'fsm', errors, warnings: allWarnings, title: model.title, ...(model.caption != null && { caption: model.caption }), states, transitions, ...(groupList.length && { groups: groupList }), metrics };
  }
  const from = new Set(model.nets.map((n) => n.from)), to = new Set(model.nets.map((n) => n.to));
  const dir = (b, p) => b.portDirs?.[p] ?? (from.has(`${b.name}.${p}`) ? 'out' : to.has(`${b.name}.${p}`) ? 'in' : null);
  const blocks = Object.values(model.blocks).map((b) => ({
    name: b.name, type: b.type, ...(b.utype && { userType: b.utype }), label: b.label,
    ports: Object.fromEntries(Object.entries(b.ports).filter(([, l]) => l.length).map(([s, l]) => [s, l.map((name) => ({ name, dir: dir(b, name), width: Object.hasOwn(b.widths, name) ? b.widths[name] : null }))])),
  }));
  const groups = new Map();
  for (const n of model.nets) {
    const from = n.from + (n.fromSlice ?? '');
    const k = JSON.stringify([from, n.width, n.label, n.role, Object.entries(n.style ?? {}).sort()]);
    (groups.get(k) ?? groups.set(k, { from, to: [], width: n.width, label: n.label, ...(n.role && { role: n.role }), ...(n.style && { style: n.style }) }).get(k)).to.push(n.to + (n.toSlice ?? ''));
  }
  const nets = [...groups.values()].map((n) => ({ ...n, fanout: n.to.length }));
  const unconnected = Object.values(model.blocks)
    .flatMap((b) => Object.values(b.ports).flat().filter((p) => !b.nc?.includes(p)).map((p) => `${b.name}.${p}`))
    .concat(Object.keys(model.ios)).filter((r) => !from.has(r) && !to.has(r));
  const ios = Object.entries(model.ios).map(([name, io]) => ({ name, ...io }));
  return { ok: true, errors, warnings: allWarnings, title: model.title, ...(model.caption != null && { caption: model.caption }), ios, blocks, nets, ...(groupList.length && { groups: groupList }), unconnected, metrics };
}


// Shared by the two long-lived stdio commands. A closed pipe never drains.
export async function writeTo(stream, text, signal) {
  if (signal?.aborted || stream.write(text) !== false) return;
  await new Promise((resolve, reject) => {
    function cleanup() {
      stream.off('drain', drained);
      stream.off('error', failed);
      stream.off('close', closed);
      signal?.removeEventListener('abort', drained);
    }
    function drained() { cleanup(); resolve(); }
    function failed(e) { cleanup(); reject(e); }
    function closed() { failed(new Error('output stream closed')); }
    stream.once('drain', drained);
    stream.once('error', failed);
    stream.once('close', closed);
    signal?.addEventListener('abort', drained, { once: true });
    if (signal?.aborted) drained();
    else if (stream.destroyed) closed();
  });
}
