#!/usr/bin/env python3
"""FIDScript platform watchdog.

Ships with FIDScript so a fresh VPS install gets the same monitoring +
auto-remediation the platform itself runs under. Targets:

  * the self-hosted Instant data plane (postgres + server) — when installed
  * the VIVENTURE WhatsApp platform (api + console) — when installed
  * host disk space — always

Targets are container-gated: on a host where a stack is not installed, its
containers don't exist and the target is simply skipped, so the same binary
runs on a bare fidscript install (space only) and on the full production
host (everything). Every name/path/threshold is env-overridable
(FIDSCRIPT_* / SPACE_*), defaulting to the production host's values.

State model (per target, persisted in <OPS_DIR>/.instant-watchdog-state.json):
  UP         probe passing
  DEGRADED   container running but probe failing (3+ consecutive failures)
  DOWN       container stopped/unreachable, or probe failing persistently
  RESTORED   transient: emitted when a failed target recovers, then UP

Remediation (3-minute per-target cooldown to avoid hammering):
  pg:            docker start, or when wedged: docker restart, and if that
                 fails: rm -f + compose recreate from the named volume
                 (data lives in the volume, so recreate is lossless;
                 WAL redo ~40s observed 2026-12-29)
  server:        compose up -d server; ~5 min degraded forces --force-recreate
  viv-api:       docker restart; ~5 min degraded adds a compose recreate from
                 the compose dir read off the container's own labels
                 (FIDSCRIPT_VIV_COMPOSE_DIR as fallback). A restart
                 unblocks a wedged Evolution API (the 2026-12-31 404-incident
                 playbook).
  viv-console:   docker restart (same compose fallback)
  space:         never auto-remediates (content deletion is never safe to
                 automate) — the alert text carries the safe prune commands

Probes:
  pg:        docker exec <pg container> pg_isready
  server:    http://127.0.0.1:8888/healthcheck (200)
  viv-api:   /api/v1/platform/status through the edge container, with a
             public-URL fallback (no public /api/v1/health route exists)
  viv-console: the console's in-network root (200)

Notifications (per the channel spec <OPS_DIR>/heads-up-recipients.json):
  email  : SMTP submission (STARTTLS), creds from the platform .env
           (FIDSCRIPT_SMTP_ENV; SMTP_SUBMISSION_USER/PASS, SMTP_FROM).
           Professional HTML with plain-language sections + a
           machine-readable line for tooling. Dedup: one email per
           (component-label, state, incident).
  webhook: POST when the spec's webhook.url is set; skipped silently while null
  whatsapp: third leg via the Evolution API when the spec's whatsapp block
           is enabled and <OPS_DIR>/viventure-ops.env (mode 600) holds the
           instance-scoped send key; log-only on failure (a WhatsApp outage
           must never block the email/webhook legs)

Runs as a long-lived loop under systemd (fidscript-instant-watchdog.service,
rendered by installer/ops/watchdog/install-watchdog.sh). Stdlib only.
"""

import json
import logging
import os
import re
import shutil
import smtplib
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path

OPS_DIR = Path(os.environ.get("FIDSCRIPT_OPS_DIR", "/home/ken/fidscript-ops"))
STATE_FILE = Path(os.environ.get("FIDSCRIPT_WATCHDOG_STATE",
                                str(OPS_DIR / ".instant-watchdog-state.json")))
RECIPIENTS_SPEC = Path(os.environ.get("FIDSCRIPT_HEADSUP_SPEC",
                                      str(OPS_DIR / "heads-up-recipients.json")))
# SMTP submission creds for the incident email leg (machine-local, 600):
PLATFORM_ENV = Path(os.environ.get("FIDSCRIPT_SMTP_ENV",
                                   "/opt/fidscript-deploy/installer/docker/.env"))
# VIVENTURE-platform send creds for the WhatsApp leg (machine-local, 600):
VIV_OPS_ENV = Path(os.environ.get("FIDSCRIPT_VIV_OPS_ENV",
                                  str(OPS_DIR / "viventure-ops.env")))

LOOP_INTERVAL = 30          # seconds between probe cycles
PROBE_TIMEOUT = 15          # per-probe timeout (s)
DEGRADED_AFTER = 3          # consecutive probe failures before DEGRADED (~90s)
HARD_AFTER = 10             # consecutive failures before forced remediation (~5 min)
RECOVER_WAIT = 180         # max seconds to wait for a recreated pg to come up
SERVER_RECREATE_WAIT = 120  # max seconds to wait for a recreated server
REMEDIATION_COOLDOWN = 180  # min seconds between remediation actions per target

# --- Instant plane ----------------------------------------------------------
PG_CONTAINER = os.environ.get("FIDSCRIPT_PG_CONTAINER", "self-hosting-postgres-1")
SERVER_CONTAINER = os.environ.get("FIDSCRIPT_SERVER_CONTAINER", "self-hosting-server-1")
HEALTHCHECK_URL = "http://127.0.0.1:8888/healthcheck"
INSTANT_COMPOSE_DIR = Path(os.environ.get("FIDSCRIPT_INSTANT_COMPOSE_DIR",
                                         "/home/ken/projects/core/instant/self-hosting"))
INSTANT_COMPOSE_FILE = "docker-compose.with-caddy.yml"
INSTANT_LABEL = "data-plane"

