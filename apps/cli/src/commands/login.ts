/**
 * CLI command — fidscript login.
 *
 *   fidscript login            device login (the Vercel-style path): a short
 *                              code on the screen, sign in in the browser,
 *                              the key lands here — no API URL, no email
 *   fidscript login --key <k>  store a key minted in the dashboard
 *   fidscript login <key>      same, positional (and --token is an alias)
 *
 * The device path is the OAuth-shaped one: the terminal asks the platform
 * for a code, the browser signs in (the credential), the person confirms
 * the device and picks the permission (the decision), and the approval
 * hands a revocable key back to this machine. The platform's address is
 * resolved, never guessed: it comes from the registry the install was
 * routed to, or falls back to the public platform — so a self-hosted box
 * works with zero configuration.
 */
import { spawn } from 'node:child_process';
import { accessSync } from 'node:fs';
import * as path from 'node:path';
import { arch, hostname, platform } from 'node:os';
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { FidscriptClient } from '@fidscript-deploy/sdk';
import { saveConfig, loadConfig, addKey, setApiKey } from '../config/index';
import { saveRegistryCredential } from './registry-auth';
import { configureNpmrc, MANAGED_SCOPES } from './registry-npmrc';
import { apiUrlFor } from '../url';

export interface LoginContext {
  apiUrl?: string;
}

interface LoginOpts {
  name?: string;
  token?: string;
  key?: string;
  /** Present when --no-registry is NOT passed (commander's negation). */
  registry?: boolean;
}

