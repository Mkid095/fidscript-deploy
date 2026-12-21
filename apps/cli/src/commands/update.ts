/**
 * CLI command — fidscript update.
 *
 * Asks the platform registry for the newest @fidscript-deploy/cli and,
 * when it is newer than the running one, upgrades the global install in
 * place. The version check is against the registry the operator is
 * pointed at (the platform's own — the copy on public npm lags it), so
 * "up to date" means up to date with the platform, not with npmjs.
 *
 *   fidscript update          check; when behind, upgrade in place
 *   fidscript update --check  report only — never writes
 */
import { Command } from 'commander';
import { spawnSync } from 'child_process';
import { existsSync, readFileSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { ask } from '../utils/prompt';
import { registryUrl } from './registry-auth';
import { getPackument } from './registry-client';

const PACKAGE_NAME = '@fidscript-deploy/cli';

/**
 * The running CLI's own version. Walks up from this module to the
 * nearest package.json that names itself as the CLI — the built install
 * keeps it two levels up, a pnpm layout may keep it deeper.
 */
export function currentCliVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'package.json');
    if (existsSync(candidate)) {
      try {
        const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: string; version?: string };
        if (pkg.name === PACKAGE_NAME) return pkg.version ?? '0.0.0';
      } catch {
        // Unreadable — fall through and look higher.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return 'unknown';
}

/**
 * Compare `a` and `b` as semver, newest-first: positive when a is newer,
 * 0 when equal. Digits win; a pre-release sorts before its release
 * (1.4.0-beta < 1.4.0), which keeps a tag flip to a pre-release from
 * looking like an upgrade.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): Array<number | string> => {
    const [core, pre] = v.replace(/^[v=]+\s*/, '').split('-');
    const nums = core.split('.').map((part) => Number.parseInt(part, 10));
    return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, pre ?? ''];
  };
  const [av, bv] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    if (Number(av[i]) !== Number(bv[i])) return Number(av[i]) > Number(bv[i]) ? 1 : -1;
  }
  if (String(av[3]) !== String(bv[3])) return String(av[3]) === '' ? 1 : -1;
  return 0;
}

/** The registry's `latest` tag for the CLI — null when it cannot be read. */
export async function latestCliVersion(registry = registryUrl()): Promise<string | null> {
  try {
    const packument = await getPackument({ registryUrl: registry }, PACKAGE_NAME);
    const latest = packument['dist-tags']?.latest;
    return latest ? String(latest) : null;
  } catch {
    return null;
  }
}

/**
 * The package manager to upgrade under. The running install was made by
 * exactly one of them, and only that one can write to its global location:
 * npm (nvm/global node) and pnpm use different trees, and on this kind of
 * machine pnpm's global bin directory is not on PATH — so guessing pnpm
 * when npm owns the binary is a guaranteed EACCES-style failure.
 *
 * Decision: whichever global prefix the running binary actually lives in
 * owns the upgrade; when that cannot be told, prefer pnpm, then npm.
 */
export function pickPackageManager(): 'pnpm' | 'npm' | null {
  const running = process.argv[1] ?? '';
  if (running) {
    let resolved: string;
    try {
      resolved = realpathSync(running);
    } catch {
      resolved = running;
    }
    const prefixes: Array<[string, 'pnpm' | 'npm']> = [
      [spawnSync('pnpm', ['root', '-g'], { encoding: 'utf8', stdio: 'pipe' }).stdout?.trim(), 'pnpm'],
      [spawnSync('pnpm', ['bin', '-g'], { encoding: 'utf8', stdio: 'pipe' }).stdout?.trim(), 'pnpm'],
      [join(homedir(), '.local', 'share', 'pnpm'), 'pnpm'],
      [spawnSync('npm', ['prefix', '-g'], { encoding: 'utf8', stdio: 'pipe' }).stdout?.trim(), 'npm'],
    ];
    for (const [prefix, pm] of prefixes) {
      if (prefix && resolved.startsWith(prefix.replace(/\/+$/, ''))) return pm;
    }
  }
  for (const pm of ['pnpm', 'npm'] as const) {
    const probe = spawnSync(pm, ['--version'], { encoding: 'utf8' });
    if (!probe.error) return pm;
  }
  return null;
}

