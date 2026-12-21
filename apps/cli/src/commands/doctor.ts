/**
 * CLI command — fidscript doctor / fidscript status.
 *
 * M7 §4/§5/§6a: host-local, READ-ONLY platform self-checks. They run on the
 * machine FIDScript is installed on, shell out to `git` / `docker` / the
 * filesystem, and make NO platform or credential change. Their job is to
 * answer "is this install reproducible, versioned, coherent, and ready to
 * migrate?" — the same drift the 2026-12-21 audit surfaced.
 *
 *   fidscript doctor            full §5 checklist + "Migration ready?"
 *   fidscript doctor --json     machine form (CI / migrate consumes it)
 *   fidscript status            the thin subset: version pin + compose + fleet
 *
 * Every check is defensive: a missing `git`/`docker`/path downgrades that
 * check to "warn: unavailable", never a hard crash. `level` is ok | warn |
 * fail; any `fail` counts as a migration blocker.
 */
import { Command } from 'commander';
import { spawnSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { homedir, tmpdir } from 'os';

type Level = 'ok' | 'warn' | 'fail';
interface Check {
  id: string;
  label: string;
  level: Level;
  detail: string;
}

interface Report {
  generated_at: string;
  host: string;
  repo_dir: string;
  checks: Check[];
  blockers: number;
  migration_ready: boolean;
}

// ── helpers ─────────────────────────────────────────────────────────────────

function run(cmd: string, args: string[], opts?: { cwd?: string; input?: string }) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, ...opts });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  return {
    ok: r.status === 0,
    code: r.status ?? -1,
    out: out.trim(),
    // A "not found" from the shell (127) means the tool is absent, distinct
    // from a tool-present-but-failed (non-zero).
    absent: r.status === 127 || /command not found/i.test(out),
  };
}

/** Where the platform source checkout lives. Env override, then the live
 *  install location, then "am I already inside a checkout?". */
function resolveRepoDir(): string {
  const env = process.env.FIDSCRIPT_REPO_DIR;
  if (env && existsSync(env)) return env;
  for (const c of ['/opt/fidscript-deploy']) {
    if (existsSync(`${c}/installer/docker/docker-compose.yml`)) return c;
  }
  // Inside a dev checkout (cwd has the compose)? Use it.
  const here = run('git', ['rev-parse', '--show-toplevel']);
  if (here.ok && here.out && existsSync(`${here.out}/installer/docker/docker-compose.yml`)) {
    return here.out;
  }
  return '/opt/fidscript-deploy';
}

// ── the §5 checks ───────────────────────────────────────────────────────────

function checkInstallReproducible(repo: string): Check {
  const need = [
    'installer/docker/acme-wildcard/Dockerfile',
    'installer/docker/acme-wildcard/loop.sh',
    'installer/config/nats-server.conf',
    'installer/config/services.tsv',
    'installer/config/stalwart/config.json',
  ];
  const missing = need.filter((p) => !existsSync(`${repo}/${p}`));
  // P0-1: no absolute dev-machine build context in the compose.
  const compose = `${repo}/installer/docker/docker-compose.yml`;
  let absPath = '';
  if (existsSync(compose)) {
    const abs = readFileSync(compose, 'utf8').match(/context:\s*(\/\S+)/g);
    absPath = abs?.join(' ') ?? '';
  }
  if (missing.length && absPath) {
    return { id: 'install-reproducible', label: 'Install reproducible', level: 'fail',
      detail: `missing in checkout: ${missing.join(', ')}; absolute build context: ${absPath}` };
  }
  if (missing.length) {
    return { id: 'install-reproducible', label: 'Install reproducible', level: 'fail',
      detail: `missing P0 files: ${missing.join(', ')}` };
  }
  if (absPath) {
    return { id: 'install-reproducible', label: 'Install reproducible', level: 'fail',
      detail: `absolute build context (dev-machine path): ${absPath}` };
  }
  return { id: 'install-reproducible', label: 'Install reproducible', level: 'ok',
    detail: 'all P0 installer files present; no absolute build context' };
}

function checkVersionPin(repo: string): Check {
  const desc = run('git', ['describe', '--tags', '--always'], { cwd: repo });
  if (desc.absent || !desc.ok) {
    return { id: 'version-pin', label: 'Release pin', level: 'warn',
      detail: desc.absent ? 'git unavailable — cannot verify pin' : `not a git checkout or no tags (${desc.out || 'describe failed'})` };
  }
  const version = existsSync(`${repo}/VERSION`) ? readFileSync(`${repo}/VERSION`, 'utf8').trim() : '';
  const onTag = /^v\d/.test(desc.out);
  const level: Level = onTag ? 'ok' : 'warn';
  return { id: 'version-pin', label: 'Release pin', level,
    detail: `checkout at ${desc.out}${version ? ` (platform VERSION ${version})` : ''}${onTag ? ' — pinned release' : ' — moving HEAD, not a tag'}` };
}