# --- VIVENTURE WhatsApp platform -------------------------------------------
VIV_API_CONTAINER = os.environ.get("FIDSCRIPT_VIV_API_CONTAINER", "platform-api")
VIV_CONSOLE_CONTAINER = os.environ.get("FIDSCRIPT_VIV_CONSOLE_CONTAINER", "whatsapp-nextmavens")
EDGE_CONTAINER = os.environ.get("FIDSCRIPT_EDGE_CONTAINER", "whatsapp-edge")  # probe vehicle (shares the app network)
# Probe URLs: the in-network ones use the app-network hostnames of the
# VIVENTURE containers (reached through EDGE_CONTAINER); the public ones are
# the fallback if the edge vehicle is gone. All env-overridable so a host
# that renamed/repurposed the containers keeps working.
VIV_API_PROBE_URL = os.environ.get("FIDSCRIPT_VIV_API_PROBE_URL", "http://platform-api:8080/api/v1/platform/status")
VIV_API_PUBLIC_URL = os.environ.get("FIDSCRIPT_VIV_API_PUBLIC_URL", "https://whatsappapi.fidscript.com/api/v1/platform/status")
VIV_CONSOLE_PROBE_URL = os.environ.get("FIDSCRIPT_VIV_CONSOLE_PROBE_URL", "http://whatsapp-nextmavens:3000/")
VIV_CONSOLE_PUBLIC_URL = os.environ.get("FIDSCRIPT_VIV_CONSOLE_PUBLIC_URL", "https://whatsapp.fidscript.com/")
VIV_COMPOSE_DIR = Path(os.environ.get("FIDSCRIPT_VIV_COMPOSE_DIR",
                                     "/home/ken/projects/viventure/next-mavens-evolution-api"))
VIV_COMPOSE_FILE = "docker-compose.phase1.yaml"
VIV_LABEL = "whatsapp-platform (VIVENTURE)"

# --- host disk space --------------------------------------------------------
# The 12-28/12-30 GC-era incidents all started with a full root fs. Watch it:
# DEGRADED at 85% (early warning, prune candidates available), DOWN at 90%
# (the zone where docker GC + build OOMs start eating containers). Thresholds
# are env-overridable so a fresh install can tune to its own disk.
SPACE_LABEL = "host-space"
SPACE_DEGRADED_PCT = int(os.environ.get("SPACE_DEGRADED_PCT", "85"))
SPACE_DOWN_PCT = int(os.environ.get("SPACE_DOWN_PCT", "90"))

# --- offsite backup stream ---------------------------------------------------
# The hourly Telegram-offsite job (installer/ops/backup/telegram-offsite.py)
# drops a last-success marker after every verified upload. A marker that goes
# stale means the whole offsite stream (timer, channel, or key) has stopped —
# the one thing a backup system must never do. File-gated: a host without the
# marker simply doesn't run this target, so a bare install stays clean.
# No auto-remediation: a failed backup already fires its own incident alert,
# so the watchdog only reports the gap, it never re-triggers the job.
BACKUP_MARKER = Path(os.environ.get(
    "FIDSCRIPT_BACKUP_MARKER", "/opt/fidscript-deploy/ops/telegram-backups/last-success.json"))
BACKUP_LABEL = "offsite-backup"
# The hourly cadence means a couple of hours stale is a blip (API hiccup);
# a full day stale is a genuine outage of the offsite stream.
BACKUP_DEGRADED_H = int(os.environ.get("BACKUP_DEGRADED_H", "4"))
BACKUP_DOWN_H = int(os.environ.get("BACKUP_DOWN_H", "24"))

# --- email design -----------------------------------------------------------
# Logo: hotlink the platform-served address (standing rule — never an
# embedded blob). fidscript.com serves it directly; most stable source.
# Override with FIDSCRIPT_LOGO_URL on a self-hosted install that serves its
# own logo; set FIDSCRIPT_LOGO_URL="" to drop the logo from the email.
LOGO_URL = os.environ.get("FIDSCRIPT_LOGO_URL", "https://fidscript.com/logo.png")

# Plain-language display names (the recipient is the owner, not an engineer).
DISPLAY_NAMES = {
    "pg": "the Instant database",
    "server": "the Instant data service",
    "viv-api": "the VIVENTURE WhatsApp API",
    "viv-console": "the VIVENTURE console website",
    "space": "the host's disk space",
    "backup": "the offsite backup stream",
}
SHORT_NAMES = {
    "pg": "Instant database",
    "server": "Instant data service",
    "viv-api": "VIVENTURE WhatsApp API",
    "viv-console": "VIVENTURE console",
    "space": "Host disk space",
    "backup": "Offsite backup stream",
}
WHAT_THEY_DO = {
    "pg": "stores all of your apps' data (messages, contacts, events)",
    "server": "serves and syncs your apps' data to their devices",
    "viv-api": "handles WhatsApp messaging behind the VIVENTURE console (reading provider message states, sending messages)",
    "viv-console": "the website you use to manage VIVENTURE",
    "space": "is the room everything above runs in — a full disk stops builds and can kill containers",
    "backup": "keeps an encrypted, off-server copy of the whole platform so it can be rebuilt even if this VPS is lost",
}
STATE_COLORS = {"DOWN": "#D93025", "DEGRADED": "#B26B00", "RESTORED": "#188038", "TEST": "#5F6368"}

