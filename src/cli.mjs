import { parseArgs } from 'node:util';
import {
  readFileSync, writeFileSync, openSync, closeSync, fsyncSync, renameSync, rmSync,
  realpathSync, statSync, existsSync, watch as fsWatch,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspect, renderModel, validateWithFix, writeTo } from './api.mjs';
import { convertSvg, ConvertError } from './convert.mjs';
import { isObj } from './grammar.mjs';
import { THEMES } from './themes.mjs';
import path from 'node:path';
import YAML from 'yaml';
import { parse } from './spec.mjs';
import { types, describe } from './reference.mjs';
import { schema } from './schema.mjs';
import { formatSpec } from './format.mjs';
import { TEMPLATES, TEMPLATE_NAMES } from './templates.mjs';
import { validScale } from './measure.mjs';
import { fromYosys } from './yosys.mjs';
import { fromVcd } from './vcd.mjs';
import { fromWavedrom } from './wavedrom.mjs';

const HELP = `usage: hwdiagram init     [file|-] [-o file] [--template|-t name] [--list] [--force|-f] [--json]
       hwdiagram validate <spec.yaml|-> [more.yaml ...] [--strict] [--fix] [--config file] [--theme name]
       hwdiagram audit    <spec.yaml|-> [more.yaml ...] [--json] [--theme name] [--config file]   fail on parse errors or geometry issues
       hwdiagram fmt      <spec.yaml|-> [more.yaml ...] [--write|-w] [--check] [--fix] [--json]
       hwdiagram render   <spec.yaml|-> [more.yaml ...] [-o out.svg|out.png|out.pdf|-] [--png] [--pdf] [--json] [--strict] [--theme name] [--config file] [--debug] [--scale n] [--crop target] [--id-prefix str] [--stable-ids]
       hwdiagram watch    <spec.yaml> [-o out.svg|out.png|out.pdf] [--png] [--pdf] [--json] [--strict] [--theme name] [--config file] [--debug] [--scale n] [--debounce ms]
       hwdiagram inspect  <spec.yaml|-> [--strict] [--theme name] [--config file]   resolved model + layout metrics (JSON)
       hwdiagram import   <yosys.json|sim.vcd|wave.json|-> [-o out.yaml] [--format yosys|vcd|wavedrom] [--top name] [--signals a,b] [--from t] [--to t] [--radix auto|hex|bin|dec] [--period t] [--json]
       hwdiagram types | schema | describe [--json]   language reference (types/schema: JSON; describe: prompt-sized text)
       hwdiagram mcp                                  run MCP server over stdio (JSON-RPC 2.0)

--scale n multiplies the SVG width/height attrs (default 1.6, max 20); png/pdf are rasterised from them, so it also sets raster resolution

batch: render, validate, and fmt (--write/--check) accept several files; -o requires one input

config: hwdiagram.config.yaml in the cwd (or --config) may hold 'types:' and 'theme:' defaults; the spec wins

exit codes: 0 ok, 1 invalid spec, 2 usage/IO error, 3 conversion failure
`;

const OPTIONS = {
  output: { type: 'string', short: 'o' },
  png: { type: 'boolean' },
  pdf: { type: 'boolean' },
  json: { type: 'boolean' },
  strict: { type: 'boolean' },
  fix: { type: 'boolean' },
  write: { type: 'boolean', short: 'w' },
  check: { type: 'boolean' },
  theme: { type: 'string' },
  config: { type: 'string' },
  debug: { type: 'boolean' },
  crop: { type: 'string' },
  'id-prefix': { type: 'string' },
  'stable-ids': { type: 'boolean' },
  debounce: { type: 'string' },
  scale: { type: 'string' },
  template: { type: 'string', short: 't' },
  list: { type: 'boolean' },
  force: { type: 'boolean', short: 'f' },
  top: { type: 'string' },
  format: { type: 'string' },
  signals: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  radix: { type: 'string' },
  period: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
};

