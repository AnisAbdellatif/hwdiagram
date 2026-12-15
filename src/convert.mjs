// Shared SVG -> PNG/PDF rasteriser for the CLI and the MCP server.
// The SVG goes in on stdin: no temp file, no file name on argv (no option injection), and the output size
// follows the SVG's width/height attributes, so `scale` decides the raster resolution.
import { spawn as nodeSpawn } from 'node:child_process';

export class ConvertError extends Error {
  /** code: 'missing' (rsvg-convert not installed) | 'failed' (non-zero exit) | 'timeout' | 'too-large' */
  constructor(code, message) { super(message); this.name = 'ConvertError'; this.code = code; }
}

export const CONVERT_TIMEOUT_MS = 60_000;
export const CONVERT_MAX_BYTES = 256 * 1024 * 1024;

/**
 * Default runner: exec(cmd, args, { input, timeoutMs, maxBytes }) -> Promise<{ status, stdout: Buffer, stderr: string, error? }>.
 * Tests inject their own `exec` with the same shape.
 */
export function execFile(cmd, args, { input, timeoutMs = CONVERT_TIMEOUT_MS, maxBytes = CONVERT_MAX_BYTES, signal } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = nodeSpawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (error) { resolve({ status: null, stdout: Buffer.alloc(0), stderr: '', error }); return; }
    const out = [], err = [];
    let size = 0, done = false, timedOut = false, tooLarge = false;
    const abort = () => child.kill('SIGKILL');
    const finish = (r) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      resolve(r);
    };
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => { size += d.length; if (size > maxBytes) { tooLarge = true; child.kill('SIGKILL'); } else out.push(d); });
    child.stderr.on('data', (d) => { if (err.length < 64) err.push(d); });
    child.on('error', (error) => finish({ status: null, stdout: Buffer.alloc(0), stderr: '', error }));
    child.on('close', (status) => {
      const error = timedOut ? Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) : tooLarge ? Object.assign(new Error('output too large'), { code: 'E2BIG' }) : undefined;
      finish({ status, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8'), error });
    });
    child.stdin.on('error', () => {});   // EPIPE when the converter exits early; reported via status
    child.stdin.end(input);
  });
}

/** convertSvg(svg, 'png'|'pdf', { exec, timeoutMs }) -> Promise<Buffer>; throws ConvertError */
export async function convertSvg(svg, kind, { exec = execFile, timeoutMs = CONVERT_TIMEOUT_MS, maxBytes = CONVERT_MAX_BYTES, signal } = {}) {
  if (kind !== 'png' && kind !== 'pdf') throw new TypeError(`unknown format '${kind}'`);
  signal?.throwIfAborted();
  const r = await exec('rsvg-convert', ['-f', kind], { input: svg, timeoutMs, maxBytes, signal });
  signal?.throwIfAborted();
  if (r.error?.code === 'ENOENT') throw new ConvertError('missing', 'rsvg-convert not found; install librsvg (rsvg-convert)');
  if (r.error?.code === 'ETIMEDOUT') throw new ConvertError('timeout', `rsvg-convert timed out after ${timeoutMs} ms`);
  if (r.error?.code === 'E2BIG') throw new ConvertError('too-large', `rsvg-convert output exceeds ${maxBytes} bytes`);
  if (r.error || r.status !== 0) {
    const detail = String(r.stderr ?? '').trim() || r.error?.message || '';
    throw new ConvertError('failed', `rsvg-convert failed${r.status != null ? ` (exit ${r.status})` : ''}${detail ? `: ${detail}` : ''}`);
  }
  return Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout ?? '');
}