function checkFleetCoherent(): Check {
  const ps = run('docker', ['ps', '--filter', 'name=fidscript', '--format', '{{.Names}}\t{{.Status}}']);
  if (ps.absent) return { id: 'fleet-coherent', label: 'Fleet coherent', level: 'warn', detail: 'docker unavailable' };
  if (ps.code !== 0) return { id: 'fleet-coherent', label: 'Fleet coherent', level: 'fail', detail: `docker ps failed: ${ps.out}` };
  const lines = ps.out ? ps.out.split('\n').filter(Boolean) : [];
  const restarting = lines.filter((l) => /restarting|unhealthy/i.test(l));
  // The three known ad-hoc traefik squatters on 180/1443 (audit §3.6).
  const all = run('docker', ['ps', '-a', '--filter', 'name=tc', '--filter', 'name=brave_joliot', '--filter', 'name=lucid_mclean', '--format', '{{.Names}}\t{{.Status}}']);
  const squatters = all.ok && all.out ? all.out.split('\n').filter((l) => l && /restarting|error/i.test(l)) : [];
  if (restarting.length) {
    return { id: 'fleet-coherent', label: 'Fleet coherent', level: 'fail',
      detail: `${restarting.length} fidscript container(s) restarting/unhealthy: ${restarting.join('; ').slice(0, 160)}` };
  }
  const detail = squatters.length
    ? `fleet healthy (${lines.length} up); ${squatters.length} ad-hoc traefik squatter(s) in error loop: ${squatters.join(', ')}`
    : `fleet healthy — ${lines.length} fidscript container(s) up`;
  return { id: 'fleet-coherent', label: 'Fleet coherent', level: squatters.length ? 'warn' : 'ok', detail };
}

function checkImagesVersioned(): Check {
  const imgs = run('docker', ['images', '--filter', 'reference=fidscript*', '--format', '{{.Repository}}:{{.Tag}}']);
  if (imgs.absent) return { id: 'images-versioned', label: 'Images versioned', level: 'warn', detail: 'docker unavailable' };
  const latest = (imgs.out ? imgs.out.split('\n') : []).filter((t) => /:latest$/.test(t));
  if (latest.length) {
    return { id: 'images-versioned', label: 'Images versioned', level: 'warn',
      detail: `${latest.length} fidscript* image(s) tagged :latest (unpinned = drift-prone): ${latest.slice(0, 6).join(', ')}${latest.length > 6 ? ' …' : ''}` };
  }
  return { id: 'images-versioned', label: 'Images versioned', level: 'ok', detail: 'no :latest fidscript* images' };
}

function checkBackupRecency(): Check {
  // The control-plane backup store is inside MinIO; the last dump's mtime is
  // the recency signal. Best-effort: if we can't reach the store, warn, not fail.
  const ls = run('bash', ['-lc', 'docker exec fidscript_minio mc ls --recursive --json backups-platform/ 2>/dev/null | tail -n 1 || true']);
  if (ls.out && ls.out.includes('"key"')) {
    try {
      const j = JSON.parse(ls.out);
      const last = j.last_modified ?? j.lastModified ?? '';
      return { id: 'backup-recency', label: 'Backup recency', level: 'ok',
        detail: `newest control-plane backup object: ${last} (coverage gap: proj_*/stalwart/functions/evolution/minio/registry/secrets — see M7 §1)` };
    } catch { /* fall through */ }
  }
  return { id: 'backup-recency', label: 'Backup recency', level: 'warn',
    detail: 'could not read the newest backups-platform object (minio/mc unreachable) — coverage gap stands (no automated backup of the §1 PRECIOUS rows)' };
}

function checkDiskHeadroom(): Check {
  const df = run('docker', ['system', 'df']);
  if (df.absent) return { id: 'disk-headroom', label: 'Disk headroom', level: 'warn', detail: 'docker unavailable' };
  const m = df.out?.match(/(\d+(?:\.\d+)?)%?/);
  // Report the raw line and call out the known orphaned observability volumes.
  const orphan = run('docker', ['volume', 'ls', '--format', '{{.Name}}']);
  const orphanNames = orphan.out ? orphan.out.split('\n').filter((v) => /prometheus|loki|grafana/.test(v)) : [];
  const detail = `docker system df: ${df.out?.split('\n')[0] ?? ''}${orphanNames.length ? `; orphaned observability volumes reclaimable: ${orphanNames.join(', ')}` : ''}`;
  void m;
  return { id: 'disk-headroom', label: 'Disk headroom', level: 'warn', detail: detail.slice(0, 200) };
}

