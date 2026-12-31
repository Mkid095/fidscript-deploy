# Incident 2026-12-28 — Host & Container Forensics

Compromise: an RCE backdoor in the deployed `fidscript-console` image runs an
offensive exploit-scanner (`/tmp/.n/scan_node.js`) from the VPS, hitting 5,000
external domains per batch. Source tree is clean; the trojan is in the
deployed image. This doc records the host/container investigation.

## Access vector (how the control plane gets in)

- **No SSH logins** in the journal since the 17:06 reboot — but see the
  lingering `rakazo` key below; the vector may be a *host-resident agent*,
  a pre-reboot SSH session re-established via a saved key, or the provider
  console.
- **Docker socket is the control surface — but on the API, not the dashboard.**
  `fidscript_api` binds `/var/run/docker.sock` (its deploy engine needs it).
  `fidscript_dashboard` has **no mounts at all** (verified 19:40). So the
  dashboard backdoor alone cannot reach the API's env/secrets or host
  control; its re-push of `/tmp/.n` is the in-image backdoor's own startup
  behaviour, not necessarily a live host agent. A compromise of the *API*
  (or a host-level access vector) is what would reach every secret.
- `docker.sock` holders on the host: `systemd` + `dockerd` only (no rogue
  process holding it directly). `docker` group = `ken`, `whatsapp` (both
  expected).

## Findings

| Area | Finding | Risk |
|---|---|---|
| Privileged containers | **None** (all `Privileged=false`) | Low — limits blast radius |
| Docker socket | **`fidscript_api` only** (its deploy engine needs it); the dashboard has **no mounts at all** (correction, 19:40 — the earlier concatenated inspect mis-attributed the API's bind to the dashboard) | High (API) / Low (dashboard) |
| `daemon.json` | `insecure-registries` = 5 internal Docker /16s (172.19/20/21/23/24) | Med — internal registry is unauthenticated supply-chain surface |
| Registry auth | `/home/ken/.docker/config.json` holds `172.24.0.11:5000` admin basic-auth | Med — registry creds on host FS |
| SSH keys | `kennedy-vps-mount` (expected) + **stale `rakazo@0d53b1352a53`** (user was removed earlier) + `local-ubuntu-vps` | Med — lingering cred / IoC |
| Root SSH | No `/root/.ssh` key dir; but `PermitRootLogin yes` + `PasswordAuthentication no` | Low-Med |
| Host crons | Standard + `backup-instantdb`, `docker-space-maintenance`, `scanner-watch`, `host-monitor` (ours) | Low |
| systemd units | `fidscript-recovery` (legit, **stopped** — it was restart-storming the API), `fidscript-backup-daily`, `fidscript-restore-test`, `instant-mcp-monitor`, `fidscript-webmail` | Low |
| `ld.so.preload` / `rc.local` / profile hooks | All clean | Low |
| Outbound conns | Only internal proxy + agent; scanner egress **blocked** | Contained |
| Host mounts into app containers | `/opt/fidscript-deploy/{applications,installer,scripts}` + `secrets/` → `/run/secrets` + `traefik` | Med — secret dir mounted into API |

## Indicators of compromise to hunt (on this host + any peer)

- `/tmp/.n/` in `fidscript_dashboard` (re-created by the backdoor on every start)
- `RCE_RES` / `step1ok` / `step2ok` / `roll_2026*` / `scan_node` / `tpl_scan` markers
- `node scan_node.js --batch roll_*` processes
- Unexpected `docker exec`/`docker cp` against `fidscript_dashboard`/`fidscript_api`
- The `rakazo` SSH key

## Evidence preserved

- Poisoned image tagged `fidscript-console:POISONED-quarantine-20261228` (ID in `/tmp/poisoned-console-image-id.txt`)
- `/var/log/scanner-watch.log` + `/tmp/host-monitor.log` (re-push + host timeline)
- auditd enabled on `/var/run/docker.sock` (key `fidscript_docker_sock`)

## Open questions

1. How did the trojan get into the *image* (build env, poisoned cache, registry, or post-build tamper)?
2. Is there a host-resident agent re-pushing `/tmp/.n`, or is it purely the in-image backdoor?
3. Did anything escape the dashboard container to the host or other apps?