/** The exact install command, for the operator to copy when anything goes sideways. */
export function installCommand(pm: 'pnpm' | 'npm', target: string, registry: string): string {
  const pkg = `${PACKAGE_NAME}@${target}`;
  return pm === 'pnpm'
    ? `${pm} add -g ${pkg} --registry=${registry}`
    : `${pm} install -g ${pkg} --registry=${registry}`;
}

/**
 * Upgrade the global install to `target` under `pm`. The global location
 * usually needs root on a system node, so a write failure is reported as
 * the same command with sudo in front of it, not a stack trace.
 */
export async function upgradeCli(
  pm: 'pnpm' | 'npm',
  target: string,
  registry: string,
): Promise<{ ok: boolean; message: string }> {
  const cmd = installCommand(pm, target, registry);
  const run = spawnSync(cmd, { stdio: 'inherit', shell: true });
  if (run.status === 0) return { ok: true, message: `Upgraded ${PACKAGE_NAME} to ${target} with ${pm}.` };
  const detail =
    /EACCES|EEXIST|permission denied|errno/i.test(String(run.stderr ?? ''))
      ? `\n  sudo ${cmd}`
      : '';
  return { ok: false, message: `${pm} finished with status ${run.status ?? 'error'}.${detail}` };
}

export function addUpdateCommand(program: Command): void {
  program
    .command('update')
    .description('Check the platform registry for a newer CLI and upgrade in place')
    .option('--check', 'Only report; do not upgrade')
    .action(async (opts: { check?: boolean }) => {
      const registry = registryUrl();
      const current = currentCliVersion();
      console.log(`Checking ${registry} for a newer ${PACKAGE_NAME}…`);

      const latest = await latestCliVersion(registry);
      if (!latest) {
        console.error(`Could not read the version list from ${registry}. Is it reachable?`);
        process.exit(1);
      }

      // Already ahead of the registry's latest (a hand-built or reset tag):
      // never step backwards.
      if (current !== 'unknown' && compareVersions(current, latest) > 0) {
        console.log(`You are on ${current}; the registry's latest is ${latest}. Nothing to do.`);
        return;
      }
      if (current !== 'unknown' && current === latest) {
        console.log(`You are up to date (on ${current}).`);
        return;
      }

      console.log(`A newer version is out: ${current === 'unknown' ? 'an unknown build' : current} → ${latest}`);
      if (opts.check) {
        console.log('(--check) nothing was changed. Run `fidscript update` to upgrade.');
        return;
      }

      // npx runs from a cache, not a global install — the upgrade would not
      // change this process, so say where to run it from instead.
      if (process.argv[1]?.includes('_npx')) {
        console.log(
          'This is running from an npx cache. Upgrade a real install instead:\n' +
            `  ${installCommand('npm', latest, registry)}\n` +
            '  fidscript update',
        );
        return;
      }

      const pm = pickPackageManager();
      if (!pm) {
        console.error(`Neither pnpm nor npm is on this machine — install one, then re-run:\n  ${installCommand('npm', latest, registry)}`);
        process.exit(1);
      }

      if (process.stdin.isTTY) {
        const confirm = await ask(`Upgrade ${PACKAGE_NAME} ${current} → ${latest} with ${pm}? (y/N)`);
        if (!/^y(es)?$/i.test(confirm.trim())) {
          console.log('Skipped. The command when ready:');
          console.log(`  ${installCommand(pm, latest, registry)}`);
          return;
        }
      }

      const result = await upgradeCli(pm, latest, registry);
      console.log(result.message);
      if (result.ok) {
        console.log('Done — the next `fidscript` run is the new version.');
      } else {
        console.log(`Install it by hand:\n  ${installCommand(pm, latest, registry)}`);
        process.exit(1);
      }
    });
}