# Per-target overrides for the plain-language copy. Used only where the global
# "we are restarting it automatically" wording would be a lie (targets that
# have no auto-remediation by design).
COMP_COPY = {
    "backup": {
        "DEGRADED": {
            "what": ("{comp} is running behind — the hourly encrypted offsite backup has not "
                     "been verified as uploaded for a while."),
            "action": ("The backup job already alerts on its own failures, so we are not "
                       "restarting it from the watchdog (that would race the backup timer's lock). "
                       "A human should check the timer, the channel, and the backup key, then "
                       "trigger one backup to confirm the stream is healthy again."),
            "means": ("Your most recent offsite copy is not fresh. The daily on-server backup "
                      "still runs, but the independent off-server copy is the one you rely on if "
                      "the whole VPS is lost, so this needs a look soon."),
        },
        "DOWN": {
            "what": ("{comp} is DOWN — no verified offsite backup has been produced or uploaded "
                     "for a full day or more."),
            "action": ("The backup job's own alerts are the source of truth for why it stopped "
                       "(Telegram API, timer, or the age key). The watchdog does not re-run the "
                       "dump itself, because that would race the backup timer's lock and could "
                       "stop Stalwart mid-snapshot."),
            "means": ("You still have the daily on-server backup, but your independent off-server "
                      "copy is a day or more stale. Until the timer is back, treat the off-server "
                      "recovery path as not current."),
        },
    },
}

# Plain-language copy per state. {what} = "the service does X" filler.
STATE_COPY = {
    "DOWN": {
        "what": ("{comp} is currently DOWN. It stopped responding, so anything that "
                  "depends on it is not working right now."),
        "action": ("Our watchdog is recovering it automatically — first a restart, and if "
                    "that does not work, a clean rebuild from the saved data. No one has to "
                    "do anything by hand."),
        "means": ("You may see errors or a blank page on the affected service until this is "
                   "restored. When it comes back we will send a RESTORED note, so you know "
                   "exactly when it is safe to rely on it again."),
    },
    "DEGRADED": {
        "what": ("{comp} is still running, but it is misbehaving — responding slowly or "
                  "returning errors on real requests."),
        "action": ("We are watching it closely. If it has not improved within a few minutes, "
                    "the watchdog forces a restart (or rebuild) on its own."),
        "means": ("Expect slower responses or the occasional error on the affected service. "
                   "Nothing you need to do — we will tell you the moment it is back to normal."),
    },
    "RESTORED": {
        "what": ("{comp} is back UP and answering normally. The problem that triggered the "
                  "earlier alert has cleared."),
        "action": ("Recovery finished automatically — no manual fix was needed, and no data "
                   "was lost."),
        "means": ("The service is normal again. You can rely on it as usual. No action is "
                   "needed on your side."),
    },
    "TEST": {
        "what": ("This is a TEST message — not an incident. We are checking that this "
                  "alert channel reaches you and reads clearly."),
        "action": ("Nothing went wrong. The watchdog that sends these alerts was just "
                    "verified end to end."),
        "means": ("If you received this, the channel works. From now on you will only see "
                   "these messages when a service is down, degraded, or recovered."),
    },
}

log = logging.getLogger("watchdog")


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def today_key() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m%d")


# ---------------------------------------------------------------------------
# state
# ---------------------------------------------------------------------------

def load_state() -> dict:
    if STATE_FILE.exists():
        try:
            return json.loads(STATE_FILE.read_text())
        except Exception as e:  # corrupt state must never kill the watchdog
            log.warning("state file unreadable (%s); starting fresh", e)
    return {"components": {}, "incident_seq": {}}


def save_state(state: dict) -> None:
    tmp = STATE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, indent=2))
    tmp.replace(STATE_FILE)


def comp_state(state: dict, name: str) -> dict:
    return state["components"].setdefault(name, {
        "state": "UP",
        "since": now_iso(),
        "consec_fail": 0,
        "incident_ref": None,
        "last_remediation_ts": 0.0,
        "last_down_detail": None,
    })


def next_incident_ref(state: dict, component: str) -> str:
    """Incident refs follow the agreed format INC-YYYY-MMDD-NN (NN per day).

    A target keeps its ref from first failure until RESTORED, so all
    heads-ups of one incident (DEGRADED/DOWN/RESTORED) share the ref.
    """
    c = comp_state(state, component)
    if c["incident_ref"]:
        return c["incident_ref"]
    day = today_key()
    seq = int(state["incident_seq"].get(day, 0)) + 1
    state["incident_seq"][day] = seq
    c["incident_ref"] = f"INC-{day}-{seq:02d}"
    return c["incident_ref"]


# ---------------------------------------------------------------------------
# probes
# ---------------------------------------------------------------------------

def probe_pg() -> tuple[bool, str]:
    """True when postgres is accepting connections."""
    try:
        r = subprocess.run(
            ["docker", "exec", PG_CONTAINER, "pg_isready", "-U", "instant", "-d", "instant"],
            capture_output=True, timeout=PROBE_TIMEOUT,
        )
        if r.returncode == 0:
            return True, "pg_isready ok"
        return False, f"pg_isready rc={r.returncode}: {r.stderr.decode(errors='replace').strip()[:200]}"
    except subprocess.TimeoutExpired:
        return False, "pg_isready timed out (postmaster wedged?)"
    except Exception as e:
        # docker exec fails when the container is stopped/exited
        return False, f"pg container unreachable: {type(e).__name__}: {str(e)[:120]}"


def container_exists(name: str) -> bool:
    """True if the container exists AT ALL (running, stopped, anything).
    Fresh installs without the instant plane / VIVENTURE platform must skip
    those targets instead of alerting DOWN + hammering a missing compose."""
    try:
        r = subprocess.run(["docker", "inspect", name], capture_output=True, timeout=10)
        return r.returncode == 0
    except Exception:
        return False


def container_running(name: str) -> bool:
    try:
        out = subprocess.run(
            ["docker", "inspect", "-f", "{{.State.Running}}", name],
            capture_output=True, timeout=10, text=True,
        ).stdout.strip()
        return out == "true"
    except Exception:
        return False


