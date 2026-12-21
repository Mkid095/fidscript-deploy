# Domain & DNS System Overhaul — Technical Report (2026-12-07)

First-level project hosts, trusted wildcard certificate, provider-agnostic DNS
management, consolidated domain screen, and the Stalwart firewall fix that
unblocked mailbox creation.

## 1. Findings — what was actually broken

1. **Nested subdomains.** Project hosts were generated as
   `{slug}.apps.{PLATFORM_DOMAIN}` (e.g. `cerenity-scents-9177e055.apps.fidscript.com`),
   a two-level nested namespace. The platform's own wildcard zone
   (`*.fidscript.com`) can never match two-level names, so every project host
   needed a per-host ACME issuance — and when that failed (CF token lacking
   zone access, or HTTP-01 on a host with no challenge DNS) Traefik fell back
   to its built-in self-signed cert, which is what the browser showed as
   `net::ERR_CERT_AUTHORITY_INVALID`.
2. **Scattered DNS setup.** Domain, DNS, and deployment configuration was
   spread across the domains page, the deployments page, and the email screen,
   so one domain's setup touched three screens.
3. **Cloudflare-only automation.** The write path assumed the project's zone
   lived in the connected Cloudflare account; there was no first-class manual
   mode and no detection when the platform's own records were orange-clouded
   (proxied), which silently breaks SNI for the platform's certs.
4. **Stalwart firewall source-IP bans.** The recurring `read ECONNRESET` on
   Stalwart JMAP calls was not a network fault: tcpdump showed
   SYN→SYN-ACK→ACK→RST-from-Stalwart with Stalwart's logs silent. Stalwart's
   built-in firewall bans source IPs that misbehave (the sync poller was
   401-storming because `STALWART_JMAP_USER`/`STALWART_JMAP_PASSWORD`
   expanded empty in compose), and the ban is sticky per IP — it rotated
   `.4 → .5 → .6` across restarts. Every mailbox-creation flow died on this.

## 2. First-level hostname architecture

- New single source of truth:
  `apps/api/src/modules/domains/services/platform-hostnames.service.ts`
  (`PlatformHostnamesService`): `defaultHost(slug)` = `{slug}.{PLATFORM_DOMAIN}`,
  `legacyHost(slug)` = `{slug}.apps.{PLATFORM_DOMAIN}`, `platformHost(projectId)`,
  `modernize(stored)`.
- All ~10 inline host builders now delegate to it: `docker-run.service.ts`
  (2×), `deployment-routes.service.ts`, `domain-dns.service.ts` (`targetHost`),
  `domain-add.service.ts`, `domain-wizard.service.ts`,
  `domain-repair-executor.service.ts`, `domain-health.service.ts`,
  `deployment-crud.service.ts`, `domain-cleanup.service.ts`,
  `foreign-detector.ts`, `create-deployment.dto.ts`, and
  `cloudflare-platform.service.ts` `createPlatformSubdomain`.
- New deployments get the first-level host end-to-end (run args, DNS records,
  URL stored on the deployment row).

## 3. Migration of existing deployments

- One-off `apps/api/scripts/migrate-first-level-hosts.ts` (idempotent):
  rewrites `Deployment.deploymentUrl`, `Domain.domain` (isCustom=false), and
  `ManagedDnsRecord.value` where `.apps.{PLATFORM_DOMAIN}` occurs. A
  legacy `.apps.` domain row whose first-level successor already exists is
  dropped (the `(project_id, domain)` unique constraint).
- Run live on 2026-12-07: 7 deployment URLs rewritten, the
  `demo.apps.fidscript.com` row deduped against `demo.fidscript.com`, 2
  managed records corrected.
- Re-running `prisma migrate deploy` in the api entrypoint keeps the schema
  current; no schema changes were pending for this migration.

## 4. Traefik: legacy redirects + first-level publication

