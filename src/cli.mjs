import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync, rmSync, existsSync, watch as fsWatch } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { parse } from './spec.mjs';
import { types, describe } from './reference.mjs';
import { schema } from './schema.mjs';
import { formatSpec } from './format.mjs';
import { TEMPLATES, TEMPLATE_NAMES } from './templates.mjs';
import { validScale } from './measure.mjs';
import { fromYosys } from './yosys.mjs';

const HELP = `usage: rtldraw init     [file|-] [--template|-t name] [--list] [--force|-f] [--json]
       rtldraw validate <spec.yaml|-> [--strict] [--fix] [--config file]
       rtldraw fmt      <spec.yaml|-> [--write|-w] [--check] [--fix] [--json]
       rtldraw render   <spec.yaml|-> [-o out.svg|out.png|out.pdf|-] [--png] [--pdf] [--json] [--strict] [--theme name] [--config file] [--debug] [--scale n]
       rtldraw watch    <spec.yaml> [-o out.svg|out.png|out.pdf] [--png] [--pdf] [--json] [--strict] [--theme name] [--config file] [--debug] [--scale n] [--debounce ms]
       rtldraw inspect  <spec.yaml|-> [--strict] [--theme name] [--config file]   resolved model + layout metrics (JSON)
       rtldraw import   <yosys.json|-> [-o out.yaml] [--top name] [--json]   Yosys write_json netlist -> spec
       rtldraw types | schema | describe [--json]   language reference (types/schema: JSON; describe: prompt-sized text)
       rtldraw mcp                                  run MCP server over stdio (JSON-RPC 2.0)

--scale n multiplies the SVG width/height attrs (default 1.6, max 20); png/pdf are rasterised from them, so it also sets raster resolution

config: rtldraw.config.yaml in the cwd (or --config) may hold 'types:' and 'theme:' defaults; the spec wins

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
  debounce: { type: 'string' },
  scale: { type: 'string' },
  template: { type: 'string', short: 't' },
  list: { type: 'boolean' },
  force: { type: 'boolean', short: 'f' },
  top: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
};

class CliError extends Error {
  constructor(exit, code, message) { super(message); this.exit = exit; this.code = code; }
}

const readStdin = async () => {
  let s = '';
  for await (const c of process.stdin) s += c;
  return s;
};

const fmt = (d) => `${d.severity ?? 'error'} ${d.code}${d.path ? ` ${d.path}` : ''}${d.line ? ` (line ${d.line})` : ''}: ${d.message}`;

export async function run(argv, deps = {}) {
  const {
    stdin = readStdin,
    stdout = process.stdout,
    stderr = process.stderr,
    readFile = (p) => readFileSync(p, 'utf8'),
    writeFile = (p, d) => writeFileSync(p, d),
    exists = existsSync,
    spawn = spawnSync,
  } = deps;
  const json = argv.includes('--json');
  const out = (s) => stdout.write(s);
  try {
    return await main(argv);
  } catch (e) {
    const err = e instanceof CliError ? e : new CliError(2, 'io-error', e?.message ?? String(e));
    if (json) out(JSON.stringify({ ok: false, errors: [{ code: err.code, message: err.message }] }, null, 2) + '\n');
    else stderr.write(`rtldraw: ${err.message}\n`);
    return err.exit;
  }

  async function main(args) {
    let parsed;
    try {
      parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true });
    } catch (e) {
      throw new CliError(2, 'usage', `${e.message}\n${HELP}`);
    }
    const { values: v, positionals: [cmd, file, ...extra] } = parsed;
    if (v.help) { out(HELP); return 0; }
    if (v.version) {
      out(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version + '\n');
      return 0;
    }
    const j = (o) => out(JSON.stringify(o, null, 2) + '\n');
    if (['types', 'schema', 'describe'].includes(cmd)) {
      if (file) throw new CliError(2, 'usage', `'${cmd}' takes no input file\n${HELP}`);
      if (cmd === 'describe' && !v.json) out(describe() + '\n');
      else j(cmd === 'schema' ? schema() : cmd === 'types' ? types() : { text: describe(), ...types() });
      return 0;
    }
    if (cmd === 'mcp') {
      if (file) throw new CliError(2, 'usage', `'mcp' takes no arguments\n${HELP}`);
      const { runMcp } = await import('./mcp.mjs');
      await runMcp({ stdout });
      return 0;
    }
    if (cmd === 'init') {
      if (extra.length) throw new CliError(2, 'usage', `init takes at most one output file\n${HELP}`);
      if (v.list) {
        const list = TEMPLATE_NAMES.map((name) => ({ name, defaultFile: TEMPLATES[name].defaultFile, description: TEMPLATES[name].description }));
        if (v.json) j({ ok: true, templates: list });
        else {
          const pad = Math.max(...TEMPLATE_NAMES.map((n) => n.length));
          for (const t of list) out(`${t.name.padEnd(pad)}  ${t.description}\n`);
        }
        return 0;
      }
      const tplName = v.template ?? 'datapath';
      if (!Object.hasOwn(TEMPLATES, tplName)) {
        throw new CliError(2, 'unknown-template', `unknown template '${tplName}'; valid: ${TEMPLATE_NAMES.join(', ')}`);
      }
      const tpl = TEMPLATES[tplName];
      const target = file ?? tpl.defaultFile;
      if (target === '-') {
        if (v.json) j({ ok: true, template: tplName, content: tpl.content });
        else out(tpl.content);
        return 0;
      }
      if (exists(target) && !v.force) {
        throw new CliError(2, 'file-exists', `${target} already exists (pass --force to overwrite)`);
      }
      writeFile(target, tpl.content);
      if (v.json) j({ ok: true, file: target, template: tplName });
      else out(target + '\n');
      return 0;
    }
    if (cmd === 'import') {
      if (!file || extra.length) throw new CliError(2, 'usage', `expected exactly one input file (or -)\n${HELP}`);
      let res;
      try { res = fromYosys(JSON.parse(file === '-' ? await stdin() : readFile(file)), { top: v.top }); }
      catch (e) { throw new CliError(2, 'io-error', `cannot import ${file}: ${e.message}`); }
      const { spec, warnings } = res;
      const text = '# yaml-language-server: $schema=https://rtldraw.dev/schema/rtldraw.schema.json\n' + formatSpec(YAML.stringify(spec)).text;
      const { errors } = parse(text);
      if (v.output && v.output !== '-') writeFile(v.output, text);
      if (v.json) j({ ok: !errors.length, spec, warnings, errors });
      else {
        if (!v.output || v.output === '-') out(text);
        for (const w of warnings) stderr.write(`warning: ${w}\n`);
        for (const d of errors) stderr.write(fmt(d) + '\n');
      }
      return errors.length ? 1 : 0;
    }
    if (!['validate', 'render', 'inspect', 'fmt', 'watch'].includes(cmd)) throw new CliError(2, 'usage', `${cmd ? `unknown command '${cmd}'` : 'missing command'}\n${HELP}`);
    if (!file || extra.length) throw new CliError(2, 'usage', `expected exactly one input file (or -)\n${HELP}`);
    if (cmd === 'fmt' && v.write && file === '-') throw new CliError(2, 'usage', '--write requires a file path, not stdin');
    let scale;
    if (v.scale !== undefined) {
      scale = Number(v.scale);
      if (v.scale.trim() === '' || !validScale(scale)) throw new CliError(2, 'usage', `--scale must be a number > 0 and <= 20 (got '${v.scale}')`);
    }
    if (cmd === 'watch') return runWatch(file, v, scale);

    let text;
    try { text = file === '-' ? await stdin() : readFile(file); }
    catch (e) { throw new CliError(2, 'io-error', `cannot read ${file}: ${e.message}`); }

    if (cmd === 'fmt') {
      const r = formatSpec(text, { fix: !!v.fix });
      if (!r.ok) {
        if (v.json) j({ ok: false, errors: r.errors });
        else for (const d of r.errors) stderr.write(fmt(d) + '\n');
        return 1;
      }
      if (v.check) {
        if (v.json) j({ ok: !r.changed, changed: r.changed, fixes: r.fixes });
        else if (r.changed) stderr.write(`${file}: needs formatting\n`);
        return r.changed ? 1 : 0;
      }
      if (v.write) {
        if (r.changed) writeFile(file, r.text);
        if (v.json) j({ ok: true, changed: r.changed, fixes: r.fixes });
        else out(file + '\n');
        return 0;
      }
      if (v.json) j({ ok: true, changed: r.changed, fixes: r.fixes, text: r.text });
      else out(r.text);
      return 0;
    }

    let fixRes = null;
    if (cmd === 'validate' && v.fix) {
      fixRes = formatSpec(text, { fix: true });
      if (fixRes.ok && fixRes.changed) {
        text = fixRes.text;
        if (file !== '-') writeFile(file, text);
      }
    }

    const popts = { defaults: loadConfig(v.config), theme: v.theme };
    const { model, errors, warnings } = parse(text, popts);
    const failed = errors.length > 0 || (v.strict && warnings.length > 0);
    if (cmd === 'inspect') {
      const { inspect } = await import('./api.mjs');
      const r = await inspect(text, popts);
      j(r);
      return failed ? 1 : 0;
    }
    const report = (outputs, metrics) => {
      if (v.json || cmd === 'validate') {
        out(JSON.stringify({ ok: !failed, errors, warnings, ...(fixRes && { fixed: fixRes.changed, fixes: fixRes.fixes }), ...(outputs && { outputs }), ...(metrics && { metrics }) }, null, 2) + '\n');
      } else for (const d of [...errors, ...warnings]) stderr.write(fmt(d) + '\n');
    };
    if (cmd === 'validate') { report(); return failed ? 1 : 0; }

    const plan = planOutputs(file, v);
    const outputs = { svg: null, png: null, pdf: null };
    if (failed) { report(outputs); return 1; }

    const { renderModel } = await import('./api.mjs');
    const { svg, metrics } = await renderModel(model, { debug: !!v.debug, scale });
    if (plan.stdout) { out(svg); return 0; }

    Object.assign(outputs, writeOutputs(plan, svg));
    if (v.json) report(outputs, metrics);
    else for (const p of Object.values(outputs)) if (p) out(p + '\n');
    if (!v.json && warnings.length) for (const d of warnings) stderr.write(fmt(d) + '\n');
    return 0;
  }

  function writeOutputs(plan, svg) {
    const outputs = { svg: null, png: null, pdf: null };
    let svgFile = plan.svg, temp = false;
    if (!svgFile) { svgFile = path.join(tmpdir(), `rtldraw-${process.pid}-${Date.now()}.svg`); temp = true; }
    try {
      writeFile(svgFile, svg);
      if (!temp) outputs.svg = svgFile;
      const convert = (kind, args) => {
        const dest = plan[kind];
        if (!dest) return;
        const r = spawn('rsvg-convert', [...args, svgFile, '-o', dest], { encoding: 'utf8' });
        if (r.error || r.status !== 0) {
          const why = r.error?.code === 'ENOENT' ? 'rsvg-convert not found' : `rsvg-convert failed${r.status != null ? ` (exit ${r.status})` : ''}${r.stderr ? `: ${String(r.stderr).trim()}` : ''}`;
          throw new CliError(3, 'convert-failed', `${why}; install librsvg (rsvg-convert)`);
        }
        outputs[kind] = dest;
      };
      convert('png', ['-w', '1600']);
      convert('pdf', ['-f', 'pdf']);
    } finally {
      if (temp) rmSync(svgFile, { force: true });
    }
    return outputs;
  }

  async function runWatch(file, v, scale) {
    if (file === '-' || v.output === '-') throw new CliError(2, 'usage', 'watch requires file paths (no stdin/stdout)');
    let debounceMs = 120;
    if (v.debounce !== undefined) {
      if (!/^\d+$/.test(v.debounce) || !Number.isSafeInteger(Number(v.debounce))) {
        throw new CliError(2, 'usage', `--debounce must be a non-negative integer (got '${v.debounce}')`);
      }
      debounceMs = Number(v.debounce);
    }
    const plan = planOutputs(file, v);
    const { renderModel } = await import('./api.mjs');
    const ts = () => new Date().toTimeString().slice(0, 8);

    async function buildOnce() {
      try {
        const text = readFile(file);
        const popts = { defaults: loadConfig(v.config), theme: v.theme };
        const { model, errors, warnings } = parse(text, popts);
        const failed = errors.length > 0 || (v.strict && warnings.length > 0);
        if (failed) {
          if (v.json) out(JSON.stringify({ ok: false, event: 'error', errors, warnings }) + '\n');
          else for (const d of [...errors, ...warnings]) stderr.write(fmt(d) + '\n');
          return;
        }
        const { svg, metrics } = await renderModel(model, { debug: !!v.debug, scale });
        const outputs = writeOutputs(plan, svg);
        if (v.json) {
          out(JSON.stringify({ ok: true, event: 'render', outputs, metrics, warnings }) + '\n');
        } else {
          const written = Object.values(outputs).filter(Boolean).join(', ');
          stderr.write(`[${ts()}] rendered ${written}\n`);
          for (const d of warnings) stderr.write(fmt(d) + '\n');
        }
      } catch (e) {
        const err = e instanceof CliError ? { code: e.code, message: e.message } : { code: 'io-error', message: e?.message ?? String(e) };
        if (v.json) out(JSON.stringify({ ok: false, event: 'error', errors: [err], warnings: [] }) + '\n');
        else stderr.write(`[${ts()}] error: ${err.message}\n`);
      }
    }

    const specPath = path.resolve(file);
    const dirTargets = new Map();
    const addTarget = (p) => {
      const dir = path.dirname(p), base = path.basename(p);
      if (!dirTargets.has(dir)) dirTargets.set(dir, new Set());
      dirTargets.get(dir).add(base);
    };
    addTarget(specPath);
    const cfgPath = path.resolve(v.config ?? 'rtldraw.config.yaml');
    if ((v.config || existsSync(cfgPath)) && existsSync(path.dirname(cfgPath))) addTarget(cfgPath);

    let timer = null, running = false, pending = false, closed = false, inFlight = null;
    const trigger = () => {
      timer = null;
      if (closed) return;
      if (running) { pending = true; return; }
      running = true;
      inFlight = buildOnce().finally(() => {
        running = false;
        inFlight = null;
        if (pending && !closed) { pending = false; trigger(); }
      });
    };
    const schedule = () => {
      if (closed) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(trigger, debounceMs);
    };

    const watchers = [];
    for (const [dir, names] of dirTargets) {
      const w = fsWatch(dir, (_ev, filename) => {
        if (filename == null || names.has(String(filename))) schedule();
      });
      w.on('error', (e) => {
        if (closed) return;
        if (v.json) out(JSON.stringify({ ok: false, event: 'error', errors: [{ code: 'io-error', message: e.message }], warnings: [] }) + '\n');
        else stderr.write(`[${ts()}] watch error: ${e.message}\n`);
      });
      watchers.push(w);
    }

    if (!deps.signal?.aborted) trigger();

    await new Promise((resolve) => {
      const stop = () => {
        if (closed) return;
        closed = true;
        if (timer) { clearTimeout(timer); timer = null; }
        for (const w of watchers) { try { w.close(); } catch {} }
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        deps.signal?.removeEventListener('abort', stop);
        if (inFlight) inFlight.finally(() => resolve());
        else resolve();
      };
      if (deps.signal?.aborted) { stop(); return; }
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      deps.signal?.addEventListener('abort', stop, { once: true });
    });
    return 0;
  }

  function loadConfig(explicit) {
    const p = explicit ?? 'rtldraw.config.yaml';
    let text;
    try { text = readFile(p); } catch (e) {
      if (explicit) throw new CliError(2, 'io-error', `cannot read config ${p}: ${e.message}`);
      return {};   // the cwd config is optional
    }
    let c;
    try { c = YAML.parse(text) ?? {}; } catch (e) { throw new CliError(2, 'bad-config', `config ${p}: ${e.message}`); }
    const extra = c && typeof c === 'object' && !Array.isArray(c) ? Object.keys(c).filter((k) => k !== 'types' && k !== 'theme') : null;
    if (!extra || extra.length) throw new CliError(2, 'bad-config', `config ${p}: must be a mapping with only 'types' and 'theme'${extra?.length ? ` (got '${extra.join("', '")}')` : ''}`);
    return { types: c.types, theme: c.theme };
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
    const paths = Object.values(plan).map((p) => path.resolve(p));
    if (file !== '-') paths.push(path.resolve(file));
    if (new Set(paths).size !== paths.length) throw new CliError(2, 'output-collision', 'output path collides with the input or another output');
    return plan;
  }
}
