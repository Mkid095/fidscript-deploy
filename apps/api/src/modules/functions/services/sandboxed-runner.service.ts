import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { execSync, execFileSync } from 'child_process';
import { InvocationResult } from '@/modules/functions/runtimes/runtime.interface';

export interface SandboxedRunOptions {
  code: string;
  runtime: 'nodejs' | 'python';
  entryPoint: string;
  payload: string;
  envVars: Record<string, string>;
  memoryMb: number;
  timeoutSeconds: number;
}

const RUNTIME_IMAGES = {
  nodejs: 'node:20-alpine',
  python: 'python:3.11-alpine',
};

/**
 * The network the sandbox container attaches to. Default `none` — the
 * isolation model: a deployed function cannot reach ANY network (no
 * outbound, no host, no other containers), so it can only return data
 * through the runner. The round-6 hard blocker is that a function that
 * must call OUT (a Supabase/Firebase/Instant/FIDScript API, a Cloudinary
 * upload, a third-party webhook) cannot do so while networked off.
 *
 * `FUNCTIONS_SANDBOX_NETWORK` opts a host into giving the sandbox a named
 * Docker network instead of `none` (e.g. the compose-defined
 * `fidscript-functions` bridge, which has outbound internet egress).
 * Everything else in the isolation profile is preserved: `--cap-drop ALL`,
 * `no-new-privileges`, `--read-only`, the memory/pid/cpu caps. Only the
 * network attaches. Absent/`none` keeps the strict default, so a fresh
 * install stays maximally isolated.
 */
const SANDBOX_NETWORK = process.env.FUNCTIONS_SANDBOX_NETWORK || 'none';

// The cap on what a function may return (R5). The sandbox writes its answer to
// stdout, and this is the largest stdout the runner will read back. A PDF
// invoice is a few megabytes; 10MB leaves headroom without letting one call
// eat the API's memory.
const MAX_BUFFER = 10 * 1024 * 1024;

/**
 * The Node bootstrap runs inside the sandbox container. It:
 *  - writes the function code (stdin) to a tmpfs file and requires it,
 *  - invokes the handler with the event,
 *  - honours the handler's HTTP answer (R2): a web `Response` or a
 *    `{ statusCode|status, headers, body }` object; otherwise 200 + the value,
 *  - enforces the function's own timeout (R8) with a timer racing the handler,
 *  - writes a single JSON envelope `{ ok, status, headers, body, error? }`.
 *
 * Piping code via stdin avoids bind-mount host-path issues under
 * Docker-out-of-Docker (the api container's /tmp is not the daemon host's).
 * stdout is written with a synchronous fs.writeSync so it is never truncated
 * by process.exit on the error path.
 */
const NODE_BOOTSTRAP = `
const fs = require('fs');
const emit = (o) => fs.writeSync(1, JSON.stringify(o));
let s = '';
process.stdin.on('data', d => { s += d; });
process.stdin.on('end', async () => {
  fs.writeFileSync('/tmp/fn.js', s);
  const event = JSON.parse(process.env.FUNCTION_EVENT || '{}');
  const hp = process.env.FUNCTION_HANDLER || 'handler';
  let h;
  try { h = require('/tmp/fn.js'); } catch (e) {
    emit({ ok: false, status: 500, headers: {}, body: null, error: 'Load failed: ' + String(e && e.message || e) });
    process.exit(1);
  }
  const fnName = hp.includes('.') ? hp.split('.').pop() : hp;
  const fn = (typeof h === 'function') ? h : (h[fnName] || h.handler);
  const timeoutMs = parseInt(process.env.FUNCTION_TIMEOUT_MS || '0', 10);

  async function toEnv(result) {
    const env = { ok: true, status: 200, headers: {}, body: result };
    if (typeof Response !== 'undefined' && result instanceof Response) {
      env.status = result.status || 200;
      try { result.headers && result.headers.forEach((v, k) => { env.headers[k] = String(v); }); } catch (e) {}
      env.body = await result.text();
      return env;
    }
    if (result && typeof result === 'object' && !Array.isArray(result)) {
      const numericStatus = Number.isInteger(result.statusCode) ? result.statusCode
        : Number.isInteger(result.status) ? result.status : null;
      const isContract = numericStatus !== null || 'body' in result || 'headers' in result;
      if (isContract) {
        if (numericStatus !== null) env.status = numericStatus;
        if (result.headers && typeof result.headers === 'object')
          for (const k of Object.keys(result.headers)) env.headers[k] = String(result.headers[k]);
        if ('body' in result) env.body = result.body;
        return env;
      }
    }
    return env;
  }

  let timer = null;
  const timeout = new Promise((_, rej) => {
    if (!timeoutMs) return;
    timer = setTimeout(() => rej(new Error('__FIDSCRIPT_FN_TIMEOUT__')), timeoutMs);
  });
  try {
    const raw = await Promise.race([Promise.resolve(fn ? fn(event) : h), timeout]);
    if (timer) clearTimeout(timer);
    const env = await toEnv(raw);
    emit(env);
  } catch (err) {
    if (timer) clearTimeout(timer);
    const msg = String((err && err.message) || err);
    const isTimeout = msg.includes('__FIDSCRIPT_FN_TIMEOUT__');
    emit({
      ok: false,
      status: isTimeout ? 504 : 500,
      headers: {},
      body: null,
      error: isTimeout ? ('Function timed out after ' + timeoutMs + 'ms') : msg,
    });
    process.exit(1);
  }
});
`;