def probe_server() -> tuple[bool, str]:
    """True when the JVM server answers /healthcheck with 200."""
    if not container_running(SERVER_CONTAINER):
        return False, "server container not running"
    try:
        req = urllib.request.Request(HEALTHCHECK_URL, method="GET")
        with urllib.request.urlopen(req, timeout=PROBE_TIMEOUT) as resp:
            if resp.status == 200:
                return True, "healthcheck 200"
            return False, f"healthcheck HTTP {resp.status}"
    except Exception as e:
        return False, f"healthcheck failed: {type(e).__name__}: {str(e)[:120]}"


def probe_url(probe_url_: str, public_fallback: str | None) -> tuple[bool, str]:
    """Probe an in-network URL via the whatsapp-edge caddy container (busybox
    wget on the shared docker network). When the probe vehicle itself is
    unreachable, fall back to the public HTTPS URL so the watchdog still has
    signal. 200 = UP; anything else (404 = wrong build, 502 = wedged backend)
    = DEGRADED/DOWN.
    """
    cmd = ["docker", "exec", EDGE_CONTAINER, "sh", "-c",
           f'wget -q -O /dev/null -S --server-response "{probe_url_}" 2>&1 | grep -m1 "HTTP/"']
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=PROBE_TIMEOUT).stdout.strip()
    except Exception:
        out = ""
    m = re.search(r"HTTP/\S+\s+(\d{3})", out)
    if m:
        code = m.group(1)
        return (code == "200"), f"{probe_url_} -> HTTP {code}"
    if public_fallback:
        try:
            req = urllib.request.Request(public_fallback, method="GET")
            with urllib.request.urlopen(req, timeout=PROBE_TIMEOUT) as r:
                return (r.status == 200), f"{public_fallback} -> HTTP {r.status} (public fallback)"
        except Exception as e:
            return False, f"probe vehicle and public fallback both unreachable ({type(e).__name__})"
    return False, f"probe vehicle ({EDGE_CONTAINER}) unreachable"


def probe_viv_api() -> tuple[bool, str]:
    return probe_url(VIV_API_PROBE_URL, VIV_API_PUBLIC_URL)


def probe_viv_console() -> tuple[bool, str]:
    return probe_url(VIV_CONSOLE_PROBE_URL, VIV_CONSOLE_PUBLIC_URL)


def probe_space() -> tuple[bool, str]:
    """Host disk-space probe. The GC-era incidents of 12-28/12-30 all began
    with a full root fs, so the watchdog watches it too: DEGRADED at
    SPACE_DEGRADED_PCT, DOWN at SPACE_DOWN_PCT. No auto-remediation (deleting
    disk content is never safe to automate) — the alert carries the safe
    prune commands instead."""
    try:
        usage = shutil.disk_usage("/")
        pct = round(100 * usage.used / usage.total, 1)
        free_gb = round(usage.free / 1e9, 1)
        if pct >= SPACE_DOWN_PCT:
            return False, (f"root fs {pct}% full ({free_gb}G free) — DANGER zone: builds will "
                           f"OOM and container GC will start pruning live state. Reclaim NOW: "
                           f"`sudo systemctl restart docker.service && docker builder prune -a -f` "
                           f"(reclaims the pinned BuildKit cache; restart:always containers survive), "
                           f"then `docker image prune -a` + clear /tmp litter. Durable floor ~55-60G + 8G swap.")
        if pct >= SPACE_DEGRADED_PCT:
            return False, (f"root fs {pct}% full ({free_gb}G free) — early warning: plan a prune window "
                           f"(`docker builder prune -a -f` + `docker image prune -a`); at "
                           f"{SPACE_DOWN_PCT}% this escalates to DOWN and container GC becomes a risk.")
        return True, f"root fs {pct}% used, {free_gb}G free"
    except Exception as e:
        return False, f"disk_usage probe failed: {type(e).__name__}: {str(e)[:120]}"


def space_noop() -> str:
    """Space has no automated remediation — deleting disk content is never
    safe to automate; the alert text carries the safe commands for a human."""
    return "no auto-action for host-space (prune commands are in the alert detail)"


def probe_backup() -> tuple[bool, str]:
    """Freshness of the offsite backup stream, from the uploader's marker.
    DEGRADED at BACKUP_DEGRADED_H, DOWN at BACKUP_DOWN_H since the last
    verified upload. A missing marker is not a failure — the target is
    file-gated in main() and simply doesn't run."""
    try:
        marker = json.loads(BACKUP_MARKER.read_text())
        ts = marker.get("ts") or marker.get("created_utc")
        if not ts:
            return False, "backup marker present but unreadable (no timestamp)"
        last = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        age_h = (datetime.now(timezone.utc) - last).total_seconds() / 3600.0
        bid = marker.get("backup_id", "?")
        if age_h >= BACKUP_DOWN_H:
            return False, (f"offsite backup stream DOWN: last verified upload {bid} was "
                           f"{age_h:.1f}h ago (threshold {BACKUP_DOWN_H}h). The Telegram offsite "
                           f"is the independent recovery copy — B2 alone is not enough. Check: "
                           f"`systemctl list-timers | grep fidscript-backup-telegram`, "
                           f"`journalctl -u fidscript-backup-telegram -n 50`, then "
                           f"`python3 telegram-offsite.py list`.")
        if age_h >= BACKUP_DEGRADED_H:
            return False, (f"offsite backup stream degraded: last verified upload {bid} was "
                           f"{age_h:.1f}h ago (hourly cadence, threshold {BACKUP_DEGRADED_H}h) — "
                           f"likely a Telegram API or timer hiccup; confirm the timer is alive.")
        return True, f"last offsite backup {bid} {age_h:.1f}h ago (hourly cadence)"
    except FileNotFoundError:
        return False, "backup marker missing — is the Telegram offsite timer armed?"
    except Exception as e:
        return False, f"backup marker probe failed: {type(e).__name__}: {str(e)[:120]}"