const DEFAULT_CONFIG = 'hwdiagram.config.yaml';
const renderFlags = ['output', 'png', 'pdf', 'json', 'strict', 'theme', 'config', 'debug', 'scale', 'crop', 'id-prefix', 'stable-ids'];
const allowed = {
  init: ['template', 'list', 'force', 'json', 'output'],
  import: ['output', 'top', 'format', 'signals', 'from', 'to', 'radix', 'period', 'json'],
  fmt: ['write', 'check', 'fix', 'json'],
  validate: ['strict', 'fix', 'config', 'theme', 'json'],
  audit: ['config', 'theme', 'json'],
  inspect: ['strict', 'theme', 'config', 'json'],
  render: renderFlags, watch: [...renderFlags, 'debounce'],
  types: ['json'], describe: ['json'], schema: ['json'], mcp: [],
};

class CliError extends Error {
  constructor(exit, code, message, details = {}) {
    super(message);
    this.exit = exit;
    this.diagnostic = { code, message, ...details };
  }
}
const usage = (message) => { throw new CliError(2, 'usage', message); };
const diagnostic = (e) => e instanceof CliError ? e.diagnostic : { code: 'io-error', message: e?.message ?? String(e) };
const fmt = (d) => `${d.severity ?? 'error'} ${d.code}${d.file ? ' ' + d.file : ''}${d.path ? ' ' + d.path : ''}${d.line ? ` (line ${d.line})` : ''}: ${d.message}`;

async function readStdin(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function diagnostics(stream, items, signal) {
  let chunk = '';
  for (const d of items) {
    chunk += (typeof d === 'string' ? 'warning: ' + d : fmt(d)) + '\n';
    if (chunk.length >= 16384) { await writeTo(stream, chunk, signal); chunk = ''; }
  }
  if (chunk) await writeTo(stream, chunk, signal);
}

function writeAtomic(dest, data, exclusive = false) {
  const { dir, base } = path.parse(dest);
  const target = exclusive ? dest : path.join(dir, `.${base}.${process.pid}.${randomUUID()}.tmp`);
  const mode = exclusive ? undefined : statSync(dest, { throwIfNoEntry: false })?.mode;
  const fd = openSync(target, 'wx', mode);
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (!exclusive) renameSync(target, dest);
  } catch (e) {
    rmSync(target, { force: true });
    throw e;
  }
}

