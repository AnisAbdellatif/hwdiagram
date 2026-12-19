// Zero-dependency thin MCP server over stdio JSON-RPC 2.0.
import { readFileSync } from 'node:fs';
import readline from 'node:readline';
import { convertSvg, ConvertError } from './convert.mjs';
import { isObj } from './grammar.mjs';
import { fromYosys } from './yosys.mjs';
import { fromVcd } from './vcd.mjs';
import { fromWavedrom } from './wavedrom.mjs';
import { validateWithFix, validate, inspect, render, writeTo } from './api.mjs';
import { validScale } from './measure.mjs';
import { formatSpec } from './format.mjs';
import { types, describe } from './reference.mjs';
import { schema } from './schema.mjs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const defaults = {
  type: 'object', additionalProperties: false,
  properties: { types: { type: 'object' }, theme: { type: ['string', 'object'] } },
};
const specArgs = { spec: { type: 'string' }, theme: { type: 'string' }, defaults };

export const TOOLS = [
  {
    name: 'hwdiagram_describe',
    description: 'Return compact hwdiagram YAML specification language reference text.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hwdiagram_types',
    description: 'Return built-in block types, default ports, options, and examples as JSON.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hwdiagram_schema',
    description: 'Return the JSON Schema for hwdiagram YAML specifications.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hwdiagram_validate',
    description: 'Validate a hwdiagram YAML spec, optionally applying unambiguous auto-fixes first.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: {
        ...specArgs,
        fix: { type: 'boolean' },
      },
    },
  },
  {
    name: 'hwdiagram_inspect',
    description: 'Inspect a hwdiagram YAML spec and return the resolved model, unconnected ports, and layout metrics as JSON (including metrics.issues geometry warnings and FSM metrics.transitionLabels positions, angles, and overlaps). Prefer fewer bends (bendCount) when connections stay clear and crossings and label collisions do not increase.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: {
        ...specArgs,
        metrics: { type: 'boolean', description: 'false skips layout' },
      },
    },
  },
  {
    name: 'hwdiagram_render',
    description: 'Render a hwdiagram YAML spec to SVG and return SVG, metrics (including metrics.issues geometry warnings), errors, and warnings as JSON.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: {
        ...specArgs,
        debug: { type: 'boolean' },
        svg: { type: 'boolean', description: 'default true; false omits inline SVG unless PNG conversion fails' },
        image: { type: 'boolean', description: 'default true; also return a PNG image content block, needs rsvg-convert' },
        scale: { type: 'number', exclusiveMinimum: 0, maximum: 20 },
        crop: { type: 'string', description: 'zoom SVG/PNG viewBox to a block/state/group/register/signal name or issue-1..N' },
      },
    },
  },
  {
    name: 'hwdiagram_format',
    description: 'Format a YAML spec, optionally applying semantic fixes.',
    inputSchema: { type: 'object', required: ['spec'], properties: { spec: { type: 'string' }, fix: { type: 'boolean' } } },
  },
  {
    name: 'hwdiagram_import',
    description: 'Convert a Yosys write_json netlist (netlist), IEEE 1364 VCD waveform dump (vcd), or WaveDrom JSON timing/bitfield spec (wavedrom) to a validated hwdiagram spec object.',
    inputSchema: {
      type: 'object',
      oneOf: [{ required: ['netlist'] }, { required: ['vcd'] }, { required: ['wavedrom'] }],
      properties: {
        netlist: { type: ['object', 'string'], description: 'Yosys write_json netlist (object or JSON string)' },
        top: { type: 'string', description: 'Yosys top module name' },
        vcd: { type: 'string', description: 'IEEE 1364 VCD waveform text' },
        signals: { type: 'string', description: 'VCD only: comma-separated signal names or globs' },
        from: { type: ['string', 'number'], description: 'VCD only: window start time (e.g. 100ns)' },
        to: { type: ['string', 'number'], description: 'VCD only: window end time (e.g. 500ns)' },
        radix: { type: 'string', description: 'VCD only: bus radix (auto, hex, bin, dec)' },
        wavedrom: { type: ['object', 'string'], description: 'WaveDrom JSON (timing signal: or bitfield reg:) as object or JSON string' },
        period: { type: ['string', 'number'], description: 'WaveDrom timing only: base cycle duration (default 10ns)' },
        title: { type: 'string', description: 'Optional diagram title override (VCD/WaveDrom)' },
        defaults,
      },
    },
  },
];