function die(msg: string): never {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function short(err: unknown): string {
  return (err as { message?: string })?.message ?? String(err);
}

/** This machine's own version, read next to the running entry point. */
function cliVersion(): string {
  try {
    // dist/bin/fidscript.js → ../../package.json (the published package).
    const here = path.dirname(new URL(import.meta.url).pathname);
    const pkg = JSON.parse(
      readFileSync(path.join(here, '../../package.json'), 'utf8'),
    ) as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Point the machine's browser at the device screen. When there is no
 * browser on the machine (an SSH session, a CI runner, a bare container),
 * the address is printed instead — it is a copy-pasteable one, and the
 * terminal keeps waiting on its side.
 *
 * A missing browser binary is not a throw — `spawn` reports it on an
 * asynchronous `error` event, and an unhandled one crashes Node. The
 * opener is pre-flighted against the PATH, and the `error` event is
 * swallowed, so the open is best-effort on every platform: the caller
 * always shows the link, and the link is the thing that is never lost.
 */
function openBrowser(url: string): boolean {
  const isWin = platform() === 'win32';
  const cmd = isWin ? 'cmd' : platform() === 'darwin' ? 'open' : 'xdg-open';
  const args = isWin ? ['/c', 'start', '', url] : [url];
  if (!isWin && !whichOnPath(cmd)) return false;
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {
      /* headless machine — the link printed by the caller is the fallback */
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Is a binary resolvable on the PATH? A plain file check, no `which`. */
function whichOnPath(bin: string): boolean {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    try {
      accessSync(path.join(dir, bin));
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
}

/** The platform's address for this machine, resolved not guessed. */
function resolveApiUrl(ctx: LoginContext): Promise<void> {
  // The resolver walks env → saved config → the registry the install was
  // routed to → the public floor. Nothing here is a prompt.
  const resolved = apiUrlFor();
  saveConfig({ ...loadConfig(), apiUrl: resolved });
  void ctx;
  return Promise.resolve();
}

/**
 * The device-code path: ask the platform for a code, open the browser, and
 * wait for the approval to come home.
 *
 * The request is anonymous — the terminal holds nothing — and names no
 * email: the account is the one who signs in on the other side. What is
 * sent is the machine's own account of itself, shown back on the screen so
 * the person confirms *this* device before granting it anything. The
 * check-in is a bounded wait that honors the platform's prescribed
 * interval — not a busy poll — and stops when the answer is final.
 */
async function runDeviceLogin(opts: LoginOpts): Promise<void> {
  await resolveApiUrl({});
  const apiUrl = loadConfig().apiUrl;
  const anon = new FidscriptClient({ baseURL: apiUrl });

  const deviceInfo = {
    os: platform(),
    arch: arch(),
    hostname: hostname(),
    application: 'FIDScript CLI',
    cliVersion: cliVersion(),
  };

  const created = await anon
    .post<{
      code: string;
      verificationUrl: string;
      expiresIn: number;
      pollingInterval: number;
    }>('/api/v1/auth/device-code', { deviceInfo })
    .catch((e) => die(`Could not start the device login: ${short(e)}`));

  const url = `${created.verificationUrl}${created.verificationUrl.includes('?') ? '&' : '?'}code=${encodeURIComponent(created.code)}`;
  const opened = openBrowser(url);

  console.log('');
  console.log('  To authenticate this device, visit:');
  console.log('');
  console.log(`  ${url}`);
  console.log('');
  console.log('  Enter this verification code:');
  console.log(`    ${created.code}`);
  console.log('');
  console.log(`  This code expires in ${Math.round(created.expiresIn / 60)} minutes.`);
  console.log('  Press Ctrl+C to cancel.');
  console.log('');
  if (opened) {
    console.log('  The browser is open — sign in, confirm the device, choose the permission.');
  } else {
    console.log('  No browser here — open the address above yourself, then come back.');
  }
  console.log('');
  console.log('  Waiting for browser authorization…');

  // A clean cancel: the code just lapses, nothing is stored.
  let cancelled = false;
  const onSigint = () => {
    cancelled = true;
    console.log('\n  Cancelled. Run fidscript login to try again.');
    process.exit(0);
  };
  process.on('SIGINT', onSigint);

  const deadline = Date.now() + created.expiresIn * 1000 + 30_000;
  let interval = created.pollingInterval * 1000;
  try {
    for (;;) {
      if (cancelled) return;
      const result = await anon.get<{
        status:
          | 'authorization_pending'
          | 'slow_down'
          | 'access_denied'
          | 'expired_token'
          | 'success'
          | 'unknown';
        interval?: number;
        key?: string;
        keyId?: string;
        keyName?: string;
        email?: string;
      }>(`/api/v1/auth/device-link/poll?code=${encodeURIComponent(created.code)}`)
        .catch((e) => {
          // A network blip mid-wait is not a final answer: note it, keep
          // the window open, and try again on the next tick.
          console.log(`  (waiting… ${short(e)})`);
          return { status: 'authorization_pending' as const, interval: created.pollingInterval };
        });

      if (result.status === 'success' && result.key) {
        addKey(result.keyName ?? 'cli-device-link', result.key, result.keyId);
        console.log('');
        console.log('  ✓ Authentication successful!');
        await printIdentity(apiUrl, result.key);
        await linkRegistry(apiUrl, result.key, opts);
        console.log('\n  Your device is now connected to FIDScript.');
        console.log('  Run `fidscript whoami` to view your account.');
        console.log('  Run `fidscript help` to explore available commands.');
        return;
      }
      if (result.status === 'access_denied') die('The request was denied. Run fidscript login again.');
      if (result.status === 'expired_token') die('The code has expired. Run fidscript login again.');
      if (result.status === 'unknown') die('No device at that code. Run fidscript login again.');
      if (result.status === 'slow_down') {
        // The platform asked for a slower pace: honor it, not our own.
        if (result.interval) interval = result.interval * 1000;
      } else if (result.interval) {
        interval = result.interval * 1000;
      }
      if (Date.now() > deadline) die('The code has expired. Run fidscript login again.');
      await sleep(interval);
    }
  } finally {
    process.off('SIGINT', onSigint);
  }
}

/** The identity block: who this key is, from the platform — not a guess. */
async function printIdentity(apiUrl: string, key: string): Promise<void> {
  try {
    const client = new FidscriptClient({ apiKey: key, baseURL: apiUrl });
    const me = await client.get<{ user?: { name?: string; email?: string; role?: string } }>(
      '/api/v1/auth/me',
    );
    const email = me.user?.email;
    const name = me.user?.name;
    if (name) console.log(`  Logged in as: ${name}`);
    if (email) console.log(`  Account: ${email}`);
    const projects = await client.get<{ projects?: Array<{ name: string; role?: string }> }>(
      '/api/v1/projects',
    ).catch(() => ({ projects: [] }));
    const list = projects.projects ?? [];
    if (list.length > 0) {
      console.log(`  Workspaces (${list.length}):`);
      for (const project of list.slice(0, 5)) {
        console.log(`    - ${project.name}${project.role ? ` (${project.role})` : ''}`);
      }
      if (list.length > 5) console.log(`    …and ${list.length - 5} more`);
    }
  } catch {
    // The key is stored either way; the identity read is a nice-to-have.
  }
}

/** The registry link and the npm routing — the "one login reaches everything" half. */
async function linkRegistry(apiUrl: string, key: string, opts: LoginOpts): Promise<void> {
  if (opts.registry === false) {
    console.log('  Registry: not linked (--no-registry)');
    return;
  }
  try {
    const raw = new FidscriptClient({ apiKey: key, baseURL: apiUrl });
    const linked = await raw.post<{
      registryUrl: string;
      registryUser: string;
      registryToken: string;
      linked: boolean;
    }>('/api/v1/auth/registry/link');
    saveRegistryCredential({
      token: linked.registryToken,
      username: linked.registryUser,
      registryUrl: linked.registryUrl,
    });
    configureNpmrc(linked.registryUrl, linked.registryToken);
    console.log(
      `  Registry: linked as ${linked.registryUser} — npm (${MANAGED_SCOPES.join(', ')}) now resolves from ${linked.registryUrl}`,
    );
  } catch (e) {
    console.log(`  Registry: not linked (${short(e)}). Later: fidscript registry link`);
  }
}

/** The raw path: a key that already exists (minted in the dashboard, or CI). */
function runRawKey(key: string, opts: LoginOpts): void {
  const trimmed = key.trim();
  if (!trimmed) die('A key is required.');
  if (!/^fsk_/.test(trimmed) && !/^fpk_/.test(trimmed)) {
    die('That does not read as a platform key (fsk_… account, fpk_… project).');
  }
  addKey(opts.name ?? 'raw-key', trimmed);
  console.log('Stored the key as the active credential in ~/.fidscript/');
  console.log('Run fidscript whoami to check it.');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function addLoginCommand(program: Command, ctx: LoginContext): void {
  program
    .command('login [key]')
    .description(
      'Connect the CLI: a device code you approve in the browser, or store a key: fidscript login --key <fsk_…>',
    )
    .option('--key <key>', 'Store a key minted in the dashboard (fsk_… / fpk_…)')
    .option('--token <token>', 'Alias for --key (a raw access token)')
    .option('-n, --name <name>', 'Name for the stored key')
    .option('--no-registry', 'Skip linking the registry account')
    .action(async (positionalKey: string | undefined, opts: LoginOpts) => {
      const rawKey = opts.key ?? opts.token ?? positionalKey;
      if (rawKey) {
        runRawKey(rawKey, opts);
        return;
      }
      await runDeviceLogin(opts);
    });
}