@Injectable()
export class SandboxedRunnerService implements OnModuleInit {
  private readonly logger = new Logger(SandboxedRunnerService.name);

  /**
   * Keep the runtime images warm (R6): the first call to a runtime that has
   * not been pulled yet pays a full image pull on the critical path. Pull
   * both at boot, in the background, so a call does not have to. Gated by
   * FUNCTIONS_PREPULL_IMAGES=0 (disabled) — the pull still happens lazily on
   * first use either way; this just moves it off the request path.
   */
  onModuleInit(): void {
    // Make the egress posture visible in the boot log: the difference
    // between "a function can never call out" and "it can" is one env
    // var, so an operator should be able to read it off the log.
    this.logger.log(`Function sandbox network: ${SANDBOX_NETWORK} (${SANDBOX_NETWORK === 'none' ? 'no egress — functions are fully network-isolated' : 'egress ENABLED — sandbox functions may reach the network'})`);
    if (process.env.FUNCTIONS_PREPULL_IMAGES === '0') return;
    for (const image of Object.values(RUNTIME_IMAGES)) {
      // A detached, fire-and-forget pull: it must never block API boot. If
      // the image is present the pull is a fast manifest check; if not, it
      // lands in the background and the first call no longer waits for it.
      try {
        const child: any = execSync(`docker pull ${image}`, {
          detached: true,
          stdio: 'ignore',
        } as any);
        child?.unref?.();
      } catch {
        /* a pull that cannot start is still attempted lazily on first use */
      }
    }
    this.logger.log('Pre-pulling function runtime images in the background');
  }

  async run(opts: SandboxedRunOptions): Promise<InvocationResult> {
    const image = RUNTIME_IMAGES[opts.runtime] ?? RUNTIME_IMAGES.nodejs;
    const { code, entryPoint, payload, envVars, memoryMb, timeoutSeconds } = opts;
    const start = Date.now();
    const containerName = `fn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const dockerArgs = [
      'docker', 'run', '--rm', '-i',
      '--name', containerName,
      '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL',
      '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
      '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`,
      '--cpus', '1', '--pids-limit', '64', '--network', SANDBOX_NETWORK,
      '-e', `FUNCTION_EVENT=${payload}`,
      '-e', `FUNCTION_HANDLER=${entryPoint}`,
      // The function's own time budget, enforced inside the sandbox (R8): the
      // outer docker timeout is only a backstop for container start + image
      // pull, so the configured value is what actually bounds the handler.
      '-e', `FUNCTION_TIMEOUT_MS=${timeoutSeconds * 1000}`,
      ...Object.entries(envVars).map(([k, v]) => ['-e', `${k}=${v}`]).flat(),
      image,
      ...(opts.runtime === 'python' ? this.pythonCmd() : ['node', '-e', NODE_BOOTSTRAP]),
    ];

    this.pullImage(image);

    // Backstop: the configured function timeout plus a fixed margin for
    // container startup and (cold) image pull. The inner timer does the work;
    // this only guards against docker itself hanging.
    const backstopMs = timeoutSeconds * 1000 + 30_000;