function realPath(file) {
  try { return realpathSync(file); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const absolute = path.resolve(file);
  return path.join(realPath(path.dirname(absolute)), path.basename(absolute));
}

function checkOutputs(inputs, outputs) {
  const paths = new Set(), inodes = new Set();
  function add(file, output) {
    const real = realPath(file);
    const st = statSync(file, { bigint: true, throwIfNoEntry: false });
    const id = st && `${st.dev}:${st.ino}`;
    if (output && (paths.has(real) || (id && inodes.has(id)))) {
      throw new CliError(2, 'output-collision', `${file} collides with an input or another output`);
    }
    paths.add(real);
    if (id) inodes.add(id);
  }
  for (const input of inputs) if (input !== '-') add(input, false);
  for (const output of outputs) add(output, true);
}

function parseConfig(text, file) {
  const bad = (message, path) => { throw new CliError(2, 'bad-config', `config ${file}: ${message}`, { file, path }); };
  let c;
  try { c = YAML.parse(text) ?? {}; } catch (e) { bad(e.message); }
  if (!isObj(c)) bad('must be a mapping');
  for (const k of Object.keys(c)) if (!['types', 'theme'].includes(k)) bad(`unexpected key '${k}'`, k);
  if (c.types !== undefined && !isObj(c.types)) bad('types must be a mapping', 'types');
  if (c.theme !== undefined && !isObj(c.theme) && !(typeof c.theme === 'string' && Object.hasOwn(THEMES, c.theme))) {
    bad('theme must be a preset name or mapping', 'theme');
  }
  return c;
}

function checkArgs(cmd, files, v) {
  if (!Object.hasOwn(allowed, cmd)) usage(`${cmd ? `unknown command '${cmd}'` : 'missing command'}\n${HELP}`);
  for (const k of Object.keys(v)) if (!allowed[cmd].includes(k)) usage(`--${k} is not valid for ${cmd}`);
  if (v.output === '' || v.config === '') usage('expected a non-empty path');
  if (['mcp', 'types', 'schema', 'describe'].includes(cmd)) {
    if (files.length) usage(`'${cmd}' takes no arguments`);
  } else if (cmd === 'init') {
    if (files.length + Number(!!v.output) > 1) usage('init takes at most one output file');
    if (v.list && (files.length || v.output || v.force || v.template !== undefined)) usage('--list only accepts --json');
    if (v.force && (v.output ?? files[0]) === '-') usage('--force requires an output file');
  } else {
    if (!files[0] || files.some((p) => !p)) usage('expected an input file (or -)');
    if (files.length > 1) {
      if (cmd === 'fmt') {
        if ((!v.write && !v.check) || files.includes('-')) usage('multiple files for fmt require --write or --check without stdin');
      } else if (!['render', 'validate', 'audit'].includes(cmd) || v.output || files.includes('-')) {
        usage('multiple inputs require render, validate, or audit without -o or stdin');
      }
    }
    if (v.write && (files.includes('-') || v.check)) usage('--write requires a file path and cannot be combined with --check');
  }
  if (v.scale !== undefined) {
    if (!validScale(Number(v.scale))) usage(`--scale must be a number > 0 and <= 20 (got '${v.scale}')`);
    v.scale = Number(v.scale);
  }
}

export async function run(argv, deps = {}) {
  const {
    stdin = () => readStdin(deps.input ?? process.stdin), stdout = process.stdout, stderr = process.stderr,
    readFile = (p) => readFileSync(p, 'utf8'), writeFile = writeAtomic,
    exists = existsSync, exec = deps.spawn,
  } = deps;
  const out = (s) => writeTo(stdout, s);
  const json = (obj) => out(JSON.stringify(obj, null, 2) + '\n');
  let asJson = argv.includes('--json') || ['validate', 'inspect'].includes(argv[0]);
  try {
    let args;
    try { args = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }); }
    catch (e) { usage(e.message + '\n' + HELP); }
    const { values: v, positionals: [cmd, ...files] } = args;
    if (v.help) { await out(HELP); return 0; }
    if (v.version) {
      await out(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version + '\n');
      return 0;
    }
    asJson = v.json || cmd === 'validate' || cmd === 'inspect';
    checkArgs(cmd, files, v);
    const [file] = files;
    switch (cmd) {
      case 'types': await json(types()); return 0;
      case 'schema': await json(schema()); return 0;
      case 'describe': await (v.json ? json({ text: describe(), ...types() }) : out(describe() + '\n')); return 0;
      case 'mcp': {
        const { runMcp } = await import('./mcp.mjs');
        await runMcp({ stdout });
        return 0;
      }
      case 'init': return await init(file, v);
      case 'import': return await importNetlist(file, v);
      case 'fmt': return await format(files, v);
      case 'watch': return await runWatch(file, v);
      default: return await processSpecs(cmd, files, v);
    }
  } catch (e) {
    const d = diagnostic(e);
    if (asJson) await json({ ok: false, errors: [d], ...(e.outputs && { outputs: e.outputs }) });
    else await writeTo(stderr, `hwdiagram: ${d.message}\n`);
    return e.exit ?? 2;
  }

  async function read(file) {
    try { return file === '-' ? await stdin() : readFile(file); }
    catch (e) { throw new CliError(2, 'io-error', `cannot read ${file}: ${e.message}`, { file }); }
  }

  function configText(explicit) {
    const file = explicit ?? DEFAULT_CONFIG;
    try { return readFile(file); }
    catch (e) {
      if (!explicit && e.code === 'ENOENT') return '';
      throw new CliError(2, 'io-error', `cannot read config ${file}: ${e.message}`, { file });
    }
  }

  function options(v, text = configText(v.config)) {
    const defaultsFile = v.config ?? DEFAULT_CONFIG;
    return { defaults: parseConfig(text, defaultsFile), defaultsFile, theme: v.theme };
  }

  async function init(file, v) {
    if (v.list) {
      const templates = TEMPLATE_NAMES.map((name) => ({ name, defaultFile: TEMPLATES[name].defaultFile, description: TEMPLATES[name].description }));
      const pad = Math.max(...TEMPLATE_NAMES.map((n) => n.length));
      if (v.json) await json({ ok: true, templates });
      else await out(templates.map((t) => `${t.name.padEnd(pad)}  ${t.description}\n`).join(''));
      return 0;
    }
    const template = v.template ?? 'datapath';
    if (!Object.hasOwn(TEMPLATES, template)) throw new CliError(2, 'unknown-template', `unknown template '${template}'; valid: ${TEMPLATE_NAMES.join(', ')}`);
    const { content, defaultFile } = TEMPLATES[template];
    const target = v.output ?? file ?? defaultFile;
    if (target === '-') await (v.json ? json({ ok: true, template, content }) : out(content));
    else {
      try { writeFile(target, content, !v.force); }
      catch (e) {
        if (e.code !== 'EEXIST' || v.force) throw e;
        throw new CliError(2, 'file-exists', `${target} already exists (pass --force to overwrite)`);
      }
      await (v.json ? json({ ok: true, template, file: target }) : out(target + '\n'));
    }
    return 0;
  }

  async function importNetlist(file, v) {
    const dest = v.output && v.output !== '-' ? v.output : null;
    if (dest) checkOutputs([file], [dest]);
    const raw = await read(file);
    let fmtKind = v.format;
    if (fmtKind !== undefined && !['yosys', 'vcd', 'wavedrom'].includes(fmtKind)) {
      usage(`--format must be 'yosys', 'vcd', or 'wavedrom' (got '${fmtKind}')`);
    }
    let parsedJson;
    if (!fmtKind) {
      const ext = file !== '-' ? path.extname(file).toLowerCase() : '';
      if (ext === '.vcd' || /^\s*\$(?:date|version|timescale|scope|var|comment)\b/.test(raw)) fmtKind = 'vcd';
      else {
        try {
          parsedJson = JSON.parse(raw);
          fmtKind = isObj(parsedJson) && (Array.isArray(parsedJson.signal) || Array.isArray(parsedJson.reg)) ? 'wavedrom' : 'yosys';
        } catch {
          fmtKind = 'yosys';
        }
      }
    }
    if (fmtKind !== 'yosys' && v.top !== undefined) usage('--top is only valid for Yosys imports');
    if (fmtKind !== 'vcd') {
      for (const k of ['signals', 'from', 'to', 'radix']) if (v[k] !== undefined) usage(`--${k} is only valid for VCD imports`);
    }
    if (fmtKind !== 'wavedrom' && v.period !== undefined) usage('--period is only valid for WaveDrom imports');
    let res;
    try {
      if (fmtKind === 'vcd') {
        res = fromVcd(raw, { signals: v.signals, from: v.from, to: v.to, radix: v.radix });
      } else if (fmtKind === 'wavedrom') {
        res = fromWavedrom(parsedJson ?? JSON.parse(raw), { period: v.period });
      } else {
        res = fromYosys(parsedJson ?? JSON.parse(raw), { top: v.top });
      }
    } catch (e) { throw new CliError(2, 'io-error', `cannot import ${file}: ${e.message}`); }
    const { spec, warnings } = res;
    let text;
    if (dest || !v.json) {
      // the $schema header only when the output lives inside this package (a path that survives a commit or move)
      // shortcut: no header for specs outside the package, until the schema has a published URL
      const pkg = fileURLToPath(new URL('..', import.meta.url)), base = path.resolve(dest ? path.dirname(dest) : '.');
      const inside = !path.relative(pkg, base).startsWith('..') && !path.isAbsolute(path.relative(pkg, base));
      const relative = path.relative(base, path.join(pkg, 'schema', 'hwdiagram.schema.json')).split(path.sep).join('/');
      const formatted = formatSpec(YAML.stringify(spec));
      if (!formatted.ok) throw new CliError(1, 'import-failed', formatted.errors[0].message);
      text = (inside ? `# yaml-language-server: $schema=${relative}\n` : '') + formatted.text;
    }
    const { errors } = parse(text ?? spec);
    if (dest && !errors.length) writeFile(dest, text);
    if (v.json) await json({ ok: !errors.length, spec, warnings, errors });
    else {
      if (!dest || errors.length) await out(text);
      await diagnostics(stderr, [...warnings, ...errors]);
    }
    return errors.length ? 1 : 0;
  }

  function replaceSpec(file, text) {
    writeFile(deps.writeFile ? file : realpathSync(file), text);
  }

  async function format(files, v) {
    if (files.length === 1) {
      const [file] = files;
      const r = formatSpec(await read(file), { fix: !!v.fix });
      if (!r.ok) {
        await (v.json ? json({ ok: false, errors: r.errors }) : diagnostics(stderr, r.errors));
        return 1;
      }
      const { changed, fixes, text } = r;
      if (v.write && changed) replaceSpec(file, text);
      const ok = !(v.check && changed);
      if (v.json) await json({ ok, changed, fixes, ...(!v.write && !v.check && { text }) });
      else if (!ok) await writeTo(stderr, `${file}: needs formatting\n`);
      else if (!v.check) await out(v.write ? file + '\n' : text);
      return ok ? 0 : 1;
    }
    const results = [];
    let exit = 0;
    for (const file of files) {
      try {
        const r = formatSpec(await read(file), { fix: !!v.fix });
        if (!r.ok) {
          exit = Math.max(exit, 1);
          if (v.json) results.push({ file, ok: false, errors: r.errors });
          else await diagnostics(stderr, r.errors.map((d) => ({ ...d, file })));
          continue;
        }
        const { changed, fixes, text } = r;
        if (v.write && changed) replaceSpec(file, text);
        const ok = !(v.check && changed);
        if (!ok) exit = Math.max(exit, 1);
        if (v.json) results.push({ file, ok, changed, fixes });
        else if (!ok) await writeTo(stderr, `${file}: needs formatting\n`);
        else if (v.write) await out(file + '\n');
      } catch (e) {
        exit = Math.max(exit, e.exit ?? 2);
        const d = diagnostic(e);
        if (v.json) results.push({ file, ok: false, errors: [d] });
        else await writeTo(stderr, `${file}: ${d.message}\n`);
      }
    }
    if (v.json) await json({ ok: !exit, results });
    return exit;
  }

  function idPrefixOf(v, file) { return v['id-prefix'] ?? (v['stable-ids'] && file !== '-' ? `${path.parse(file).name}-` : undefined); }
  async function processSpecs(cmd, files, v) {
    const opts = options(v);
    const plans = cmd === 'render' ? files.map((file) => planOutputs(file, v)) : [];
    if (plans.length) checkOutputs([...files, opts.defaultsFile], plans.flatMap((p) => p.stdout ? [] : Object.values(p)));
    if (v.fix) checkOutputs([opts.defaultsFile], files.filter((p) => p !== '-'));
    const results = [];
    let exit = 0;
    for (const [i, file] of files.entries()) {
      try {
        const text = await read(file);
        let r;
        if (cmd === 'inspect') r = await inspect(text, opts);
        else if (cmd === 'audit') {
          const parsed = parse(text, opts);
          if (parsed.errors.length) {
            r = { ok: false, errors: parsed.errors, warnings: parsed.warnings, issues: [] };
          } else {
            const rendered = await renderModel(parsed.model, { metrics: true });
            const issues = rendered.metrics?.issues ?? [];
            const warnings = [...parsed.warnings, ...(rendered.warnings ?? [])];
            r = { ok: !rendered.errors.length && issues.length === 0, errors: rendered.errors, warnings, issues };
          }
        } else if (cmd === 'validate') {
          r = validateWithFix(text, { ...opts, fix: v.fix });
          if (file !== '-') {
            if (r.fixed) replaceSpec(file, r.text);   // fixes are kept even when other errors remain
            delete r.text;
          }
        } else {
          r = await draw(text, opts, { ...v, idPrefix: idPrefixOf(v, file) }, plans[i]);
        }
        if (v.strict && (r.warnings.length || (r.metrics?.issues?.length ?? 0) > 0)) r.ok = false;
        if (!r.ok) exit = Math.max(exit, 1);
        if (asJson) results.push({ ...r, ...(files.length > 1 && { file }) });
        else if (cmd === 'audit') {
          await diagnostics(stderr, [...r.errors, ...r.issues].map((d) => ({ ...d, file: files.length > 1 ? file : undefined })));
          if (!r.issues.length && !r.errors.length && files.length === 1) await out('ok (0 issues)\n');
        } else {
          if (r.svg) await out(r.svg);
          for (const p of Object.values(r.outputs ?? {})) if (p) await out(p + '\n');
          await diagnostics(stderr, [...r.errors, ...r.warnings, ...(v.strict ? r.metrics?.issues ?? [] : [])]);
        }
      } catch (e) {
        if (files.length === 1) throw e;
        exit = Math.max(exit, e.exit ?? 2);
        const d = diagnostic(e);
        if (asJson) results.push({ file, ok: false, errors: [d], ...(e.outputs && { outputs: e.outputs }) });
        else await writeTo(stderr, `${file}: ${d.message}\n`);
      }
    }
    if (asJson) await json(files.length === 1 ? results[0] : { ok: !exit, results });
    return exit;
  }

  async function draw(text, opts, v, plan, signal) {
    const { model, errors, warnings } = parse(text, opts);
    const result = { ok: false, errors, warnings, ...(plan.stdout ? { svg: null, metrics: null } : { outputs: { svg: null, png: null, pdf: null } }) };
    if (errors.length || (v.strict && warnings.length)) return result;
    const rendered = await renderModel(model, {
      debug: v.debug, scale: v.scale, crop: v.crop, idPrefix: v.idPrefix,
      metrics: !!(v.json || v.debug || v.strict || v.crop),
    });
    signal?.throwIfAborted();
    if (rendered.errors.length) return { ...result, errors: rendered.errors };
    result.warnings = [...warnings, ...(rendered.warnings ?? [])];   // layout relaxations (dropped pins, stage order)
    if (v.strict && (result.warnings.length || (rendered.metrics?.issues?.length ?? 0) > 0)) return { ...result, metrics: rendered.metrics };
    const { svg, metrics } = rendered;
    if (plan.stdout) return { ...result, ok: true, svg, metrics };

    // Complete every conversion before publishing the first file.
    const buffers = { svg };
    for (const kind of ['png', 'pdf']) if (plan[kind]) {
      try {
        buffers[kind] = await convertSvg(svg, kind, { exec, signal });
        signal?.throwIfAborted();
      } catch (e) {
        if (!(e instanceof ConvertError)) throw e;
        const prepared = Object.keys(plan).filter((k) => Object.hasOwn(buffers, k));
        const failure = new CliError(3, 'convert-failed', `${kind}: ${e.message}`, { format: kind, cause: e.code, prepared });
        failure.outputs = result.outputs;
        throw failure;
      }
    }
    for (const [kind, dest] of Object.entries(plan)) {
      try { writeFile(dest, buffers[kind]); }
      catch (e) { e.outputs = result.outputs; throw e; }
      result.outputs[kind] = dest;
    }
    return { ...result, ok: true, metrics };
  }

  async function runWatch(file, v) {
    if (file === '-' || v.output === '-') usage('watch requires file paths (no stdin/stdout)');
    const debounceMs = Number(v.debounce ?? 120);
    if (v.debounce !== undefined && (!/^\d+$/.test(v.debounce) || debounceMs > 2147483647)) {
      usage(`--debounce must be an integer from 0 to 2147483647 (got '${v.debounce}')`);
    }
    const plan = planOutputs(file, v), outputs = Object.values(plan);
    const inputs = [file, v.config ?? DEFAULT_CONFIG];
    checkOutputs(inputs, outputs);
    const controller = new AbortController(), { signal } = controller;
    const watchers = new Map(), watch = deps.watch ?? fsWatch;
    let timer, pending = true, wake, watchError, previous;
    const trigger = () => { pending = true; wake?.(); };
    const stop = () => { controller.abort(); wake?.(); };

    // Track both the link and its referent, including atomically replaced files.
    // Watching the parent also catches creation of a previously absent config.
    function refreshTargets() {
      const targets = new Map();
      for (const file of inputs) for (const p of [path.resolve(file), realPath(file)]) {
        const dir = path.dirname(p);
        if (!targets.has(dir)) targets.set(dir, new Set());
        targets.get(dir).add(path.basename(p));
      }
      for (const [dir, entry] of watchers) if (!targets.has(dir)) {
        entry.watcher.close();
        watchers.delete(dir);
      }
      for (const [dir, names] of targets) {
        if (watchers.has(dir)) { watchers.get(dir).names = names; continue; }
        const watcher = watch(dir, (_ev, filename) => {
          if (signal.aborted || (filename != null && !watchers.get(dir)?.names.has(String(filename)))) return;
          clearTimeout(timer);
          timer = setTimeout(trigger, debounceMs);
        });
        watchers.set(dir, { watcher, names });
        watcher.on('error', (e) => { watchError = e; trigger(); });
      }
    }

    async function buildOnce() {
      let r;
      try {
        checkOutputs(inputs, outputs);
        const text = readFile(file), config = configText(v.config);
        if (previous?.text === text && previous.config === config && outputs.every((p) => exists(p))) return;
        r = await draw(text, options(v, config), { ...v, idPrefix: idPrefixOf(v, file) }, plan, signal);
        if (signal.aborted) return;
        previous = r.ok ? { text, config } : undefined;
      } catch (e) {
        if (signal.aborted) return;
        previous = undefined;
        r = { ok: false, errors: [diagnostic(e)], warnings: [], ...(e.outputs && { outputs: e.outputs }) };
      }
      if (v.json) {
        await writeTo(stdout, JSON.stringify({ ...r, event: r.ok ? 'render' : 'error' }) + '\n', signal);
      } else {
        if (r.ok) {
          const written = Object.values(r.outputs).filter(Boolean).join(', ');
          await writeTo(stderr, `[${new Date().toTimeString().slice(0, 8)}] rendered ${written}\n`, signal);
        }
        if (!signal.aborted) await diagnostics(stderr, [...r.errors, ...r.warnings, ...(v.strict ? r.metrics?.issues ?? [] : [])], signal);
      }
    }

    if (deps.signal?.aborted) return 0;
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    deps.signal?.addEventListener('abort', stop, { once: true });
    try {
      while (!signal.aborted) {
        if (!pending) await new Promise((resolve) => { wake = resolve; });
        if (signal.aborted) break;
        if (watchError) throw watchError;
        pending = false;
        wake = undefined;
        refreshTargets();
        await buildOnce();
      }
    } finally {
      clearTimeout(timer);
      for (const { watcher } of watchers.values()) { try { watcher.close(); } catch {} }
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      deps.signal?.removeEventListener('abort', stop);
    }
    return 0;
  }

  function planOutputs(file, v) {
    const o = v.output;
    if (o === '-' || (o === undefined && file === '-')) {
      if (v.png || v.pdf) throw new CliError(2, 'usage', '--png/--pdf need a file output path (-o)');
      return { stdout: true };
    }
    let base, kinds;
    if (o !== undefined) {
      const p = path.parse(o);
      const ext = p.ext.slice(1).toLowerCase();
      if (!['svg', 'png', 'pdf'].includes(ext)) throw new CliError(2, 'usage', `-o must end in .svg, .png or .pdf (got '${o}')`);
      base = path.join(p.dir, p.name);
      kinds = { svg: ext === 'svg', png: ext === 'png' || !!v.png, pdf: ext === 'pdf' || !!v.pdf };
      var explicit = { [ext]: o };
    } else {
      const p = path.parse(file);
      base = path.join(p.dir, p.name);
      kinds = { svg: true, png: !!v.png, pdf: !!v.pdf };
    }
    const plan = {};
    for (const k of ['svg', 'png', 'pdf']) if (kinds[k]) plan[k] = explicit?.[k] ?? `${base}.${k}`;
    return plan;
  }
}