def backup_noop() -> str:
    """No auto-action: a failed upload already fired its own incident alert
    (the uploader posts to the incident receiver); re-running a dump cycle
    from the watchdog would race the timer's flock and the recovery controller."""
    return "no auto-action for the backup stream (the uploader's own failure alert is authoritative)"


# ---------------------------------------------------------------------------
# remediation
# ---------------------------------------------------------------------------

def sh(cmd: list, timeout: int = 120, cwd=None) -> tuple[int, str]:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, cwd=cwd)
        return r.returncode, (r.stdout + r.stderr).strip()[:400]
    except subprocess.TimeoutExpired:
        return -1, f"timeout after {timeout}s"
    except Exception as e:
        return -2, f"{type(e).__name__}: {e}"


def restart_container(name: str) -> str:
    if container_running(name):
        rc, out = sh(["docker", "restart", name], timeout=90)
        return f"docker restart {name} rc={rc} {out[:150]}"
    rc, out = sh(["docker", "start", name], timeout=60)
    return f"docker start {name} rc={rc} {out[:150]}"


def remediate_pg() -> str:
    """The 2026-12-29 playbook: start first; recreate from the named volume
    only when the container cannot start (broken rootfs / crash loop)."""
    if container_running(PG_CONTAINER):
        # postmaster wedged but container alive: in-place restart
        rc, out = sh(["docker", "restart", PG_CONTAINER], timeout=90)
        return f"docker restart {PG_CONTAINER} rc={rc} {out[:150]}"
    rc, out = sh(["docker", "start", PG_CONTAINER], timeout=60)
    if rc == 0:
        return f"docker start {PG_CONTAINER} ok"
    # container will not start: remove and recreate from its named volume
    sh(["docker", "rm", "-f", PG_CONTAINER], timeout=60)
    rc2, out2 = sh(
        ["docker", "compose", "-f", INSTANT_COMPOSE_FILE, "up", "-d", "postgres"],
        timeout=120, cwd=INSTANT_COMPOSE_DIR,
    )
    return f"start failed ({out[:150]}); recreated via compose rc={rc2} {out2[:150]}"


def remediate_server(force_recreate: bool = False) -> str:
    cmd = ["docker", "compose", "-f", INSTANT_COMPOSE_FILE, "up", "-d"]
    if force_recreate:
        cmd.append("--force-recreate")
    cmd.append("server")
    rc, out = sh(cmd, timeout=120, cwd=INSTANT_COMPOSE_DIR)
    return f"compose up -d {'--force-recreate ' if force_recreate else ''}server rc={rc} {out[:150]}"


def recreate_viv_service(service: str) -> str:
    """Compose-recreate a VIVENTURE platform service (owner's project; needs
    sudo because the compose dir is under a locked-down user home). The
    working dir is read live from the container's compose labels, so a
    future migration (e.g. moving the project to a new user's home) works
    with no change here — the label follows the container."""
    compose_dir = VIV_COMPOSE_DIR
    try:
        out = subprocess.run(
            ["docker", "inspect", "-f",
             "{{index .Config.Labels \"com.docker.compose.project.working_dir\"}}",
             VIV_API_CONTAINER],
            capture_output=True, text=True, timeout=10,
        ).stdout.strip()
        if out:
            compose_dir = Path(out)
    except Exception:
        pass
    cmd = ["sudo", "sh", "-c",
           f"cd {compose_dir} && docker compose -f {VIV_COMPOSE_FILE} up -d {service}"]
    rc, out = sh(cmd, timeout=180)
    return f"compose recreate {service} ({compose_dir}) rc={rc} {out[:150]}"


def wait_until(probe, deadline: int) -> tuple[bool, str]:
    end = time.monotonic() + deadline
    last = ""
    while time.monotonic() < end:
        ok, detail = probe()
        if ok:
            return True, detail
        last = detail
        time.sleep(5)
    return False, last


def can_remediate(c: dict) -> bool:
    return (time.time() - c["last_remediation_ts"]) >= REMEDIATION_COOLDOWN


# ---------------------------------------------------------------------------
# notifications
# ---------------------------------------------------------------------------

def load_spec() -> dict:
    try:
        return json.loads(RECIPIENTS_SPEC.read_text())
    except Exception as e:
        log.warning("heads-up spec unreadable (%s); notifications disabled this cycle", e)
        return {}


def load_smtp_credentials() -> dict:
    creds = {}
    if PLATFORM_ENV.exists():
        for line in PLATFORM_ENV.read_text().splitlines():
            m = re.match(r"^(SMTP_SUBMISSION_USER|SMTP_SUBMISSION_PASS|SMTP_FROM)=(.*)$", line.strip())
            if m:
                creds[m.group(1)] = m.group(2)
    return creds


def load_viv_ops_env() -> dict:
    """VIVENTURE-platform send credentials (mode-600, kept out of the shared
    spec). The watchdog sends with the instance-scoped key (least privilege)."""
    out = {}
    if VIV_OPS_ENV.exists():
        for line in VIV_OPS_ENV.read_text().splitlines():
            m = re.match(r"^(VIVENTURE_[A-Z_0-9]+)=(.*)$", line.strip())
            if m:
                out[m.group(1)] = m.group(2)
    return out