const schemas = new Map(TOOLS.map((t) => [t.name, t.inputSchema]));

// Match the small subset of JSON Schema used by these tool arguments.
function invalidArgument(args, schema, prefix = '') {
  if (!isObj(args)) return 'arguments must be an object';
  for (const k of schema.required ?? []) if (!Object.hasOwn(args, k)) return `missing '${prefix}${k}'`;
  for (const [k, v] of Object.entries(args)) {
    const key = prefix + k;
    if (!Object.hasOwn(schema.properties, k)) return `unknown argument '${key}'`;
    const field = schema.properties[k];
    if (![field.type].flat().some((t) => t === 'object' ? isObj(v) : typeof v === t)) return `invalid type for '${key}'`;
    if (k === 'scale' && !validScale(v)) return "'scale' must be a number > 0 and <= 20";
    if (field.properties) {
      const problem = invalidArgument(v, field, key + '.');
      if (problem) return problem;
    }
  }
}

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const err = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function callTool(name, args, conversion) {
  const opts = { defaults: args.defaults, theme: args.theme };
  switch (name) {
    case 'hwdiagram_describe':
      return { text: describe(), isError: false };
    case 'hwdiagram_types':
      return { text: JSON.stringify(types()), isError: false };
    case 'hwdiagram_schema':
      return { text: JSON.stringify(schema()), isError: false };
    case 'hwdiagram_validate':
      return { text: JSON.stringify(validateWithFix(args.spec, { ...opts, fix: args.fix })) };
    case 'hwdiagram_format': {
      const r = formatSpec(args.spec, { fix: args.fix });
      return { text: JSON.stringify(r), isError: !r.ok };
    }
    case 'hwdiagram_import': {
      let imported;
      try {
        const provided = ['netlist', 'vcd', 'wavedrom'].filter((k) => args[k] !== undefined);
        if (provided.length > 1) {
          throw new Error(`pass only one of 'netlist', 'vcd', or 'wavedrom' (got ${provided.join(', ')})`);
        }
        const kind = provided[0];
        if (!kind) throw new Error("missing 'netlist', 'vcd', or 'wavedrom'");
        if (kind !== 'netlist' && args.top !== undefined) throw new Error("'top' is only valid with 'netlist'");
        if (kind !== 'vcd') {
          for (const k of ['signals', 'from', 'to', 'radix']) if (args[k] !== undefined) throw new Error(`'${k}' is only valid with 'vcd'`);
        }
        if (kind !== 'wavedrom' && args.period !== undefined) throw new Error("'period' is only valid with 'wavedrom'");
        if (kind === 'netlist' && args.title !== undefined) throw new Error("'title' is only valid with 'vcd' or 'wavedrom'");
        if (kind === 'vcd') {
          imported = fromVcd(args.vcd, { signals: args.signals, from: args.from, to: args.to, radix: args.radix, title: args.title });
        } else if (kind === 'wavedrom') {
          imported = fromWavedrom(args.wavedrom, { period: args.period, title: args.title });
        } else {
          const json = typeof args.netlist === 'string' ? JSON.parse(args.netlist) : args.netlist;
          imported = fromYosys(json, { top: args.top });
        }
      } catch (e) {
        return { text: JSON.stringify({ ok: false, errors: [{ code: 'import-failed', message: e.message }] }), isError: true };
      }
      const { errors } = validate(imported.spec, opts);
      return { text: JSON.stringify({ ...imported, ok: !errors.length, errors }), isError: !!errors.length };
    }
    case 'hwdiagram_inspect': {
      const r = await inspect(args.spec, { ...opts, metrics: args.metrics });
      return { text: JSON.stringify(r), isError: !r.ok };
    }
    case 'hwdiagram_render': {
      const { svg, metrics, errors, warnings } = await render(args.spec, { ...opts, debug: args.debug, scale: args.scale, crop: args.crop });
      const isError = errors.length > 0;
      const issues = metrics?.issues ?? [];
      const summary = {
        ok: !isError && issues.length === 0,
        issueCount: issues.length,
        ...(issues.length > 0 && { issues: issues.slice(0, 5).map((i) => `${i.code}: ${i.message}`) }),
      };
      let image, imageError;
      if (svg && args.image !== false) {
        try {
          image = (await convertSvg(svg, 'png', conversion)).toString('base64');
        } catch (e) {
          if (!(e instanceof ConvertError)) throw e;
          imageError = e.message;
        }
      }
      return {
        text: JSON.stringify({ ok: !isError, summary, ...((args.svg !== false || imageError) && { svg }), metrics, errors, warnings, ...(imageError && { imageError }) }),
        isError,
        image,
      };
    }
  }
}