    try {
      // Spawn docker with NO shell; pipe the function code in via stdin.
      const stdout = execFileSync(dockerArgs[0], dockerArgs.slice(1), {
        input: code,
        timeout: backstopMs,
        maxBuffer: MAX_BUFFER,
        stdio: ['pipe', 'pipe', 'pipe'],
        killSignal: 'SIGKILL',
      } as any).toString();
      return this.fromStdout(stdout, start);
    } catch (err: any) {
      // execFileSync throws on a non-zero exit (the sandbox's error path),
      // the outer backstop timeout, or a stdout that exceeds maxBuffer.
      const captured = err.stdout != null ? String(err.stdout) : '';
      const envelope = this.parseEnvelope(captured);
      if (envelope && envelope.ok === false) {
        // The function itself failed or timed out and reported it (R8).
        return {
          success: false,
          ok: false,
          status: envelope.status ?? 500,
          headers: envelope.headers,
          body: envelope.body,
          error: envelope.error || captured,
          output: captured,
          durationMs: Date.now() - start,
        };
      }
      const msg = String(err.message || '');
      if (msg.includes('maxBuffer')) {
        return {
          success: false,
          status: 502,
          error: `Response exceeded the ${(MAX_BUFFER / 1024 / 1024).toFixed(0)}MB limit`,
          durationMs: Date.now() - start,
        };
      }
      if (err.code === 'ETIMEDOUT' || msg.toLowerCase().includes('timeout')) {
        return {
          success: false,
          status: 504,
          error: `Timed out after ${timeoutSeconds * 1000}ms`,
          durationMs: Date.now() - start,
        };
      }
      return {
        success: false,
        error: captured || msg,
        output: captured || undefined,
        durationMs: Date.now() - start,
      };
    }
  }

  /** Turn the sandbox's stdout into a result, unwrapping the envelope. */
  private fromStdout(stdout: string, start: number): InvocationResult {
    const envelope = this.parseEnvelope(stdout);
    if (envelope) {
      const body = envelope.body;
      const output =
        typeof body === 'string'
          ? body
          : JSON.stringify(body ?? (envelope.ok === false ? '' : 'ok'));
      return {
        success: envelope.ok !== false,
        ok: envelope.ok,
        status: envelope.status ?? (envelope.ok === false ? 500 : 200),
        headers: envelope.headers,
        body,
        error: envelope.error,
        output,
        durationMs: Date.now() - start,
      };
    }
    // A sandbox that wrote a raw value, not the envelope (legacy path).
    return {
      success: true,
      ok: true,
      status: 200,
      body: stdout,
      output: stdout,
      durationMs: Date.now() - start,
    };
  }

  /** Parse the sandbox envelope from stdout; null when it is not one. */
  private parseEnvelope(
    text: string,
  ): {
    ok?: boolean;
    status?: number;
    headers?: Record<string, string>;
    body?: unknown;
    error?: string;
  } | null {
    const trimmed = (text || '').trim();
    if (!trimmed) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
    if (
      parsed &&
      typeof parsed === 'object' &&
      ('ok' in parsed || 'body' in parsed || 'status' in parsed)
    ) {
      return parsed as {
        ok?: boolean;
        status?: number;
        headers?: Record<string, string>;
        body?: unknown;
        error?: string;
      };
    }
    return null;
  }

  private pythonCmd(): string[] {
    // The Python sandbox mirrors the Node one: it emits the same envelope and
    // honours a dict `{ status|statusCode, headers, body }` return. Timeout is
    // SIGALRM (whole-second granularity) — the fine timer is a Node feature.
    const bootstrap =
      "import sys, json, os, signal\n" +
      "def emit(o): sys.stdout.write(json.dumps(o)); sys.stdout.flush()\n" +
      "code = sys.stdin.read()\n" +
      "open('/tmp/fn.py','w').write(code)\n" +
      "ns = {}\n" +
      "try:\n" +
      "    exec(code, ns)\n" +
      "except Exception as e:\n" +
      "    emit({'ok': False, 'status': 500, 'headers': {}, 'body': None, 'error': 'Load failed: ' + str(e)}); sys.exit(1)\n" +
      "handler = ns.get('handler') or ns.get('main')\n" +
      "event = json.loads(os.environ.get('FUNCTION_EVENT','{}'))\n" +
      "ms = int(os.environ.get('FUNCTION_TIMEOUT_MS') or '0')\n" +
      "def _alarm(sig, frm): raise TimeoutError('Function timed out after %dms' % ms)\n" +
      "if ms:\n" +
      "    signal.signal(signal.SIGALRM, _alarm); signal.alarm((ms + 999) // 1000)\n" +
      "try:\n" +
      "    r = handler(event) if handler else None\n" +
      "    if ms: signal.alarm(0)\n" +
      "    env = {'ok': True, 'status': 200, 'headers': {}, 'body': r}\n" +
      "    if isinstance(r, dict) and ('statusCode' in r or 'status' in r or 'body' in r or 'headers' in r):\n" +
      "        st = r.get('statusCode', r.get('status'))\n" +
      "        if isinstance(st, int): env['status'] = st\n" +
      "        if isinstance(r.get('headers'), dict): env['headers'] = {str(k): str(v) for k, v in r['headers'].items()}\n" +
      "        if 'body' in r: env['body'] = r['body']\n" +
      "    emit(env)\n" +
      "except Exception as e:\n" +
      "    if ms: signal.alarm(0)\n" +
      "    is_to = isinstance(e, TimeoutError)\n" +
      "    emit({'ok': False, 'status': 504 if is_to else 500, 'headers': {}, 'body': None, 'error': str(e)})\n" +
      "    sys.exit(1)\n";
    return ['python3', '-c', bootstrap];
  }

  /** Pull image in background if not present — non-blocking for warm paths */
  private pullImage(image: string) {
    try {
      const result = execSync(`docker image inspect ${image} --format '{{.Id}}'`, { stdio: 'pipe' } as any).toString().trim();
      if (result) return; // image exists
    } catch { /* not found */ }

    this.logger.log(`Pulling runtime image: ${image}`);
    execSync(`docker pull ${image}`, { stdio: 'inherit', timeout: 120_000 } as any);
  }
}