WA_PLAIN_LINES = {
    "DOWN": "Auto-recovery is in progress — no action needed; you'll get a RESTORED text when it's back.",
    "DEGRADED": "We're watching it closely; expect slowness until it clears.",
    "RESTORED": "The service is back to normal. No action needed.",
    "TEST": "One-time channel test — not a real incident.",
}


def send_whatsapp_headsups(spec: dict, state_name: str, ts: str, component_key: str,
                           detail: str, ref: str) -> None:
    """The third alert leg: WhatsApp texts via the VIVENTURE Evolution
    platform's fidscript-watcher instance. Log-only failure — a WhatsApp
    outage must never block the email/webhook legs. One text per number
    per incident-state transition (same cadence as the other legs)."""
    wa = spec.get("whatsapp") or {}
    if not wa.get("enabled"):
        return
    cfg = load_viv_ops_env()
    key = cfg.get("VIVENTURE_INSTANCE_API_KEY") or cfg.get("VIVENTURE_API_KEY")
    base = (cfg.get("VIVENTURE_API_BASE") or "https://whatsappapi.fidscript.com/api/v1").rstrip("/")
    instance = wa.get("instance_public_id") or cfg.get("VIVENTURE_INSTANCE_PUBLIC_ID", "")
    raw_numbers = wa.get("numbers") or cfg.get("VIVENTURE_NOTIFY_NUMBERS", "")
    numbers = raw_numbers if isinstance(raw_numbers, list) else raw_numbers.split(",")
    numbers = [str(n).strip() for n in numbers if str(n).strip()]
    if not key or not instance or not numbers:
        log.warning("whatsapp leg enabled but config incomplete (key=%s instance=%s numbers=%d); skipping",
                    bool(key), bool(instance), len(numbers))
        return
    text = (f"[{state_name}] {component_key} {ts} {ref}\n"
            f"Detail: {detail[:200]}\n"
            f"{WA_PLAIN_LINES.get(state_name, 'No action needed.')}")
    for n in numbers:
        req = urllib.request.Request(
            f"{base}/messages/send",
            data=json.dumps({"instancePublicId": instance, "number": n, "text": text}).encode(),
            headers={"Content-Type": "application/json", "X-API-Key": key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                log.info("whatsapp heads-up -> %s: HTTP %s %s", n, r.status, r.read()[:100])
        except Exception as e:
            log.warning("whatsapp heads-up to %s FAILED (%s); other legs unaffected", n, e)


def build_headsup_mail(state_name: str, label: str, ref: str, ts: str,
                       component_key: str, detail: str) -> tuple[str, str, str]:
    """Build (subject, plain-text body, HTML body) for one heads-up.

    Design: professional email-grade HTML (Fidscript logo hotlinked from the
    platform, color-coded status band, plain-language sections) with a
    plain-text alternative carrying the same content. The spec's
    machine-readable line ([STATE] {component} {ts} {ref} {detail}) is
    preserved verbatim at the bottom of both parts — the 3-state channel
    contract is unchanged.
    """
    copy = STATE_COPY.get(state_name, STATE_COPY["TEST"])
    comp = DISPLAY_NAMES.get(component_key, component_key)      # prose name
    short = SHORT_NAMES.get(component_key, component_key)        # band/subject name
    platform = ("the VIVENTURE WhatsApp platform"
                if component_key in ("viv-api", "viv-console")
                else "the FIDScript data platform")
    # Targets without auto-remediation override the generic "we are restarting
    # it" copy, so the email never claims an action that will not happen.
    comp_copy = COMP_COPY.get(component_key, {}).get(state_name)
    what = (comp_copy or copy)["what"].format(comp=comp)
    action = comp_copy["action"] if comp_copy else copy["action"]
    means = comp_copy["means"] if comp_copy else copy["means"]
    purpose = WHAT_THEY_DO.get(component_key, "")
    intro = f"{comp} is part of {platform}. It {purpose}." if purpose \
            else f"{comp} is part of {platform}."
    machine_line = f"[{state_name}] {label} {ts} {ref} {component_key}: {detail}"
    subject = f"[{state_name}] {short} ({ref})"

    # ---------------- plain-text ----------------
    lines = [
        "Fidscript Platform — Incident Heads-Up",
        "",
        f"[{state_name}] {short}   ·   Incident {ref}   ·   {ts}",
        "",
        intro,
        "",
        "What happened",
        what,
        "",
        "What we are doing about it",
        action,
        "",
        "What this means for you",
        means,
        "",
        "Incident details",
        f"  State:       {state_name}",
        f"  Component:   {label}",
        f"  Incident:    {ref}",
        f"  Time (UTC):  {ts}",
        f"  Technical:   {component_key} — {detail[:300]}",
        "",
        "Machine-readable (for tooling):",
        machine_line,
        "",
        "— This is an automated message from the Fidscript platform watchdog.",
        "  A matching webhook payload will be delivered automatically once a",
        "  receiving URL is configured. Replies to this address reach the Fidscript team.",
    ]
    text = "\n".join(line for line in lines if line is not None)

    # ---------------- HTML ----------------
    color = STATE_COLORS.get(state_name, STATE_COLORS["TEST"])
    esc = lambda s: (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))
    # Logo cell is conditional: FIDSCRIPT_LOGO_URL="" drops the brand row
    # entirely on self-hosted installs that don't serve a logo.
    logo_cell = (
        f'<td style="width:132px;"><img src="{LOGO_URL}" width="120" alt="Fidscript" style="display:block;"/></td>'
        if LOGO_URL else '<td style="width:132px;"></td>'
    )
    html = f"""
<div style="max-width:580px;margin:0 auto;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#171419;line-height:1.55;">
  <table role="presentation" width="100%" style="margin-bottom:20px;"><tr>
    {logo_cell}
    <td align="right" style="color:#6B6B70;font-size:12px;padding-top:6px;">Fidscript Platform<br/>Incident Heads-Up</td>
  </tr></table>

  <div style="background:{color};color:#ffffff;border-radius:10px;padding:14px 18px;">
    <div style="font-size:13px;letter-spacing:.08em;font-weight:600;opacity:.9;">{state_name}</div>
    <div style="font-size:20px;font-weight:700;margin-top:2px;">{esc(short)}</div>
    <div style="font-size:12px;opacity:.9;margin-top:4px;">Incident {esc(ref)} &nbsp;·&nbsp; {esc(ts)}</div>
  </div>

  <div style="padding:18px 4px 4px;">
    <div style="font-size:15px;font-weight:600;margin-bottom:4px;">What happened</div>
    <div style="font-size:14px;color:#3B3B40;">{esc(what)}</div>
  </div>

  <div style="padding:14px 4px 4px;">
    <div style="font-size:15px;font-weight:600;margin-bottom:4px;">What we are doing about it</div>
    <div style="font-size:14px;color:#3B3B40;">{esc(action)}</div>
  </div>

  <div style="padding:14px 4px 4px;">
    <div style="font-size:15px;font-weight:600;margin-bottom:4px;">What this means for you</div>
    <div style="font-size:14px;color:#3B3B40;">{esc(means)}</div>
  </div>

  <div style="background:#F6F6F6;border:1px solid #E5E5E5;border-radius:10px;padding:12px 16px;margin:20px 0;">
    <div style="font-size:12px;font-weight:600;color:#5F6368;letter-spacing:.05em;text-transform:uppercase;margin-bottom:8px;">Incident details</div>
    <table role="presentation" width="100%" style="font-size:12.5px;color:#3B3B40;">
      <tr><td style="width:96px;color:#8E8E93;">State</td><td>{esc(state_name)}</td></tr>
      <tr><td style="color:#8E8E93;">Component</td><td>{esc(label)}</td></tr>
      <tr><td style="color:#8E8E93;">Incident</td><td>{esc(ref)}</td></tr>
      <tr><td style="color:#8E8E93;">Time (UTC)</td><td>{esc(ts)}</td></tr>
      <tr><td style="color:#8E8E93;">Technical</td><td><span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;">{esc(component_key)}: {esc(detail[:200])}</span></td></tr>
    </table>
    <div style="margin-top:10px;padding-top:8px;border-top:1px solid #E5E5E5;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:#8E8E93;word-break:break-all;">{esc(machine_line)}</div>
  </div>

  <div style="font-size:11.5px;color:#8E8E93;padding:0 4px 8px;">
    This is an automated message from the Fidscript platform watchdog. Matching webhook
    payloads are delivered automatically once a receiving URL is configured. Replies reach
    the Fidscript team.
  </div>
</div>
"""
    return subject, text, html


def send_headsup(state: dict, label: str, state_name: str, ref: str,
                 detail: str, component_key: str) -> None:
    """Send one heads-up: email always (per spec), webhook when a URL is set.

    Dedup: one notification per (label, state_name, incident_ref) — dedup
    records live under the label entry so targets sharing a component
    (e.g. both VIVENTURE containers) share the channel bookkeeping.
    Records last_sent only after delivery so a failed send retries on the
    next transition.
    """
    spec = load_spec()
    email_spec = spec.get("email") or {}
    to = email_spec.get("to") or []
    creds = load_smtp_credentials()
    user, pw = creds.get("SMTP_SUBMISSION_USER"), creds.get("SMTP_SUBMISSION_PASS")
    ts = now_iso()
    dedup_key = f"{label}|{state_name}|{ref}"
    c = comp_state(state, label)
    c.setdefault("last_sent", None)
    if c.get("last_sent") == dedup_key:
        return

    # webhook (same 3-state JSON payload shape as the email channel)
    webhook_url = (spec.get("webhook") or {}).get("url")
    if webhook_url:
        payload = {
            "state": state_name,
            "component": label,
            "timestamp": ts,
            "incident_ref": ref,
            "detail": f"{component_key}: {detail}",
        }
        try:
            req = urllib.request.Request(
                webhook_url,
                data=json.dumps(payload).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=20) as resp:
                log.info("webhook %s -> HTTP %s", webhook_url, resp.status)
        except Exception as e:
            log.warning("webhook POST failed: %s", e)

    # whatsapp (third leg; log-only failures — never blocks the others)
    send_whatsapp_headsups(spec, state_name, ts, component_key, detail, ref)

    # email
    if not to or not user or not pw:
        if not to:
            log.info("no email recipients in spec; skipping")
        return
    subject, text, html = build_headsup_mail(state_name, label, ref, ts,
                                               component_key, detail)
    subject = f"{email_spec.get('subject_prefix', '[FIDScript-incident]')} {subject}"
    msg = EmailMessage()
    msg["From"] = creds.get("SMTP_FROM", user)
    msg["To"] = ", ".join(to)
    msg["Subject"] = subject
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")
    try:
        with smtplib.SMTP("127.0.0.1", 587, timeout=30) as s:
            s.starttls()
            s.login(user, pw)
            s.send_message(msg)
        c["last_sent"] = dedup_key
        log.info("heads-up email sent: %s", subject)
    except Exception as e:
        log.warning("heads-up email FAILED (%s); will retry next transition", e)
    save_state(state)


# ---------------------------------------------------------------------------
# target state machine
# ---------------------------------------------------------------------------

def transition(state: dict, component: str, label: str, new_state: str, detail: str) -> None:
    """Move a target to new_state, emitting customer-facing heads-ups.

    Customer-facing states are DEGRADED / DOWN / RESTORED (the spec's
    3-state channel); UP is the settled internal state that follows a
    RESTORED notification.
    """
    c = comp_state(state, component)
    if c["state"] == new_state:
        if new_state != "UP":
            c["last_down_detail"] = detail
        return
    prev = c["state"]
    c["state"] = new_state
    c["since"] = now_iso()
    log.info("%s: %s -> %s (%s)", component, prev, new_state, detail)

    if new_state == "UP" and prev in ("DEGRADED", "DOWN"):
        ref = c["incident_ref"]
        c["incident_ref"] = None
        if ref:
            send_headsup(state, label, "RESTORED", ref,
                         f"{component} recovered: {detail}", component)
        save_state(state)
        return

    if new_state in ("DEGRADED", "DOWN"):
        ref = next_incident_ref(state, component)
        c["last_down_detail"] = detail
        send_headsup(state, label, new_state, ref, detail, component)
        save_state(state)


def step_component(state: dict, name: str, probe, running, remediate_soft,
                    remediate_hard, recover_wait: int, label: str) -> None:
    ok, detail = probe()
    c = comp_state(state, name)

    if ok:
        if c["state"] != "UP":
            transition(state, name, label, "UP", detail)
        c["consec_fail"] = 0
        save_state(state)
        return

    c["consec_fail"] += 1

    if running():
        # container alive but probes failing: wedged process / wrong build
        if c["state"] == "UP" and c["consec_fail"] >= DEGRADED_AFTER:
            transition(state, name, label, "DEGRADED", detail)
        if c["consec_fail"] >= HARD_AFTER and can_remediate(c):
            log.warning("%s: %d consecutive probe failures; forcing remediation",
                        name, c["consec_fail"])
            c["last_remediation_ts"] = time.time()
            log.info("%s: %s", name, remediate_hard())
            ok, _ = wait_until(probe, recover_wait)
            c["consec_fail"] = 0
            if ok:
                transition(state, name, label, "UP", "auto-remediation recovered")
            else:
                transition(state, name, label, "DEGRADED",
                           f"still failing after forced remediation: {detail}")
    else:
        if c["state"] != "DOWN":
            transition(state, name, label, "DOWN", detail)
        if can_remediate(c):
            c["last_remediation_ts"] = time.time()
            log.info("%s: %s", name, remediate_soft())
            ok, _ = wait_until(probe, recover_wait)
            c["consec_fail"] = 0
            if ok:
                transition(state, name, label, "UP", "auto-recreate recovered")
            else:
                transition(state, name, label, "DOWN",
                           f"still down after recreate: {detail}")

    save_state(state)


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        handlers=[logging.StreamHandler(sys.stderr)],
    )
    log.info("watchdog starting (pid %d)", os.getpid())

    state = load_state()
    save_state(state)

    while True:
        # A fresh Fidscript VPS may not have every stack installed — a
        # container-backed target only runs when its container exists, so a
        # host that skipped, say, the WhatsApp generation stays clean. Space
        # is host-level and always probed.
        if container_exists(PG_CONTAINER):
            step_component(
                state, "pg", probe_pg,
                lambda: container_running(PG_CONTAINER),
                remediate_pg,
                remediate_pg,
                RECOVER_WAIT, INSTANT_LABEL,
            )
        if container_exists(SERVER_CONTAINER):
            step_component(
                state, "server", probe_server,
                lambda: container_running(SERVER_CONTAINER),
                lambda: remediate_server(force_recreate=False),
                lambda: remediate_server(force_recreate=True),
                SERVER_RECREATE_WAIT, INSTANT_LABEL,
            )
        if container_exists(VIV_API_CONTAINER):
            step_component(
                state, "viv-api", probe_viv_api,
                lambda: container_running(VIV_API_CONTAINER),
                lambda: restart_container(VIV_API_CONTAINER),
                lambda: recreate_viv_service("platform-api"),
                RECOVER_WAIT, VIV_LABEL,
            )
        if container_exists(VIV_CONSOLE_CONTAINER):
            step_component(
                state, "viv-console", probe_viv_console,
                lambda: container_running(VIV_CONSOLE_CONTAINER),
                lambda: restart_container(VIV_CONSOLE_CONTAINER),
                lambda: recreate_viv_service("whatsapp-nextmavens"),
                RECOVER_WAIT, VIV_LABEL,
            )
        # Host disk space: probe-only, no auto-action (never automate content
        # deletion) — "running" is always True so only the degraded/down
        # paths ever fire; the alert text carries the safe prune commands.
        step_component(
            state, "space", probe_space,
            lambda: True,
            space_noop,
            space_noop,
            0, SPACE_LABEL,
        )
        # Offsite backup stream: file-gated on the uploader's last-success
        # marker — a host that has not armed the Telegram offsite (no marker)
        # simply does not watch it. Probe-only, same as space: a stale marker
        # is reported, never "fixed" by re-running the dump.
        if BACKUP_MARKER.exists():
            step_component(
                state, "backup", probe_backup,
                lambda: True,
                backup_noop,
                backup_noop,
                0, BACKUP_LABEL,
            )
        time.sleep(LOOP_INTERVAL)


if __name__ == "__main__":
    main()
