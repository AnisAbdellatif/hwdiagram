// Zero-dependency thin MCP server over stdio JSON-RPC 2.0.
import { readFileSync } from 'node:fs';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { validate, inspect, render } from './api.mjs';
import { validScale } from './measure.mjs';
import { formatSpec } from './format.mjs';
import { types, describe } from './reference.mjs';
import { schema } from './schema.mjs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const TOOLS = [
  {
    name: 'rtldraw_describe',
    description: 'Return compact rtldraw YAML specification language reference text.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rtldraw_types',
    description: 'Return built-in block types, default ports, options, and examples as JSON.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rtldraw_schema',
    description: 'Return the JSON Schema for rtldraw YAML specifications.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rtldraw_validate',
    description: 'Validate a rtldraw YAML spec, optionally applying unambiguous auto-fixes first.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: {
        spec: { type: 'string' },
        fix: { type: 'boolean' },
        theme: { type: 'string' },
      },
    },
  },
  {
    name: 'rtldraw_inspect',
    description: 'Inspect a rtldraw YAML spec and return the resolved model, unconnected ports, and layout metrics as JSON.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: {
        spec: { type: 'string' },
        theme: { type: 'string' },
      },
    },
  },
  {
    name: 'rtldraw_render',
    description: 'Render a rtldraw YAML spec to SVG and return SVG, metrics, errors, and warnings as JSON.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: {
        spec: { type: 'string' },
        theme: { type: 'string' },
        debug: { type: 'boolean' },
        image: { type: 'boolean', description: 'default true; also return a PNG image content block, needs rsvg-convert' },
        scale: { type: 'number', exclusiveMinimum: 0, maximum: 20 },
      },
    },
  },
];

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const err = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function callTool(name, args, spawn = spawnSync) {
  switch (name) {
    case 'rtldraw_describe':
      return { text: describe(), isError: false };
    case 'rtldraw_types':
      return { text: JSON.stringify(types()), isError: false };
    case 'rtldraw_schema':
      return { text: JSON.stringify(schema()), isError: false };
    case 'rtldraw_validate': {
      let text = args.spec;
      let fixRes = null;
      if (args.fix) {
        fixRes = formatSpec(text, { fix: true });
        if (fixRes.ok && fixRes.changed) text = fixRes.text;
      }
      const r = validate(text, { theme: args.theme });
      const payload = {
        ok: r.ok,
        errors: r.errors,
        warnings: r.warnings,
        ...(args.fix && { fixed: fixRes.changed, fixes: fixRes.fixes, text }),
      };
      return { text: JSON.stringify(payload), isError: false };
    }
    case 'rtldraw_inspect': {
      const r = await inspect(args.spec, { theme: args.theme });
      return { text: JSON.stringify(r), isError: false };
    }
    case 'rtldraw_render': {
      const { svg, metrics, errors, warnings } = await render(args.spec, { theme: args.theme, debug: !!args.debug, scale: args.scale });
      const isError = errors.length > 0;
      let image;
      let imageError;
      if (svg && args.image !== false) {
        const r = spawn('rsvg-convert', ['-f', 'png'], { input: svg, maxBuffer: 64 * 1024 * 1024 });
        if (!r.error && r.status === 0) image = r.stdout.toString('base64');
        else imageError = `${r.error?.message || String(r.stderr).trim() || 'rsvg-convert failed'}; install librsvg (rsvg-convert)`;
      }
      return {
        text: JSON.stringify({ ok: !isError, svg, metrics, errors, warnings, ...(imageError && { imageError }) }),
        isError,
        image,
      };
    }
  }
}

export async function handleRequest(msg, { spawn } = {}) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return err(msg?.id ?? null, -32600, 'invalid request');
  }
  const { id, method, params } = msg;
  if (id === undefined) return null;

  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'rtldraw', version },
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
    const args = params?.arguments ?? {};
    if (typeof name !== 'string' || !TOOL_NAMES.has(name)) {
      return err(id, -32602, `unknown tool: ${name}`);
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return err(id, -32602, 'arguments must be an object');
    }
    if (['rtldraw_validate', 'rtldraw_inspect', 'rtldraw_render'].includes(name) && typeof args.spec !== 'string') {
      return err(id, -32602, `'spec' must be a string`);
    }
    if (name === 'rtldraw_render' && args.scale !== undefined && !validScale(args.scale)) {
      return err(id, -32602, "'scale' must be a number > 0 and <= 20");
    }
    const { text, isError, image } = await callTool(name, args, spawn);
    return ok(id, {
      content: [{ type: 'text', text }, ...(image ? [{ type: 'image', data: image, mimeType: 'image/png' }] : [])],
      ...(isError && { isError: true }),
    });
  }
  return err(id, -32601, `method not found: ${method}`);
}

export async function runMcp({ stdin = process.stdin, stdout = process.stdout } = {}) {
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      stdout.write(JSON.stringify(err(null, -32700, 'parse error')) + '\n');
      continue;
    }
    const res = await handleRequest(msg);
    if (res != null) stdout.write(JSON.stringify(res) + '\n');
  }
}