- `DeploymentRoutesService` now, on every domain event **and on application
  bootstrap** (`onApplicationBootstrap` — a restart no longer leaves the file
  provider with a stale generation):
  - a file router for the first-level `{slug}.{platform}` host → the running
    container by name (works even for containers still carrying the legacy
    Docker label), with `tls.certResolver: letsencrypt-dns` — a bare
    `tls: true` would serve the self-signed default, which is the exact
    `ERR_CERT_AUTHORITY_INVALID` the migration removes;
  - a legacy `{slug}.apps.{platform}` router at `priority: 100` carrying a
    `redirectRegex` middleware (`$1://{newHost}$2`, permanent) that 308-rewrites
    old links. Traefik v3 details learned the hard way: a v3 file-provider
    service has no `redirection` field ("field not found, node: redirection"
    rejects the whole file provider), and a router with no `service` at all is
    rejected ("the service is missing on the router") — the legacy router
    reuses the default host's service, which the redirect middleware never
    reaches.
  - 41 first-level host routers + 58 legacy redirect routers live in
    `traefik/dynamic/dynamic-deployments.yml`, written atomically
    (tmp + rename — a half-written file makes Traefik reject the entire file
    provider: "routers cannot be a standalone element").
- Verified live: `https://soostori-e1f845c4.apps.fidscript.com/` → 301 →
  `https://soostori-e1f845c4.fidscript.com/` → 200 with `ssl_verify=0`;
  `fidscript-6d39d5fa.apps…` follows to its first-level host (that
  container's 502 is pre-existing, 7 days unhealthy, unrelated).
- `platform.yml` + `setup-wizard.sh` catch-all regex changed from the nested
  `^[^.]+\.[^.]+\.__DOMAIN__$` to first-level `^[^.]+\.__DOMAIN__$`.

## 5. Wildcard certificate (`*.fidscript.com`)

- New installer component `fidscript_acme_wildcard`
  (`installer/docker/acme-wildcard/`): a static lego binary (go-acme) on
  debian, 6-hour loop — `lego renew --days 60`, falling back to `run` on a
  fresh install — publishing the chain + key to
  `traefik/certs/wildcard/` (same dir Traefik mounts at `/certs`).
- Issuance: Let's Encrypt DNS-01 via the platform's Cloudflare token
  (`CLOUDFLARE_API_TOKEN` materialized from the same `cf_api_token` secret
  the edge resolver uses). Cert valid 2026-12-07 → 2027-03-07,
  SANs `*.fidscript.com` + `fidscript.com`.
- Traefik v3 subtlety, verified by isolated repro: `tls.stores` is a
  **dynamic** configuration element. A block in the static `traefik.yml` is
  silently ignored ("No default certificate, fallback to the internal
  generated certificate"), and `entryPoints.*.tls.defaultCertificate` is not
  a valid v3 field at all ("field not found, node: tls" — crashes the
  process). The store therefore lives in `traefik/dynamic/platform.yml`:
  `tls.stores.default.defaultCertificate` pointing at
  `/certs/wildcard/fullchain.pem` + `privkey.pem`.
- The published chain is lego's complete leaf+intermediate+root chain:
  with only leaf+intermediate, verification fails on trust stores that lack
  the newest E1 root ("unable to get local issuer certificate", code 20).
  Verified live: first-level project hosts now answer with
  `CN=*.fidscript.com / Let's Encrypt YE1`, `Verify return code: 0 (ok)`,
  strict TLS `curl` → 200 `ssl-verify=0`.
- Custom domains keep their per-domain resolvers; the store only covers the
  hosts the platform itself generates.

## 6. Provider-agnostic DNS (manual as first class)

- `DnsProvider` interface + Cloudflare implementation unchanged; the
  manual path is now a first-class mode: `domain-dns.service.ts`
  `writeRecord` reports `created | updated | unchanged`, captures the
  pre-takeover original on first write, and — new — unproxies a record
  whose value is right but is orange-clouded (an A/CNAME the platform owns
  can never be proxied: the proxy fronts the platform's IP with a
  Cloudflare IP and SNI never reaches Traefik).
- `cloudflare-platform.service.ts` `createRecord` always sends
  `proxied: false`; `domain-health.service.ts` reports a `proxied`
  record status with the switch-it-off instruction instead of pretending
  the record is fine.
- Detection: the health service's multi-resolver propagation check runs on
  demand ("Check now") in the UI, not only in the wizard.

## 7. Cloudflare proxy: always-off policy

- Every record the platform writes is DNS-only (`proxied: false`) —
  enforced in the write path, so auto-configure can never orange-cloud a
  record the platform answers on.
- The domain health screen surfaces "switch it off — DNS only — and the
  connection works" as a distinct record state, i.e. the system detects
  and informs *before* anything else: a proxied value matches the expected
  content but is reported as needing the proxy switch, not as verified.
- All 23 proxied records in the platform's own zone were flipped to
  DNS-only on 2026-12-07 (per the earlier operator instruction).

## 8. Stalwart reachability (the real ECONNRESET fix)

- Root cause: Stalwart's built-in firewall RSTs connections from source
  IPs it has banned; the ban is per-IP and in-memory (a
  `docker restart fidscript_stalwart` clears it). The 401-storming sync
  poller (empty `STALWART_JMAP_USER`/`PASSWORD` in compose) was what fed
  the bans.
- Fixes:
  - `STALWART_JMAP_USER`/`STALWART_JMAP_PASSWORD` added to
    `installer/docker/.env` (the recovery admin pair; compose already
    expands `${STALWART_JMAP_USER:-}` into the api service) — the poller
    now runs clean: 0× 401, 0× RST in the api log.
  - The api joins `fidscript-mail` pinned to **10.0.8.10** (a clean
    address; .4/.5/.6 got banned in sequence during diagnosis) with a
    comment explaining the firewall behaviour and that the pin moves to
    the next free address if Stalwart bans it too.
  - `STALWART_JMAP_URL=http://10.0.8.2:8080/` and
    `STALWART_SMTP_HOST=10.0.8.2` — the bare container name round-robines
    across Stalwart's two network addresses and lands on the RST one.
- Verified live: mailbox `POST` → **201** (`authVerified: true`,
  Stalwart account row created); `x:Domain/get` and `Email/queryChanges`
  from the api container succeed; test artifacts cleaned up.

## 9. Email transactional surface (deployed alongside)

- Resend-style send API: `POST /projects/:id/email/emails` with dedicated
  `ek_` keys (X-API-Key; `email.send` scope). Verified: send 200 (queued),
  wrong-project 403.
- Message export/import: `GET …/email/messages/export` → versioned
  transfer document; `POST …/email/messages/import` → record-only rows
  (RECEIVED/SENT; nothing re-sent over SMTP), template downloadable.
  A round-trip bug found live (export leaked a `status` field the import
  DTO rejects → 400) was fixed in `message.service.ts`
  (`exportMessages` now emits exactly the `ImportMessageDto` shape) and
  re-verified: export 200 → import 201 `{imported:1}`.
- The spam-folder delivery notice is present in the onboarding message
  and in every operator surface (API docs section, MCP tool
  description, CLI skill prompt).

## 10. Console — tabbed email screen + export/import

- The project email screen is four real tabs (`?tab=`): Mailboxes /
  API & Sending / Messages / Domains & DNS.
- Messages tab gains the export/import card
  (`email-messages-transfer-card.tsx`): download the JSON, download a
  template, import a file (record-only, with a count + errors
  readout).
- Built and deployed: dashboard container on the fresh console image.

## 11. Console — tabbed domains screen (Phase 2, first pass)

- `domains/page.tsx` is now three tabs (`?tab=`): **Status** (domain
  cards with DNS/SSL badges, add-domain form), **DNS Configuration**
  (`domain-dns-panel.tsx`: per-domain record table with live
  Type/Name/Value/TTL/Status + Copy, "Write the records" auto path when a
  DNS account is connected, "Check now" verify path, and the
  switch-it-to-DNS-only callout for proxied records), **Settings**
  (the Cloudflare connection card).
- Reuses the `deployments-tabs`/`email-tabs` `?tab=` pattern
  (`domain-tabs.tsx`).

## 12. Files changed (this session)

API (`apps/api/src`):
- `modules/domains/services/platform-hostnames.service.ts` (new)
- `modules/deployments/services/deployment-routes.service.ts`
  (bootstrap sync, first-level routers, `redirectRegex` legacy middlewares,
  `priority: 100`, `service` on the redirect router, renderer for the
  middleware section)
- `modules/deployments/runner/docker-run.service.ts`,
  `modules/deployments/runner/docker-build-args.service.ts`
  (`wildcardDomain` — no per-host resolver on first-level hosts)
- `modules/domains/services/domain-dns.service.ts`,
  `domain-health.service.ts`, `domain-add.service.ts`,
  `domain-wizard.service.ts`, `domain-repair-executor.service.ts`,
  `domain-cleanup.service.ts`, `providers/cloudflare-platform.service.ts`,
  `dns/foreign-detector.ts`, `domains.module.ts`
- `modules/email/services/message.service.ts` (export/import shape fix)
- `scripts/migrate-first-level-hosts.ts` (new, run live)

Installer:
- `installer/docker/docker-compose.yml` (api on fidscript-mail @10.0.8.10,
  `STALWART_JMAP_URL`/`SMTP_HOST` → 10.0.8.2, `acme-wildcard` service)
- `installer/docker/acme-wildcard/{Dockerfile,loop.sh}` (new)
- `installer/docker/traefik/traefik.yml` (static file no longer carries
  the ignored `tls.stores` block)
- `installer/docker/traefik/dynamic/platform.yml` (first-level catch-all
  regex, `tls.stores.default` default cert)
- `installer/scripts/setup-wizard.sh` (first-level regex, tls.stores
  comment)
- `installer/docker/.env` (`STALWART_JMAP_USER` / `STALWART_JMAP_PASSWORD`)

Console (`apps/console/src`):
- `components/project/{email-tabs.tsx, email-messages-transfer-card.tsx,
  domain-tabs.tsx, domain-dns-panel.tsx}` (new)
- `app/(project)/projects/[projectId]/email/page.tsx`,
  `…/domains/page.tsx` (tabbed)
- `…/deployments/…` attach link into the domains tab

## 13. Verification performed

- `tsc --noEmit` clean (API + console); API + console images rebuilt and
  containers healthy.
- Live, end-to-end over HTTPS on the real edge: mailbox create 201;
  `ek_` send 200; export 200; import 201; legacy `.apps.` host → 301 →
  first-level host → 200 with `ssl_verify_result=0`;
  `*.fidscript.com` trusted chain presented (4 certs incl. YE1 + Root YE).
- Stalwart log clean: no ECONNRESET / socket-hang-up / 401 in the api log
  since the `.env` credential fix.

## 14. Remaining / follow-ups

- **Phase 3 (not started):** `DomainChangeSetService` resolves the
  platform-injected `'DNS_PROVIDER'` singleton; it should resolve through
  the project's own connection (Secret → legacy `DomainConnection`), with
  the `DnsProvider` factory keyed by `DomainConnection.provider` so
  GoDaddy/Route53/Namecheap become first-class manual targets.
- **Running containers still carry legacy Docker labels**
  (`Host(\`{slug}.apps.\`)`): the file-provider router now covers them,
  but the labels are only refreshed on the next deploy of each project.
- The `fidscript-fidscript-6d39d5fa` deployment has been unhealthy for 7
  days (pre-existing, `procReady not received`) — its host 502s behind a
  valid redirect; needs a redeploy.
- `demo.fidscript.com` (a deployment whose app container is down) returns
  404 at the edge behind its correct cert — same root as above.

## 15. Operational notes

- **Unban**: `docker restart fidscript_stalwart` clears its in-memory
  firewall ban list; then, if Stalwart has banned the api's current
  mail-network IP, move the api's `ipv4_address` pin (compose) to the next
  free 10.0.8.x and `up -d api`.
- **Wildcard renewal**: automatic (6-hour lego loop, 60-day margin); the
  published files are written atomically and Traefik picks them up.
- **The 4-cert published chain is intentional** (includes the newest LE
  root for trust stores that lack it); do not "optimise" it to 2 certs.
- **Traefik v3**: `tls.stores` belongs in the dynamic config; a static
  copy is silently ignored and the built-in self-signed cert is served
  instead — if first-level hosts ever show `TRAEFIK DEFAULT CERT`, check
  `traefik/dynamic/platform.yml` first.
