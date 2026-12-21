# FIDScript

**A control plane for your own hardware.** FIDScript installs the best-in-class
applications *once* on your VPS — a deployment engine, mail, a realtime
backend, a private package registry, observability, and messaging — and lets
every project switch on only what it needs. Self-hosted, open source, and
built so the platform is not dependent on any one domain: the reference
deployment runs on `fidscript.com`, but you run it on yours.

---

## What you get

Install the platform and it stands up, keeps healthy, and gives every project
a consistent way to use:

| Component | What it is | Mode |
|---|---|---|
| **Deployment engine** | Git push → build → a running, routed application. BuildKit caching, health probes, blue-green promote with instant rollback, a container watchdog, and automatic custom-domain repair. | built-in |
| **Mail** | Stalwart on your own domain: verified DKIM/SPF/DMARC, per-project mailboxes & aliases, JMAP webmail, SMTP submission. | built-in |
| **Realtime backend** | InstantDB — tables, schemas, auth users, permissions, and object storage synced into your frontend SDK. | optional |
| **Private registry** | A scoped npm/Maven registry for your org, with per-scope token rules and reachability diagnostics. | optional |
| **Observability** | Prometheus, Loki, and Grafana pre-wired per container: CPU/RAM, structured logs, and alerts. | optional |
| **Messaging** | WhatsApp (Evolution API) alongside a local image registry that stores built app images. | optional |
| **Edge functions** | Deployed function handlers on a named volume, with per-route isolation and opt-in sandbox egress. | built-in |
| **Databases** | An isolated Postgres database per project, on-demand. | built-in |

The three are tied together: you install the platform layer once, and each
**project** then turns on the pieces it actually uses.

---

## Requirements

- A VPS with **Ubuntu 24.04 or Debian 12** (the bootstrap auto-detects; other
  OSes warn).
- **4–8 GB RAM**, ~2 GB disk headroom beyond the images, and a public IP.
- Your own **domain** pointed at the host (the installer boots to an IP-based
  URL first; you attach the domain in the in-browser setup wizard).

No Kubernetes. The target is one machine — the platform is Docker Compose
throughout.

---

## Install

**One line**, from a platform that is already serving the bootstrap:

```bash
curl -sSL https://<your-domain>/install.sh | bash
```

**Or straight from this repository** (the open-source path):

```bash
git clone https://github.com/Mkid095/fidscript-deploy /opt/fidscript-deploy
cd /opt/fidscript-deploy && bash installer/scripts/install.sh
```

The bootstrap is deliberately dumb: it installs Docker, writes secrets, and
brings the stack up on an IP-based URL. Every "smart" choice — your domain,
Cloudflare, your admin account — happens in the in-browser wizard at
`<ip-or-domain>/setup`.

Pin a **release** instead of moving `main`:

```bash
FIDSCRIPT_TAG=v1.0.0 bash installer/scripts/install.sh   # tested release
FIDSCRIPT_REPO=https://github.com/you/fidscript-deploy   # a fork
```

---

## After install

1. Open the access URL the bootstrap printed → `/setup`, and set your domain,
   DNS, and admin account.
2. Sign in at `/login`. The **overview** is your front door; the menu is
   derived from what your projects actually have.
3. Reach it from a terminal with the CLI, or from an agent with the MCP server:

   ```bash
   fidscript login          # email + password, or a device code
   fidscript projects       # fidscript deployments / email / databases / …
   ```

   The CLI (`@fidscript-deploy/cli`) wraps every platform surface:
   `projects`, `deployments`, `email`, `databases`, `functions`, `cron`,
   `storage`, `queues`, `env`, `members`, `github`, `monitoring`,
   `observability`, `registry`, `whatsapp`, `instant` — plus the operator
   commands `fidscript doctor` / `fidscript status` (is this install healthy,
   reproducible, migration-ready?) and `fidscript update`.

---

## The three levels

Everything in the product sits at exactly one of three levels — and the levels
are the route groups:

| Level | Where | The question it answers |
|---|---|---|
| **Platform** | `/overview`, `/projects`, `/settings`, `/system` | What is installed, and who am I? |
| **Project** | `/projects/[projectId]/…` | What does this project do, and what does it have? |
| **Application** | `/settings/applications` | Is the tooling this platform relies on healthy? |

Three rules hold it together: a screen belongs to exactly one level; a menu is
derived from what the thing really has (never a fixed list); and a one-time
thing never sits in a permanent menu.

---

## Security & your data

- **You own the data.** It lives on your machine (Postgres volumes, Stalwart,
  MinIO, the functions volume). The platform's automated backup is encrypted
  with AES-256-GCM and stored where you point it; a versioned, encrypted
  **migration package** (move the whole platform to a new VPS without data
  loss) is the next milestone.
- **Credentials stay with you.** Secrets are generated on install
  (chmod 600), encrypted at rest, and never shipped in the image. Rotate them
  from the operator surfaces — the rotation is a supported, reversible
  procedure, not a re-provision.
- **Self-check.** `fidscript doctor` reports install reproducibility, release
  pin, fleet coherence, image pinning, backup coverage, disk headroom, and
  secret presence — and ends with a single `Migration ready: yes/no`.

---

## It is not your domain's domain

The platform is **domain-independent**: hostnames, mail identity, CORS, and the
DNS it publishes all derive from `PLATFORM_DOMAIN` / `PROJECT_SUBDOMAIN_ZONE`
and the installer's `__DOMAIN__` templates. `fidscript.com` in the source is
always a *reference default* (the platform's own deployment) or the brand —
never a hardcoded runtime value a self-hosted install can't override. See
`docs/DOMAIN_INDEPENDENCE_AUDIT_2026-12-21.md`.

---

## Repository layout

```
apps/
  console/                 the one Next.js app that serves the platform
  api/                     the platform API — the console's other half
  cli/                     the command line (@fidscript-deploy/cli)
  mcp-server/              the MCP server an agent talks to
  webmail/                 the JMAP webmail app
packages/                 the SDK, the events, and the types the apps share
applications/             the hub: every application and its integration
installer/                the installation — one command, then a few steps
docs/                     the guide, the architecture, the audits, the plan
```

---

## Local development

The console needs the platform API; in development it points at
`NEXT_PUBLIC_API_URL`, and its proxy route (`/console/api/v1/*`) forwards to the
API carrying the session.

```bash
pnpm install
cp apps/console/.env.example apps/console/.env.local
pnpm --filter @fidscript/console dev
```

| | |
|---|---|
| `pnpm dev` | everything, through turbo |
| `pnpm build` | the production builds |
| `pnpm test` | the test suites |
| `pnpm typecheck` | the type checks |
| `pnpm db:migrate` | the API's migrations |

The console and API are built as images that carry only the standalone
output, so the machine that runs them needs neither the source nor the build
tools. The build context is the **monorepo root**:

```bash
docker build -f Dockerfile -t fidscript-console:latest \
  --build-arg NEXT_PUBLIC_API_URL=https://api.<your-domain> .
```

`NEXT_PUBLIC_API_URL` is baked in at build time; the browser's calls go through
the console's own proxy.

---

## Versioning & updates

The platform's own version is in `VERSION` and published as a git tag plus a
checksummed GitHub Release (`.github/workflows/release.yml`). Pin your install
to a release with `FIDSCRIPT_TAG`; `fidscript update` discovers newer platform
versions from that channel. The CLI and SDK have their own version lines on the
platform's package registry.

---

## License

MIT — see [LICENSE](LICENSE). The reference deployment and its documentation
are © FIDScript contributors.

---

## Status & docs

`docs/ARCHITECTURAL_GAPS.md` is the honest gap list; `docs/PROGRESS.md` says
where the work stands; `docs/IMPLEMENTATION_PLAN.md` is the plan. The
audits (`PLATFORM_INVENTORY`, `DOMAIN_INDEPENDENCE_AUDIT`, the packaging
audits) document what was checked, not what was assumed.

*Reference deployment: `fidscript.com`. You run it on yours.*
