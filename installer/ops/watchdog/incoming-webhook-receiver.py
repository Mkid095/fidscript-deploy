#!/usr/bin/env python3
"""Incoming webhook receiver for the FIDScript incident channel.

The agreed heads-up channel (heads-up-recipients.json) delivers alerts by
email first and by webhook "when a URL is configured". This receiver is the
fidscript-side half of that: a loopback-only endpoint that ACCEPTS alert
POSTs and fans them into the same email channel the state-watchdog uses.

Accepted payload shapes (any of):
  1. the VIVENTURE watchdog's JSON:
       {"text": "Viventure: …", "content": "…", "state": "down|ok|…",
        "problems": ["…"], "url": "…"}
  2. the agreed 3-state channel JSON (what our outbound webhook will send
     once a receiving URL is supplied):
       {"state": "DOWN|DEGRADED|RESTORED", "component": "…",
        "timestamp": "ISO-8601", "incident_ref": "INC-…", "detail": "…"}
  3. anything else: raw body, forwarded as-is.

Bound to 127.0.0.1:4879 only (FIDSCRIPT_WEBHOOK_HOST / _PORT overridable,
loopback by default) — no public ingress; alerts originate on the host
(the VIVENTURE watchdog, our fidscript watchdog, operator tooling).

Runs under systemd as the ops user (fidscript-incoming-webhook.service,
rendered by installer/ops/watchdog/install-watchdog.sh); stdout goes to the
journal. Stdlib only. All paths are FIDSCRIPT_* env-overridable.
"""

import json
import logging
import os
import re
import smtplib
import sys
from datetime import datetime, timezone
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# All paths env-overridable so the same script installs unchanged on any
# FIDScript VPS; the defaults are this host's layout.
OPS_DIR = Path(os.environ.get("FIDSCRIPT_OPS_DIR", "/home/ken/fidscript-ops"))
RECIPIENTS_SPEC = Path(os.environ.get(
    "FIDSCRIPT_HEADSUP_SPEC", str(OPS_DIR / "heads-up-recipients.json")))
PLATFORM_ENV = Path(os.environ.get(
    "FIDSCRIPT_SMTP_ENV", "/opt/fidscript-deploy/installer/docker/.env"))

HOST = os.environ.get("FIDSCRIPT_WEBHOOK_HOST", "127.0.0.1")  # loopback only — keep it that way
PORT = int(os.environ.get("FIDSCRIPT_WEBHOOK_PORT", "4879"))
MAX_BODY = 1_000_000  # 1 MiB — alert payloads are small; refuse the rest

log = logging.getLogger("incoming-webhook")


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_spec() -> dict:
    try:
        return json.loads(RECIPIENTS_SPEC.read_text())
    except Exception as e:
        log.warning("heads-up spec unreadable (%s); POSTs will be logged, not emailed", e)
        return {}


def load_smtp_credentials() -> dict:
    creds = {}
    if PLATFORM_ENV.exists():
        for line in PLATFORM_ENV.read_text().splitlines():
            m = re.match(r"^(SMTP_SUBMISSION_USER|SMTP_SUBMISSION_PASS|SMTP_FROM)=(.*)$", line.strip())
            if m:
                creds[m.group(1)] = m.group(2)
    return creds


def render(payload: dict | None, raw: bytes) -> tuple[str, str, str]:
    """Return (label, subject_tail, body) for a received payload."""
    if isinstance(payload, dict):
        # agreed 3-state shape
        if payload.get("state") in ("DOWN", "DEGRADED", "RESTORED") and "incident_ref" in payload:
            state = payload["state"]
            comp = payload.get("component", "platform")
            ref = payload["incident_ref"]
            detail = payload.get("detail", "")
            subject = f"[{state}] {comp} ({ref})"
            body = (
                f"Incident heads-up (received via webhook)\n\n"
                f"State:      {state}\nComponent:  {comp}\nIncident:   {ref}\n"
                f"Time (UTC): {payload.get('timestamp', now_iso())}\n\n"
                f"{detail}\n\n"
                f"--- raw payload ---\n{raw.decode(errors='replace')}\n"
            )
            return state, subject, body
        # VIVENTURE watchdog shape
        if "text" in payload or "content" in payload:
            text = payload.get("text") or f"Viventure: {payload.get('content', 'status change')}"
            state = str(payload.get("state", "unknown")).upper()
            problems = payload.get("problems") or []
            lines = [f"{text}", f"state: {state}"]
            if problems:
                lines.append("problems:")
                lines += [f"  - {p}" for p in problems]
            if payload.get("url"):
                lines.append(f"status endpoint: {payload['url']}")
            lines += ["", "--- raw payload ---", raw.decode(errors="replace")]
            return state, f"Viventure platform ({state})", "\n".join(lines)
        # unknown JSON
        return "UNKNOWN", "unknown JSON payload", raw.decode(errors="replace")
    # raw (non-JSON)
    return "RAW", "plain-text alert", raw.decode(errors="replace")


def email_alert(to: list, subject: str, body: str, from_addr: str,
                user: str, pw: str) -> bool:
    msg = EmailMessage()
    msg["From"] = from_addr
    msg["To"] = ", ".join(to)
    msg["Subject"] = f"[FIDScript-incident] {subject}"
    msg.set_content(body)
    with smtplib.SMTP("127.0.0.1", 587, timeout=30) as s:
        s.starttls()
        s.login(user, pw)
        s.send_message(msg)
    return True


class Handler(BaseHTTPRequestHandler):
    server_version = "fidscript-incoming-webhook/1.0"

    def log_message(self, fmt, *args):  # route http.server's chatter to the logger
        log.info("%s " + fmt, self.address_string(), *args)

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            self.reply_json(413, {"accepted": False, "reason": "payload exceeds 1 MiB"})
            return
        raw = self.rfile.read(length) if length else b""

        payload = None
        try:
            payload = json.loads(raw or b"")
        except (ValueError, UnicodeDecodeError):
            payload = None

        label, subject, body = render(payload, raw)
        spec = load_spec()
        to = (spec.get("email") or {}).get("to") or []
        creds = load_smtp_credentials()

        if not to or not creds.get("SMTP_SUBMISSION_USER"):
            log.warning("POST /%s (%s) received but no email channel configured; logged only",
                        self.path, label)
            self.reply_json(200, {"accepted": True, "note": "logged only — no recipients configured"})
            return

        try:
            email_alert(
                to, subject, body,
                creds.get("SMTP_FROM", creds["SMTP_SUBMISSION_USER"]),
                creds["SMTP_SUBMISSION_USER"], creds["SMTP_SUBMISSION_PASS"],
            )
            log.info("POST /%s (%s): forwarded to %s", self.path, label, ", ".join(to))
            self.reply_json(200, {"accepted": True, "relayed_to_email": True})
        except Exception as e:
            log.warning("POST /%s (%s): email relay FAILED (%s)", self.path, label, e)
            self.reply_json(502, {"accepted": False, "reason": f"email relay failed: {e}"})

    def do_GET(self):  # liveness probe
        self.reply_json(200, {"service": "fidscript-incoming-webhook", "time": now_iso()})

    def reply_json(self, code: int, obj: dict):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s",
                        stream=sys.stderr)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    log.info("incoming webhook receiver listening on %s:%d (loopback only)", HOST, PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
