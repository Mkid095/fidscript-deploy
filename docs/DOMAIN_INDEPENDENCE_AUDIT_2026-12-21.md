# Domain-Independence Audit — `fidscript.com` hardcode sweep (2026-12-21)

Goal: the platform's **name** is FIDScript (brand — keep it everywhere), but a
self-hosted install must not be *dependent on the domain* `fidscript.com`.
This audit classifies every `fidscript.com` occurrence in the source and
records its disposition. The bar: no **hardcoded, non-overridable runtime
domain value** remains. An env/config default that says `fidscript.com` (the
reference platform) and is overridable is **acceptable** — it matches how
every other knob works (`PLATFORM_DOMAIN`, `PROJECT_SUBDOMAIN_ZONE`, …).

## 1. Verdict

The codebase is **already domain-driven**: domains flow from `PLATFORM_DOMAIN`
/ `DOMAIN` / `PROJECT_SUBDOMAIN_ZONE` env vars, and the Traefik templates use a
`__DOMAIN__` placeholder the installer rewrites to the install domain. Of the
~120 files that mention `fidscript.com`, the large majority are acceptable
(env-defaults, brand text, docs, test fixtures, regenerated build output, or
the committed live-instance Traefik snapshot). **Exactly two were genuine
hardcoded runtime defects — both fixed this audit.**

## 2. FIXED (genuine defects)

| File | Was | Now |
|---|---|---|
| `apps/api/.../domains/services/platform-hostnames.service.ts` `legacyDeployHost` | `${slug}.deploy.fidscript.com` hardcoded | `${slug}.deploy.${LEGACY_DEPLOY_ZONE ?? platformDomain}` — the retired second-gen zone is configurable and defaults to the install's own domain |
| `apps/api/.../email/stalwart/stalwart-domain-tls.service.ts` ACME account contact | `admin@fidscript.com` hardcoded | `admin@${PLATFORM_DOMAIN}` (the platform's own domain, via an injected `ConfigService`) |

Both verified: `tsc --noEmit` clean; `ConfigService` is global
(`ConfigModule.forRoot({ isGlobal: true })`).

## 3. ACCEPTABLE — env/config-driven (fidscript.com only as the reference default)
These read a value from env/config and use `fidscript.com` merely when unset.
They are the correct open-source pattern (a reference default an operator
overrides), not a defect:
- **API** — `config.get('PLATFORM_DOMAIN', 'fidscript.com' | 'deploy.fidscript.com' | 'apps.local')`,
  `config.get('PROJECT_SUBDOMAIN_ZONE', 'fidscript.com')`, `SMTP_FROM`
  `${SMTP_FROM:-noreply@fidscript.com}`, etc. (dozens, all via `ConfigService`).
- **CLI** — `DEFAULT_API_URL` / `DEFAULT_REGISTRY_URL` (`fidscript.com`)
  overridable by `FIDScript_API_URL` / `FIDScript_REGISTRY_URL` env + the
  saved-credential registry the install was routed to (`url.ts`, `config`).
- **Installer** — `SMTP_FROM`, `REPO_URL` (`FIDSCRIPT_REPO` default) and other
  `${VAR:-…fidscript.com}` defaults.

## 4. ACCEPTABLE — domain-independent by design (`__DOMAIN__` templates)
- `installer/config/traefik/*.yml` carry a `__DOMAIN__` placeholder; the
  installer rewrites it to the install domain:
  `sed -i "s|__DOMAIN__|${DOMAIN}|g"` (`install.sh:499`, `setup-wizard.sh:719,727`).
  A foreign-domain install gets its own routers, not fidscript.com.

## 5. ACCEPTABLE — committed live-instance snapshot (regenerated on install)
- `installer/docker/traefik/dynamic/{platform,products,dynamic-deployments}.yml`
  hold the **live fidscript.com instance's** dynamic config. The installer
  **rewrites** these at install time from the `__DOMAIN__` templates (§4), so a
  fresh install never serves fidscript.com routes. The committed copy is a
  snapshot of the reference platform, not a defect. (If you want the repo to
  carry zero `fidscript.com` domain literals, the move is to not commit these
  dynamic files at all and generate them purely at install — a larger change.)

## 6. ACCEPTABLE — brand text, docs, comments, test fixtures
- The word **FIDScript / fidscript** (≈1,266 occurrences) is the product name —
  intentionally everywhere; that is not a domain dependency.
- `apps/console/src/content/docs/*` (the written guide) and doc comments
  reference fidscript.com as the reference deployment.
- `.spec.ts` test fixtures use `fidscript.com` as the reference domain
  (`platformDomain: 'fidscript.com'`, `admin@fidscript.com` in SMTP specs) —
  tests are expected to use a concrete reference domain.

## 7. REGENERABLE — build output (not source)
- `applications/whatsapp/frontend.dist/` (≈52 hits) is a **committed built
  bundle** with `fidscript.com` baked in. It is generated from source
  (`applications/whatsapp/frontend.conf` + the app); rebuild it after any
  domain change. Consider gitignoring committed `dist/` bundles so the source
  of truth (env-driven) stays clean.

## 8. What "no hardcoded fidscript.com" correctly means here
The brand stays. What must never be hardcoded is a **runtime domain value an
operator cannot override**. After this audit that holds: every runtime domain
is env/config/`__DOMAIN__`-driven, with `fidscript.com` only ever as a
reference *default* or a *brand*. The two exceptions found were fixed.