function checkSecretsPresent(repo: string): Check {
  const dir = `${repo}/installer/docker/secrets`;
  if (!existsSync(dir)) {
    return { id: 'secrets-present', label: 'Secrets present', level: 'warn', detail: `secrets dir not at ${dir} (fresh/remote checkout?)` };
  }
  const critical = ['api.env', 'pgbouncer_userlist.txt', 'encryption_key', 'db_admin_password', 'jwt_secret'];
  const missing = critical.filter((f) => !existsSync(`${dir}/${f}`));
  if (missing.length) {
    return { id: 'secrets-present', label: 'Secrets present', level: 'fail', detail: `missing CRITICAL secret file(s): ${missing.join(', ')}` };
  }
  return { id: 'secrets-present', label: 'Secrets present', level: 'ok', detail: 'critical secret files present' };
}

function checkDomainIndependence(repo: string): Check {
  // The hardcoded-residual set (EXTERNAL_DEPENDENCIES domain scan). A light
  // grep: flag the known Stalwart IP literal + committed products.yml routers.
  const found: string[] = [];
  const stalwartConf = `${repo}/installer/config/stalwart/config.json`;
  // The 10.0.8.2 literal lives in the live .env, not this generic file — so
  // only report if the generic config itself still hardcodes a private IP.
  if (existsSync(stalwartConf) && /10\.0\.8\.\d/.test(readFileSync(stalwartConf, 'utf8'))) found.push('stalwart/config.json hardcodes a private IP');
  const products = `${repo}/installer/docker/traefik/dynamic/products.yml`;
  if (existsSync(products) && /fidscript\.com/.test(readFileSync(products, 'utf8'))) found.push('products.yml carries committed fidscript.com routers (7-file hand-edit set)');
  if (found.length) {
    return { id: 'domain-independence', label: 'Domain independence', level: 'warn', detail: found.join('; ') };
  }
  return { id: 'domain-independence', label: 'Domain independence', level: 'ok', detail: 'no hardcoded-domain residual detected in the checked files' };
}

// ── assembly ────────────────────────────────────────────────────────────────

function buildReport(): Report {
  const repo = resolveRepoDir();
  const checks: Check[] = [
    checkInstallReproducible(repo),
    checkVersionPin(repo),
    checkFleetCoherent(),
    checkImagesVersioned(),
    checkBackupRecency(),
    checkDiskHeadroom(),
    checkSecretsPresent(repo),
    checkDomainIndependence(repo),
  ];
  const blockers = checks.filter((c) => c.level === 'fail').length;
  return {
    generated_at: new Date().toISOString(),
    host: (run('uname', ['-n']).out || homedir()),
    repo_dir: repo,
    checks,
    blockers,
    migration_ready: blockers === 0,
  };
}

const LEVEL_RANK: Record<Level, number> = { ok: 0, warn: 1, fail: 2 };
function worst(...levels: Level[]): Level {
  return levels.reduce<Level>((a, b) => (LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a), 'ok');
}

function printReport(r: Report, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - s.length));
  console.log(`fidscript doctor — ${r.repo_dir}`);
  console.log(`host ${r.host} · generated ${r.generated_at}`);
  console.log('');
  for (const c of r.checks) {
    const mark = c.level === 'ok' ? '✓' : c.level === 'warn' ? '△' : '✗';
    console.log(`  ${mark} ${pad(c.label, 22)} ${c.detail}`);
  }
  console.log('');
  console.log(
    r.migration_ready
      ? `  Migration ready: YES`
      : `  Migration ready: NO (${r.blockers} blocker${r.blockers === 1 ? '' : 's'})`,
  );
}

// ── command wiring ──────────────────────────────────────────────────────────

export function registerDoctorCommands(program: Command): void {
  program
    .command('doctor')
    .description('Read-only platform self-check: reproducible install, release pin, fleet, backups, disk, secrets, domain independence — "is this ready to migrate?"')
    .option('--json', 'machine-readable report')
    .action((opts: { json?: boolean }) => {
      const r = buildReport();
      printReport(r, !!opts.json);
      // A hard fail is a real blocker → non-zero exit so CI / migrate can gate.
      process.exitCode = r.migration_ready ? 0 : 1;
    });

  // status: the thin subset an operator wants before touching anything.
  program
    .command('status')
    .description('Quick platform status: version pin + install reproducible + fleet coherent')
    .option('--json', 'machine-readable')
    .action((opts: { json?: boolean }) => {
      const r = buildReport();
      const subset = r.checks.filter((c) =>
        ['version-pin', 'install-reproducible', 'fleet-coherent'].includes(c.id),
      );
      const level = worst(...subset.map((c) => c.level));
      if (opts.json) {
        console.log(JSON.stringify({ subset, overall: level }, null, 2));
      } else {
        for (const c of subset) {
          const mark = c.level === 'ok' ? '✓' : c.level === 'warn' ? '△' : '✗';
          console.log(`  ${mark} ${c.label}: ${c.detail}`);
        }
      }
      process.exitCode = level === 'fail' ? 1 : 0;
    });
}

// keep a reference so bundlers don't tree-shake the tmp helper in edge builds
void tmpdir;