export async function handleRequest(msg, deps = {}) {
  try {
    return await dispatch(msg, deps);
  } catch (e) {
    return err(msg?.id ?? null, -32603, e?.message ?? 'internal error');
  }
}

async function dispatch(msg, deps) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return err(msg?.id ?? null, -32600, 'invalid request');
  }
  const { id, method, params } = msg;
  if (id === undefined) return null;

  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'hwdiagram', version },
    });
  }
  if (method === 'ping') {
    return ok(id, {});
  }
  if (method === 'tools/list') {
    return ok(id, { tools: TOOLS });
  }
  if (method === 'tools/call') {
    const name = params?.name;
    if (!schemas.has(name)) return err(id, -32602, `unknown tool: ${name}`);
    const args = params.arguments === undefined ? {} : params.arguments;
    const problem = invalidArgument(args, schemas.get(name));
    if (problem) return err(id, -32602, problem);
    const { text, isError, image } = await callTool(name, args, deps);
    return ok(id, {
      content: [{ type: 'text', text }, ...(image ? [{ type: 'image', data: image, mimeType: 'image/png' }] : [])],
      ...(isError && { isError: true }),
    });
  }
  return err(id, -32601, `method not found: ${method}`);
}

export async function runMcp({ stdin = process.stdin, stdout = process.stdout, ...deps } = {}) {
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });
  const requests = new Map(), queue = new Set();
  let tail = Promise.resolve(), writing = Promise.resolve(), failure;
  const send = (res) => {
    writing = writing.then(() => writeTo(stdout, JSON.stringify(res) + '\n'));
    return writing;
  };
  // Only renders run in the background. Keep ordinary replies ordered and bound
  // the read-ahead while leaving room for cancellation and liveness checks.
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg, parseError;
    try { msg = JSON.parse(line); }
    catch { parseError = err(null, -32700, 'parse error'); }
    if (msg?.jsonrpc === '2.0' && msg.method === 'notifications/cancelled' && msg.id === undefined) {
      requests.get(msg.params?.requestId)?.abort();
      continue;
    }
    if (msg?.method === 'ping' && msg.id !== undefined) {
      await send(await handleRequest(msg));
      continue;
    }
    const controller = new AbortController();
    if (msg?.id !== undefined) requests.set(msg.id, controller);
    const task = tail.then(async () => {
      if (controller.signal.aborted || failure) return;
      const res = parseError ?? await handleRequest(msg, { ...deps, signal: controller.signal });
      if (res && !controller.signal.aborted) await send(res);
    }).catch((e) => {
      failure = e;
      rl.close();
    }).finally(() => {
      if (requests.get(msg?.id) === controller) requests.delete(msg.id);
      queue.delete(task);
    });
    tail = task;
    queue.add(task);
    if (queue.size >= 16) await queue.values().next().value;
    else if (queue.size === 1 && msg?.params?.name !== 'hwdiagram_render') await task;
    if (failure) break;
  }
  await tail;
  if (failure) throw failure;
}
