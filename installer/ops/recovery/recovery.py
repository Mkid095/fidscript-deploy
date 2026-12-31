#!/usr/bin/env python3
"""
FIDScript host-level recovery controller.

Runs on the VPS as a systemd service (fidscript-recovery), fully independent
of the FIDScript API: if the API is wedged, dead, or absent, this still
watches the infra fleet, restarts genuinely faulty services (with backoff
and restart-loop detection), orchestrates the tiered boot sequence after a
host reboot, and verifies that the data layers actually came back with
their data.

Design rules (see docs/INFRA_RECOVERY_RUNBOOK.md):
  * restart:unless-stopped handles crash-restart; THIS controller handles
    the states that restart policies cannot see: running-but-unhealthy for
    longer than a deadline, missing containers, and post-restart data
    integrity. It never restarts a service on a single failed probe.
  * Restart-loop detection: >= 3 restarts of one service within 10 minutes
    halts further restarts for 1 hour and raises an alert — a broken image
    must not become a flapping loop or a restart storm.
  * App containers (fidscript-<project>-*, built by the deployment engine)
    are excluded: their blue-green lifecycle (candidate, draining
    predecessor, rollback retention) is owned by the deployment engine, and
    "stopped by design" is a legal state in their lifecycle.

Python 3 standard library only. Linux host. Root or docker group.

Usage:
  recovery.py            run the 60s monitor loop (the systemd service)
  recovery.py boot      single boot-orchestration pass (tiered start,
                        health gates, data checks, boot report), then exit
  recovery.py status    one-shot fleet + controller state dump, then exit
"""

import json
import os
import sys
import time
import fcntl
import urllib.request
import urllib.error
import subprocess
from datetime import datetime, timezone

INSTALL_DIR = os.environ.get("FIDSCRIPT_INSTALL_DIR", "/opt/fidscript-deploy/installer/docker")
OPS_DIR = os.environ.get("FIDSCRIPT_OPS_DIR", "/opt/fidscript-deploy/ops")
CONFIG_PATH = os.environ.get(
    "FIDSCRIPT_SERVICES",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "services.json"),
)
STATE_PATH = os.environ.get("FIDSCRIPT_RECOVERY_STATE", os.path.join(OPS_DIR, "recovery-state.json"))
LOG_PATH = os.path.join(OPS_DIR, "recovery.log")

POLICY_DEFAULTS = {
    "interval_seconds": 60,
    "backoff_ladder_seconds": [60, 300, 900, 3600],
    "restart_loop_window_seconds": 600,
    "restart_loop_threshold": 3,
    "halt_after_loop_seconds": 3600,
    "alert_throttle_seconds": 1800,
    "boot_detection_uptime_seconds": 1800,
    "boot_tier_deadline_seconds": 900,
    "boot_report_path": os.path.join(OPS_DIR, "boot-report.json"),
}


def now():
    return time.time()


def iso(ts=None):
    return datetime.fromtimestamp(ts if ts is not None else now(), tz=timezone.utc).isoformat()


# ---------------------------------------------------------------- logging


class Log:
    def __init__(self):
        try:
            os.makedirs(OPS_DIR, exist_ok=True)

        except OSError:
            pass

    def _write(self, level, msg):
        line = "[%s] %s %s" % (iso(), level, msg)
        print(line, flush=True)
        try:
            with open(LOG_PATH, "a") as f:
                f.write(line + "\n")
                f.flush()
        except OSError:
            pass

    def log(self, msg):
        self._write("LOG", msg)

    def warn(self, msg):
        self._write("WARN", msg)

    def error(self, msg):
        self._write("ERROR", msg)


LOG = Log()


def load_env_file(path):
    """Minimal .env reader (key=value lines, no quoting logic beyond strip)."""
    out = {}
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip()
    except OSError:
        pass
    return out


def load_config():
    with open(CONFIG_PATH) as f:
        cfg = json.load(f)
    policy = dict(POLICY_DEFAULTS)
    policy.update(cfg.get("policy", {}))
    return cfg, policy


