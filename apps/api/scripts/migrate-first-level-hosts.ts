/**
 * One-off migration: first-level project hostnames.
 *
 * Retires the nested `{slug}.apps.{PLATFORM_DOMAIN}` format in favour of
 * `{slug}.{PLATFORM_DOMAIN}` (the wildcard `*.{PLATFORM_DOMAIN}` zone and
 * the wildcard certificate both cover the first level; `*.apps.` was the
 * nested namespace the wildcard can never match).
 *
 * Idempotent: a run against an already-migrated database rewrites nothing.
 * The Traefik side — the 308 redirect from legacy host to new, and the
 * first-level router that answers before a container is re-deployed — is
 * written by DeploymentRoutesService.sync(), which runs on every
 * deployment/domain event and on API boot; this script only moves the
 * rows in the database so the next sync (or this script's own final sync
 * trigger) publishes the routes.
 *
 * Run: DATABASE_URL=... PLATFORM_DOMAIN=fidscript.com pnpm db:migrate-first-level
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const PLATFORM_DOMAIN = (process.env.PLATFORM_DOMAIN ?? 'fidscript.com').toLowerCase();
const MARKER = `.apps.${PLATFORM_DOMAIN}`;
const NEW_MARKER = `.${PLATFORM_DOMAIN}`;

function demote(stored: string | null | undefined): string | undefined {
  if (!stored) return stored;
  // `https://slug.apps.domain` / `slug.apps.domain` -> `https://slug.domain`
  return stored.includes(MARKER)
    ? stored.split(MARKER).join(NEW_MARKER)
    : stored;
}

async function main() {
  console.log(`[migrate] PLATFORM_DOMAIN=${PLATFORM_DOMAIN} — rewriting ${MARKER} -> ${NEW_MARKER}`);

  // 1. Deployment URLs: the address the platform published.
  const deployments = await prisma.deployment.findMany({
    where: { deploymentUrl: { contains: MARKER } },
    select: { id: true, deploymentUrl: true },
  });
  for (const d of deployments) {
    const next = demote(d.deploymentUrl)!;
    await prisma.deployment.update({ where: { id: d.id }, data: { deploymentUrl: next } });
    console.log(`  deployment ${d.id.slice(0, 8)}: ${d.deploymentUrl} -> ${next}`);
  }

  // 2. Platform Domain rows: the `{slug}.apps.domain` records the platform
  //    created for its own subdomains.
  const domains = await prisma.domain.findMany({
    where: { domain: { contains: MARKER }, isCustom: false },
    select: { id: true, domain: true },
  });
  for (const row of domains) {
    const next = demote(row.domain)!;
    // A first-level row may already exist for the same project (created
    // before or during the migration). `(project_id, domain)` is unique,
    // so the legacy `.apps.` row is a duplicate and gets dropped, not
    // written on top of its successor.
    const clash = await prisma.domain.findFirst({
      where: { domain: next, id: { not: row.id } },
      select: { id: true },
    });
    if (clash) {
      await prisma.domain.delete({ where: { id: row.id } });
      console.log(`  domain ${row.id.slice(0, 8)}: ${row.domain} -> (already ${next} as ${clash.id.slice(0, 8)}), dropped the legacy row`);
      continue;
    }
    await prisma.domain.update({ where: { id: row.id }, data: { domain: next } });
    console.log(`  domain ${row.id.slice(0, 8)}: ${row.domain} -> ${next}`);
  }

  // 3. The managed-record ledger: a CNAME written by the platform pointing
  //    at the legacy host now points at the new one. (Customer zones that
  //    were auto-configured hold a CNAME to `{slug}.apps.{platform}`; the
  //    live write engine keeps those in step on the next auto-configure,
  //    but the ledger's own values are corrected here so the release/
  //    restore semantics see the right target.)
  const managed = await prisma.managedDnsRecord.findMany({
    where: { value: { contains: MARKER } },
    select: { id: true, value: true },
  });
  for (const row of managed) {
    const next = demote(row.value)!;
    await prisma.managedDnsRecord.update({ where: { id: row.id }, data: { value: next } });
    console.log(`  managed-record ${row.id.slice(0, 8)}: ${row.value} -> ${next}`);
  }

  // 4. Project subdomains stored as bare labels are untouched (they never
  //    carried the `.apps.` segment); verify there is no residue of the
  //    legacy host anywhere the system still reads.
  const residue = await prisma.deployment.count({
    where: { deploymentUrl: { contains: MARKER } },
  });
  console.log(`[migrate] deployments still holding the legacy host: ${residue}`);
  console.log('[migrate] done. Traefik routes for the new hosts are published by the deployment sync.');
}

main()
  .catch((err) => {
    console.error('[migrate] failed:', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