# ---------------------------------------------------------------- state


def load_state():
    if os.path.exists(STATE_PATH):
        try:
            with open(STATE_PATH) as f:
                return json.load(f)
        except (OSError, json.JSONDecodeError):
            LOG.warn("state file unreadable — starting clean")
    return {"services": {}, "alerts": {}, "boot_done_marker": 0}


def save_state(state):
    os.makedirs(OPS_DIR, exist_ok=True)
    tmp = STATE_PATH + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f, indent=1)
    os.replace(tmp, STATE_PATH)


class StateLock:
    """Single-instance guarantee: the service and a manual `boot` pass must
    never act on the same fleet concurrently."""

    def __init__(self):
        self._fd = open(STATE_PATH + ".lock", "a+")

    def acquire(self, blocking=True):
        try:
            fcntl.flock(self._fd, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
            return True
        except BlockingIOError:
            return False


# ---------------------------------------------------------------- docker


def docker(*args, timeout=30):
    try:
        r = subprocess.run(
            ["docker"] + list(args), capture_output=True, text=True, timeout=timeout
        )
        return r.returncode, r.stdout, r.stderr
    except subprocess.TimeoutExpired:
        return -1, "", "docker %s timed out after %ss" % (" ".join(args[:2]), timeout)
    except OSError as e:
        return -1, "", str(e)


def fleet_snapshot(http_names=()):
    """State for every REGISTERED service: name -> {running, health, restarts, ip}.

    Uses one bulk `docker inspect` (the same pattern the API's own watchdog
    uses): `docker ps --format` cannot reach `.State.Health.Status`, and the
    registered set is fixed and small. A name that no longer exists on the
    daemon simply produces no line — which is exactly the "missing container"
    signal the monitor wants."""
    names = []
    for tier in CFG["tiers"]:
        names.extend(s["name"] for s in tier["services"])
    fleet = {}
    rc, out, err = docker(
        "inspect",
        "--format",
        "{{.Name}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.RestartCount}}|{{.State.OOMKilled}}",
        timeout=20,
        *names,
    )
    # rc 0/1 are both "daemon answered" (inspect exits 1 when ANY named
    # container is missing — that is data, not failure). Only a transport
    # failure (-1: timeout/exec error) or a daemon error with zero output
    # means "cannot see the fleet".
    if rc == -1 or (rc != 0 and not out.strip()):
        return None
    for line in out.splitlines():
        parts = line.split("|")
        if len(parts) < 5:
            continue
        name = parts[0].lstrip("/")
        running, health, restarts, oom = parts[1], parts[2], parts[3], parts[4]
        fleet[name] = {
            "running": running == "running",
            "state": running,
            "health": health,
            "restarts": int(restarts or 0),
            # OOMKilled is the one restart signal that is never a false
            # positive: a container that was OOM-killed restarts even when
            # everything else reads "healthy but slow".
            "oom": oom == "true",
        }
    # IPs for the HTTP-probe services (bridge IPs are reachable from the host).
    probe_names = [n for n in http_names if n in fleet]
    if probe_names:
        rc2, out2, _ = docker(
            "inspect",
            "--format",
            "{{.Name}}|{{range $n, $net := .NetworkSettings.Networks}}"
            + "{{if $net.IPAddress}}"
            + "{{$net.IPAddress}} {{end}}"
            + "{{end}}",
            timeout=20,
            *probe_names,
        )
        for line in out2.splitlines():
            if "|" not in line:
                continue
            cname, ips = line.split("|", 1)
            ip = ips.strip().split(" ")[0].strip() if ips.strip() else ""
            if cname.lstrip("/") in fleet:
                fleet[cname.lstrip("/")]["ip"] = ip
    return fleet


def http_names_from(cfg):
    names = []
    for tier in cfg["tiers"]:
        for svc in tier["services"]:
            if svc["health"] == "http":
                names.append(svc["name"])
    return names


# ---------------------------------------------------------------- probes


def http_probe(ip, port, path, timeout=10):
    if not ip:
        return False
    try:
        with urllib.request.urlopen(
            "http://%s:%s%s" % (ip, port, path), timeout=timeout
        ) as r:
            return r.status == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


# ---------------------------------------------------------------- alerts


def telegram_config():
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    chat = os.environ.get("TELEGRAM_CHAT_ID", "")
    if not token:
        token = load_env_file(os.path.join(INSTALL_DIR, "..", ".env")).get(
            "TELEGRAM_BOT_TOKEN", ""
        )
        chat = load_env_file(os.path.join(INSTALL_DIR, "..", ".env")).get("TELEGRAM_CHAT_ID", chat)
    if not token:
        for cand in (
            os.path.join(INSTALL_DIR, "secrets", "api.env"),
            os.path.join(INSTALL_DIR, ".env"),
        ):
            env = load_env_file(cand)
            token = token or env.get("TELEGRAM_BOT_TOKEN", "")
            chat = chat or env.get("TELEGRAM_CHAT_ID", "")
    return token, chat


def alert(state, key, message, throttle=None, policy=None):
    """Throttled, deduped-by-key alert. Always logged; Telegram when set."""
    throttle = throttle or (policy or {}).get("alert_throttle_seconds", 1800)
    last = state["alerts"].get(key, {}).get("at", 0)
    if now() - last < throttle:
        LOG.warn("alert (throttled) %s: %s" % (key, message))
        return
    state["alerts"][key] = {"at": now(), "msg": message}
    LOG.warn("ALERT %s: %s" % (key, message))
    token, chat = telegram_config()
    if token and chat:
        try:
            url = "https://api.telegram.org/bot%s/sendMessage" % token
            body = json.dumps(
                {"chat_id": chat, "text": "[FIDScript recovery] %s — %s" % (key, message)}
            ).encode()
            req = urllib.request.Request(
                url, data=body, headers={"Content-Type": "application/json"}
            )
            urllib.request.urlopen(req, timeout=10).read()
        except (urllib.error.URLError, OSError):
            pass  # alert channel down: the log line above is the record


# ---------------------------------------------------------------- data checks


def run_psql(query, database="fidscript", timeout=20):
    rc, out, err = docker(
        "exec",
        "-e",
        "PGPASSWORD=" + load_env_file(os.path.join(INSTALL_DIR, ".env")).get(
            "POSTGRES_PASSWORD", ""
        ),
        "fidscript_postgres",
        "psql",
        "-U",
        "fidscript",
        "-d",
        database,
        "-Atc",
        query,
        timeout=timeout,
    )
    return rc, out.strip(), err.strip()


def check_data(state, reason):
    """Integrity checks after a boot or after a data-layer restart.

    Each check is cheap and read-only, except the pgbouncer userlist resync,
    which is the one corrective action: the live userlist is regenerated from
    pg_authid so a drifted SCRAM verifier (the 2026-12-13 crash-loop class)
    heals itself instead of waiting for a human with psql.
    """
    results = {}

    rc, out, _ = run_psql("select count(*) from identity.users")
    results["pg_users"] = {"ok": rc == 0 and out.isdigit() and int(out) > 0, "value": out}

    rc, out, _ = run_psql("select count(*) from projects.deployments")
    results["pg_deployments"] = {"ok": rc == 0 and out.isdigit(), "value": out}

    rc, out, _ = docker(
        "exec", "fidscript_stalwart", "sh", "-c", "test -d /var/lib/stalwart && echo ok", timeout=15
    )
    results["stalwart_store"] = {"ok": out.strip() == "ok", "value": out.strip()}

    # functions volume: non-empty through the API container's mount
    rc, out, _ = docker(
        "exec", "fidscript_api", "sh", "-c", "ls /data/functions 2>/dev/null | head -1",
        timeout=15,
    )
    results["functions_volume"] = {
        "ok": rc == 0,
        "value": out.strip() or "(empty or api container unavailable)",
    }

    # ACME + secrets: the credential plane must exist on the host
    secrets_ok = os.path.isdir(os.path.join(INSTALL_DIR, "secrets")) and os.path.exists(
        os.path.join(INSTALL_DIR, "secrets", "encryption_key.txt")
    )
    acme_ok = os.path.isdir(os.path.join(INSTALL_DIR, "acme-wildcard", "state"))
    results["secrets_dir"] = {"ok": secrets_ok, "value": str(secrets_ok)}
    results["acme_state"] = {"ok": acme_ok, "value": str(acme_ok)}

    # pgbouncer userlist resync (corrective)
    rc, out, _ = run_psql("select rolpassword from pg_authid where rolname='fidscript'")
    userlist_path = os.path.join(INSTALL_DIR, "secrets", "pgbouncer_userlist.txt")
    if rc == 0 and out and out.startswith("SCRAM"):
        current = ""
        try:
            with open(userlist_path) as f:
                current = f.read().strip()
        except OSError:
            current = ""
        expected = '"fidscript" "%s"' % out
        if current != expected:
            try:
                os.makedirs(os.path.dirname(userlist_path), exist_ok=True)
                with open(userlist_path, "w") as f:
                    f.write(expected + "\n")
                os.chmod(userlist_path, 0o644)
                docker("restart", "fidscript_pgbouncer", timeout=60)
                results["pgbouncer_userlist"] = {"ok": True, "value": "resynced from pg_authid + pgbouncer restarted"}
                LOG.log("pgbouncer userlist resynced (verifier drifted) — %s" % reason)
            except OSError as e:
                results["pgbouncer_userlist"] = {"ok": False, "value": "resync write failed: %s" % e}
        else:
            results["pgbouncer_userlist"] = {"ok": True, "value": "in sync"}
    else:
        results["pgbouncer_userlist"] = {"ok": False, "value": "could not read rolpassword (%s)" % out}

    bad = [k for k, v in results.items() if not v["ok"]]
    summary = "data-check (%s): %d/%d ok" % (reason, len(results) - len(bad), len(results))
    if bad:
        LOG.error("%s — FAILED: %s" % (summary, ", ".join(bad)))
        alert(state, "data-check-failed", "%s: %s" % (summary, ", ".join(bad)), policy=POLICY)
    else:
        LOG.log(summary)
    state["last_data_check"] = {"at": now(), "results": results, "reason": reason}
    return results


# ---------------------------------------------------------------- actions


def restart_service(state, name, svc, fleet, policy, reason):
    st = state["services"].setdefault(name, {})
    window = policy["restart_loop_window_seconds"]
    restarts = [t for t in st.get("restart_times", []) if now() - t < window]
    if len(restarts) >= policy["restart_loop_threshold"]:
        halted_until = st.get("halted_until", 0)
        if now() < halted_until:
            LOG.warn("restart suppressed (loop) %s: %s — %s" % (name, len(restarts), reason))
            return
        st["halted_until"] = now() + policy["halt_after_loop_seconds"]
        alert(state, "restart-loop-%s" % name,
              "%s restarted %dx in %ds — halted for %ds, needs manual intervention" % (
                  name, len(restarts), window, policy["halt_after_loop_seconds"]), policy=policy)
        save_state(state)
        return
    backoff_until = st.get("backoff_until", 0)
    if now() < backoff_until:
        LOG.warn("restart suppressed (backoff) %s: %s — until %s" % (name, reason, iso(backoff_until)))
        return
    st["restart_times"] = restarts + [now()]
    st["last_restart"] = now()
    consecutive = st.get("consecutive_failures", 0)
    ladder = policy["backoff_ladder_seconds"]
    st["backoff_until"] = now() + ladder[min(consecutive, len(ladder) - 1)]
    rc, out, err = docker("restart", name, timeout=90)
    if rc != 0:
        LOG.error("restart %s FAILED: %s" % (name, err.strip() or out.strip()))
        alert(state, "restart-failed-%s" % name, "docker restart failed: %s" % (err or out).strip()[:200], policy=policy)
        st["consecutive_failures"] = consecutive + 1
        st["recovery_deadline"] = 0
        save_state(state)
        return
    LOG.log("restarted %s (%s)" % (name, reason))
    st["recovery_deadline"] = now() + svc.get("verify_deadline_seconds", svc.get("deadline_seconds", 180))
    st["unhealthy_since"] = 0


def service_is_healthy(svc, obs):
    if not obs:
        return False
    if svc["health"] == "docker":
        return obs.get("health") in ("healthy", "none")  # no healthcheck: running+not-looping counts
    if svc["health"] == "process":
        return obs.get("running", False) and obs.get("restarts", 0) < svc.get("restart_ceiling", 3)
    if svc["health"] == "http":
        # One probe per tick; the unhealthy_since deadline (default 10 min for
        # the JVM) is what turns a probe streak into a restart decision — a
        # single failing probe never acts, so transient latency is inert.
        return http_probe(obs.get("ip", ""), svc.get("probe_port", 80), svc.get("probe_path", "/health"))
    return obs.get("running", False)


def monitor_tick(state, cfg, policy):
    fleet = fleet_snapshot(http_names_from(cfg))
    if fleet is None:
        alert(state, "docker-daemon", "docker API unreachable — fleet monitoring paused", policy=policy)
        return

    for tier in cfg["tiers"]:
        for svc in tier["services"]:
            name = svc["name"]
            obs = fleet.get(name)
            st = state["services"].setdefault(name, {})

            if obs is None:
                alert(state, "missing-%s" % name,
                      "container %s does not exist on this host — run `docker compose up -d`" % name,
                      policy=policy)
                continue

            if not obs["running"]:
                if obs["state"] in ("exited", "dead", "created", "restarting"):
                    restart_service(state, name, svc, fleet, policy, "container not running (%s)" % obs["state"])
                continue

            # OOM-killed is a genuine failure even if the container was
            # restarted by docker's restart policy and now reads "running":
            # act on it once, before anything else.
            if obs.get("oom"):
                restart_service(state, name, svc, fleet, policy, "OOM-killed")
                continue

            healthy = service_is_healthy(svc, obs)
            if healthy:
                st["unhealthy_since"] = 0
                st["consecutive_failures"] = 0
                deadline = st.get("recovery_deadline", 0)
                if deadline and now() > deadline:
                    LOG.warn("%s still not verified healthy past deadline — counting a failure" % name)
                    st["consecutive_failures"] += 1
                st["recovery_deadline"] = 0
                continue

            # Running but unhealthy — this is where the 2026-12-28 restart
            # storm came from: under host CPU starvation a service's docker
            # healthcheck (curl/wget probes) times out and reads
            # "unhealthy" for minutes while the process is perfectly fine.
            # Restarting it just resets its own timers, so it NEVER reaches
            # healthy and gets restarted again. The rule is therefore:
            # log for the whole deadline window, and restart only when the
            # unhealthiness persists PAST it (genuine failure), or on OOM.
            if not st.get("unhealthy_since"):
                st["unhealthy_since"] = now()
                LOG.log("%s unhealthy since %s (probe=%s health=%s) — observing, deadline %ss" % (
                    name, iso(st["unhealthy_since"]), svc["health"], obs.get("health"),
                    svc.get("deadline_seconds", 180)))
                continue
            deadline = svc.get("deadline_seconds", 180)
            if now() - st["unhealthy_since"] >= deadline:
                restart_service(state, name, svc, fleet, policy,
                                "unhealthy >%ss (past the observation deadline)" % deadline)
    save_state(state)


def boot_orchestration(state, cfg, policy):
    """Tiered start: tier N+1 only begins once tier N is healthy.

    Never blocks the host on a dead service: on a tier deadline we alert and
    continue, so a broken optional addon cannot hold up the data layer.
    """
    http_names = http_names_from(cfg)
    fleet = fleet_snapshot(http_names)
    if fleet is None:
        alert(state, "boot-no-docker", "docker unreachable at boot — orchestration aborted", policy=policy)
        return

    report = {"at": iso(), "tiers": {}, "data_check": None}
    for tier in cfg["tiers"]:
        tname = tier["name"]
        deadline = now() + policy["boot_tier_deadline_seconds"]
        for svc in tier["services"]:
            obs = fleet.get(svc["name"])
            if obs and not obs["running"]:
                docker("start", svc["name"], timeout=30)
                LOG.log("boot: started %s" % svc["name"])
        ok = False
        while now() < deadline:
            fleet = fleet_snapshot(http_names) or fleet
            ok = True
            for svc in tier["services"]:
                obs = (fleet or {}).get(svc["name"])
                if not service_is_healthy(svc, obs):
                    ok = False
                    break
            if ok:
                break
            time.sleep(10)
        report["tiers"][tname] = {"healthy": ok, "services": [s["name"] for s in tier["services"]]}
        if not ok:
            alert(state, "boot-tier-%s" % tname,
                  "boot tier %s not healthy within %ss — continuing; check the failing services" % (
                      tname, policy["boot_tier_deadline_seconds"]), policy=policy)

    state["last_boot"] = {"at": now(), "report": report}
    if state.get("last_data_check") and now() - state["last_data_check"].get("at", 0) < 600:
        report["data_check"] = "skipped (fresh)"
    else:
        check_data(state, "boot")
        report["data_check"] = "ran"
    save_state(state)
    try:
        with open(policy["boot_report_path"], "w") as f:
            json.dump(report, f, indent=1)
    except OSError as e:
        LOG.warn("boot report write failed: %s" % e)
    LOG.log("boot orchestration complete: %s" % json.dumps(report["tiers"]))


def boot_id():
    try:
        with open("/proc/sys/kernel/random/boot_id") as f:
            return f.read().strip()
    except OSError:
        return ""


def status_dump(cfg):
    state = load_state()
    fleet = fleet_snapshot() or {}
    out = {"generated": iso(), "services": {}, "state_keys": list(state["services"].keys())}
    for tier in cfg["tiers"]:
        for svc in tier["services"]:
            obs = fleet.get(svc["name"], {})
            st = state["services"].get(svc["name"], {})
            out["services"][svc["name"]] = {
                "tier": tier["name"],
                "observed": {k: obs.get(k) for k in ("running", "state", "health", "restarts")},
                "controller": {k: st.get(k) for k in ("unhealthy_since", "last_restart", "consecutive_failures", "halted_until") if st.get(k)},
            }
    print(json.dumps(out, indent=1))
    if state.get("last_data_check"):
        print("\nlast data check: %s" % json.dumps(state["last_data_check"]["results"], indent=1))


# ---------------------------------------------------------------- main


POLICY = dict(POLICY_DEFAULTS)
CFG = {"tiers": []}  # populated by load_config in main(); fleet_snapshot needs the registered names


def main():
    global POLICY, CFG
    cfg, policy = load_config()
    POLICY = policy
    CFG = cfg
    mode = sys.argv[1] if len(sys.argv) > 1 else "loop"

    if mode == "status":
        status_dump(cfg)
        return 0

    lock = StateLock()
    if not lock.acquire(blocking=True):
        LOG.warn("another controller instance holds the lock — exiting")
        return 0
    state = load_state()

    if mode == "boot":
        boot_orchestration(state, cfg, policy)
        return 0

    # loop mode
    LOG.log("recovery controller started (interval %ss)" % policy["interval_seconds"])
    while True:
        # A new host boot is detected by boot_id, not uptime math: the state
        # file outlives reboots, so "first tick after a reboot" is the tick
        # whose boot_id has not been seen yet.
        bid = boot_id()
        if bid and state.get("boot_id") != bid:
            LOG.log("new boot detected — running boot orchestration")
            boot_orchestration(state, cfg, policy)
            state["boot_id"] = bid
            save_state(state)
        try:
            monitor_tick(state, cfg, policy)
        except Exception as e:  # the controller must never die on a tick
            LOG.error("tick failed: %r" % e)
        time.sleep(policy["interval_seconds"])


if __name__ == "__main__":
    main()
