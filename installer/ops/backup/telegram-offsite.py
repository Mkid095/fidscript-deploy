#!/usr/bin/env python3
"""telegram-offsite.py — encrypted off-site backup uploads to a private
FIDScript Telegram channel (Fidscript-Backup-Mavens).

Additive second destination for platform-backup.sh (B2 stays the primary
offsite; Telegram is independent redundancy — the disaster-recovery case
where the VPS and its B2 account are both gone). Only AGE-ENCRYPTED
bundles ever leave this host; Telegram never sees plaintext data.

Bot API file limits drive the design:
  * bots may UPLOAD documents up to 50 MB
  * bots may DOWNLOAD (getFile) files up to 20 MB
so a bundle is split into independently verifiable parts of
PART_SIZE_BYTES (18 MiB, below the 20 MB download ceiling) and each part
is a separate channel document. The manifest records, per part: backup id,
index, total, sha256, Telegram file_id + message id (+ a t.me/c link), so
a restore can re-fetch, reassemble and verify without the source host.

Commands:
  upload <bundle.age>      split + upload + verify + catalogue (+ channel message)
  verify <backup_id>       full round-trip: re-download every part, check shas
  list                     recent runs from the local catalogue
  notify-test              exercise the failure channel (incident receiver)

The channel message carries NO secrets: ids, sizes, checksums, links only.
The bot token lives in the 600-perm env file (never in git, logs, or the
messages themselves).

Runs as root (the hourly timer) or by an operator with docker + age-key
read access. Stdlib only.
"""

import fcntl
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

# --- config (env-overridable; defaults = this host's layout) --------------
OPS = Path(os.environ.get("FIDSCRIPT_OPS", "/opt/fidscript-deploy/ops"))
CATALOG = Path(os.environ.get("TELEGRAM_BACKUP_CATALOG", str(OPS / "telegram-backups")))
MANIFESTS = CATALOG / "manifests"
HISTORY = CATALOG / "history.jsonl"
LAST_SUCCESS = CATALOG / "last-success.json"
LOCK = CATALOG / ".upload.lock"
PARTS_TMP = CATALOG / "parts"

TELEGRAM_ENV = Path(os.environ.get("TELEGRAM_ENV_FILE",
                                   "/opt/fidscript-deploy/installer/ops/backup/telegram.env"))
API = "https://api.telegram.org"
# round-trip ceiling: download limit is 20 MB; stay under it with headroom
PART_SIZE_BYTES = int(os.environ.get("TELEGRAM_PART_SIZE_MB", "18")) * 1024 * 1024
MAX_RETRY = int(os.environ.get("TELEGRAM_MAX_RETRY", "5"))
INCIDENT_RECEIVER = os.environ.get("FIDSCRIPT_INCIDENT_RECEIVER", "http://127.0.0.1:4879/")

FORMAT_VERSION = "fidscript-tg-backup/1"


# --- networking: force IPv4 to Telegram -------------------------------------
# This host's IPv6 egress to Telegram's AAAA record (2001:67c:4e8:f004::9)
# is blackholed (SYN-SENT forever) while IPv4 works instantly — and Python's
# default resolution order will happily pick the AAAA record and hang for the
# whole urlopen timeout on every call. Resolve api.telegram.org to A records
# only; hosts without a usable IPv4 route fall back to normal resolution.
import socket as _socket

_TG_HOST = "api.telegram.org"
_orig_getaddrinfo = _socket.getaddrinfo


def _tg_ipv4_getaddrinfo(host, port, *args, **kwargs):
    if host == _TG_HOST:
        try:
            return _orig_getaddrinfo(host, port, _socket.AF_INET, 0, _socket.IPPROTO_TCP)
        except OSError:
            pass
    return _orig_getaddrinfo(host, port, *args, **kwargs)


_socket.getaddrinfo = _tg_ipv4_getaddrinfo


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def log(msg: str) -> None:
    print(f"[telegram-offsite] {msg}", flush=True)


def die(msg: str) -> None:
    log(f"FAILED: {msg}")
    sys.exit(1)


def load_telegram_cfg() -> tuple[str, int]:
    """(bot_token, chat_id) — both REQUIRED from the 600-perm env file (or
    the environment); the script ships with no default channel of its own."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    chat = os.environ.get("TELEGRAM_BACKUP_CHAT_ID", "")
    if TELEGRAM_ENV.exists():
        for line in TELEGRAM_ENV.read_text().splitlines():
            if line.startswith("TELEGRAM_BOT_TOKEN="):
                token = line.split("=", 1)[1].strip()
            elif line.startswith("TELEGRAM_BACKUP_CHAT_ID="):
                chat = line.split("=", 1)[1].strip()
    if not token or not chat:
        die(f"set TELEGRAM_BOT_TOKEN + TELEGRAM_BACKUP_CHAT_ID in {TELEGRAM_ENV} "
            "(mode 600; see telegram.env.example) — the timer stays un-armed until both are present")
    return token, int(chat)


def tg_call(token: str, method: str, **params) -> dict:
    """One Bot API call with bounded retry + exponential backoff."""
    url = f"{API}/bot{token}/{method}"
    for attempt in range(MAX_RETRY):
        try:
            data = json.dumps(params).encode() if params else None
            req = urllib.request.Request(
                url, data=data,
                headers={"Content-Type": "application/json"} if data else {},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=30) as r:
                body = json.loads(r.read())
            if body.get("ok"):
                return body["result"]
            # 400-class errors (file too large, bad chat) are not retryable
            if body.get("error_code", 0) < 500:
                die(f"telegram {method}: {body.get('description')} (not retryable)")
            log(f"telegram {method}: {body.get('description')} — retry {attempt + 1}/{MAX_RETRY}")
        except urllib.error.HTTPError as e:
            # Telegram's 4xx responses carry a JSON description in the body
            try:
                detail = json.loads(e.read().decode(errors="replace") or "{}").get("description", "")
            except Exception:  # noqa: BLE001
                detail = ""
            if e.code < 500:
                die(f"telegram {method}: HTTP {e.code} {detail} (not retryable)")
            log(f"telegram {method}: HTTP {e.code} {detail} — retry {attempt + 1}/{MAX_RETRY}")
        except Exception as e:  # noqa: BLE001 — network layer, retry everything
            log(f"telegram {method}: {e} — retry {attempt + 1}/{MAX_RETRY}")
        time.sleep(2 ** attempt * 2)
    die(f"telegram {method}: exhausted {MAX_RETRY} retries")


def tg_upload_document(token: str, chat_id: int, path: Path, caption: str = "") -> dict:
    """Multipart sendDocument (the JSON body does not fit files)."""
    url = f"{API}/bot{token}/sendDocument"
    boundary = "----fidscriptbackupboundary"
    doc = path.read_bytes()
    fields = {
        "chat_id": str(chat_id),
        "disable_notification": "true",
        "caption": caption[:1024] or "",
    }
    parts = []
    for k, v in fields.items():
        parts.append(
            (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n")
            .encode()
        )
    parts.append(
        (f"--{boundary}\r\nContent-Disposition: form-data; name=\"document\"; "
         f"filename=\"{path.name}\"\r\nContent-Type: application/octet-stream\r\n\r\n")
        .encode()
    )
    # binary content, then the CRLF that closes it and the proper closing
    # delimiter — Telegram's parser 400s on a body that lacks `--boundary--`.
    body = b"".join(parts) + doc + f"\r\n--{boundary}--\r\n".encode()
    for attempt in range(MAX_RETRY):
        try:
            req = urllib.request.Request(
                url, data=body,
                headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
            )
            with urllib.request.urlopen(req, timeout=600) as r:
                out = json.loads(r.read())
            if out.get("ok"):
                return out["result"]
            if out.get("error_code", 0) < 500:
                die(f"sendDocument {path.name}: {out.get('description')} (not retryable)")
            log(f"sendDocument {path.name}: {out.get('description')} — retry {attempt + 1}/{MAX_RETRY}")
        except urllib.error.HTTPError as e:
            # 4xx: the body carries Telegram's description — surface it, don't blind-retry
            try:
                detail = e.read().decode(errors="replace")[:200]
            except Exception:  # noqa: BLE001
                detail = ""
            if e.code < 500:
                die(f"sendDocument {path.name}: HTTP {e.code} {detail} (not retryable)")
            log(f"sendDocument {path.name}: HTTP {e.code} {detail} — retry {attempt + 1}/{MAX_RETRY}")
        except Exception as e:  # noqa: BLE001 — network layer, retry everything
            log(f"sendDocument {path.name}: {e} — retry {attempt + 1}/{MAX_RETRY}")
        time.sleep(2 ** attempt * 2)
    die(f"sendDocument {path.name}: exhausted {MAX_RETRY} retries")


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def tme_link(chat_id: int, message_id: int) -> str:
    # private channels: https://t.me/c/<id without the 100 prefix>/<msg>
    pub = abs(chat_id) - 100_000_000_000 if abs(chat_id) > 100_000_000_000 else abs(chat_id)
    return f"https://t.me/c/{pub}/{message_id}"


def incident_notify(state: str, component: str, detail: str) -> None:
    """Failure path: hand off to the loopback incident receiver, which fans
    out to the email/webhook/whatsapp legs. A receiver outage must never
    mask the original failure."""
    try:
        payload = json.dumps({
            "state": state, "component": component, "timestamp": now_iso(),
            "incident_ref": "TG-BACKUP", "detail": detail[:300],
        }).encode()
        req = urllib.request.Request(
            INCIDENT_RECEIVER, data=payload,
            headers={"Content-Type": "application/json"}, method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as r:
            log(f"incident receiver: HTTP {r.status}")
    except Exception as e:  # noqa: BLE001
        log(f"incident receiver unreachable ({e}) — failure recorded in history only")


def bundle_manifest(bundle: Path) -> dict | None:
    """The bundle's inner manifest.json (platform-backup embeds one)."""
    try:
        import tarfile
        with tarfile.open(bundle, "r:gz") as t:
            inner = t.extractfile("manifest.json")
            if inner:
                return json.loads(inner.read())
    except Exception:  # noqa: BLE001 — bundles without an inner manifest are fine
        return None
    return None


def cmd_upload(bundle: Path) -> None:
    token, chat_id = load_telegram_cfg()
    if not bundle.exists():
        die(f"bundle not found: {bundle}")
    if bundle.stat().st_size > PART_SIZE_BYTES:
        pass  # splitting handles any size; nothing to pre-check

    # ── stage: split into independently verifiable parts ───────────────────
    MANIFESTS.mkdir(parents=True, exist_ok=True)
    PARTS_TMP.mkdir(parents=True, exist_ok=True)
    parts = []
    total = bundle.stat().st_size
    bundle_sha = sha256_file(bundle)
    ts = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    backup_id = f"FID-{ts}"
    with open(bundle, "rb") as src:
        i = 0
        while True:
            chunk = src.read(PART_SIZE_BYTES)
            if not chunk:
                break
            part = PARTS_TMP / f"{backup_id}.part{i:02d}"
            part.write_bytes(chunk)
            parts.append(part)
            i += 1
    part_meta = [
        {"index": n, "file": p.name, "bytes": p.stat().st_size, "sha256": sha256_file(p)}
        for n, p in enumerate(parts, start=1)
    ]
    n_parts = len(parts)

    log(f"{backup_id}: {total} bytes in {n_parts} part(s) — uploading to channel {chat_id}")
    t0 = time.time()

    # ── upload each part (idempotent: resume from the staged manifest) ────
    progress = MANIFESTS / f"{backup_id}.in-progress.json"
    done = {}
    if progress.exists():
        try:
            done = {int(k): v for k, v in json.loads(progress.read_text()).items()}
            log(f"resuming: {len(done)}/{n_parts} parts already up")
        except Exception:  # noqa: BLE001
            done = {}
    for meta in part_meta:
        i = meta["index"]
        if i in done:
            continue
        caption = (
            f"{backup_id} part {i}/{n_parts}\n"
            f"sha256:{meta['sha256'][:16]}… size:{meta['bytes']}\n"
            f"format:{FORMAT_VERSION}"
        )
        msg = tg_upload_document(token, chat_id, meta_file(meta), caption)
        doc = msg.get("document") or {}
        if doc.get("file_size", -1) != meta["bytes"]:
            die(f"part {i}: remote size {doc.get('file_size')} != local {meta['bytes']} — "
                "upload verification failed")
        entry = {
            "message_id": msg["message_id"],
            "file_id": doc.get("file_id"),
            "file_unique_id": doc.get("file_unique_id"),
            "bytes": meta["bytes"],
            "sha256": meta["sha256"],
            "link": tme_link(chat_id, msg["message_id"]),
            "uploaded_at": now_iso(),
        }
        done[i] = entry
        progress.write_text(json.dumps({str(k): v for k, v in done.items()}, indent=1))
        log(f"part {i}/{n_parts} up (msg {msg['message_id']}, verified size)")

    # ── round-trip verify: re-download the last part and check its sha ─────
    probe = max(done)
    last = tg_call(token, "getFile", file_id=done[probe]["file_id"])
    fp = last.get("file_path")
    if not fp:
        die(f"getFile for part {probe} returned no file_path (file > 20 MB?)")
    dl = CATALOG / f".verify-{backup_id}.bin"
    urllib.request.urlretrieve(f"{API}/file/bot{token}/{fp}", dl)
    if sha256_file(dl) != part_meta[probe - 1]["sha256"]:
        die("remote-verified part does not match — chunk corruption in transit")
    dl.unlink()
    log(f"remote verification: part {probe} re-downloaded, sha256 matches")

    # ── manifest document + structured channel message ─────────────────────
    inner = None
    if bundle.suffix == ".age":
        inner = None  # inner manifest sits inside the decrypted bundle; the
        # catalogue manifest below carries what restore needs
    manifest = {
        "backup_id": backup_id,
        "format": FORMAT_VERSION,
        "created_utc": now_iso(),
        "bundle_name": bundle.name,
        "bundle_bytes": total,
        "bundle_sha256": bundle_sha,
        "source": "platform-backup.sh (full-system, age-encrypted)",
        "encryption": "age (key held on the backup host; NOT stored with the data)",
        "chat_id": chat_id,
        "parts": [dict(m, **{k: done[m["index"]][k] for k in
                               ("message_id", "file_id", "file_unique_id", "link", "uploaded_at")})
                  for m in part_meta],
        "inner_manifest": inner,
        "restore": f"telegram-offsite-restore.py restore {backup_id}",
    }
    mf = MANIFESTS / f"{backup_id}.json"
    mf.write_text(json.dumps(manifest, indent=1))
    tg_upload_document(token, chat_id, mf, f"{backup_id} manifest — {n_parts} part(s)")
    progress.unlink(missing_ok=True)

    rows = bundle_inner_rowcounts(bundle)
    status_text = f"""FIDScript Automated Backup

Backup ID: {backup_id}
Type: Full System Backup
Status: SUCCESS
Timestamp: {now_iso()}
Backup Size: {total // (1024*1024)} MB encrypted
Integrity: VERIFIED (sha256 per part + remote re-download of part {probe})
Chunks: {n_parts}
Retention: permanent (no automatic remote deletion)
Databases: {', '.join(rows) if rows else 'see manifest'}

Restore: telegram-offsite-restore.py restore {backup_id}
Manifest: {mf.name}"""
    tg_call(token, "sendMessage", chat_id=chat_id, text=status_text[:4000])
    log(f"channel status message posted")

    # ── catalogue records ───────────────────────────────────────────────────
    record = {
        "ts": now_iso(), "backup_id": backup_id, "status": "SUCCESS",
        "bytes": total, "parts": n_parts, "bundle_sha256": bundle_sha,
        "manifest": mf.name, "remote_verified": True,
        "verified_part": probe, "duration_s": round(time.time() - t0, 1),
        "links": [done[i]["link"] for i in sorted(done)],
    }
    with open(HISTORY, "a") as f:
        f.write(json.dumps(record) + "\n")
    LAST_SUCCESS.write_text(json.dumps(record, indent=1))
    log(f"catalogued: {mf.name} — next: {HISTORY.name}, last-success marker written")


def meta_file(meta: dict) -> Path:
    return PARTS_TMP / meta["file"]


def bundle_inner_rowcounts(_bundle: Path) -> list[str]:
    """DB list line for the channel message — read from the source host's own
    last run marker when present; never from the encrypted bundle (decryption
    belongs to the restore side)."""
    p = CATALOG / "last-db-list.txt"
    return [l for l in p.read_text().splitlines()] if p.exists() else []


def cmd_verify(backup_id: str) -> None:
    """Full round-trip: re-download every part, check each sha256."""
    token, chat_id = load_telegram_cfg()
    mf = MANIFESTS / f"{backup_id}.json"
    manifest = json.loads(mf.read_text())
    for part in manifest["parts"]:
        f = tg_call(token, "getFile", file_id=part["file_id"])
        dl = CATALOG / f".v-{backup_id}-{part['index']}"
        urllib.request.urlretrieve(f"{API}/file/bot{token}/{f['file_path']}", dl)
        got = sha256_file(dl)
        ok = got == part["sha256"]
        log(f"part {part['index']}/{manifest['parts'][-1]['index']}: {'OK' if ok else 'MISMATCH'}")
        dl.unlink()
        if not ok:
            incident_notify("DOWN", "telegram-offsite-backup",
                           f"{backup_id} part {part['index']} sha256 mismatch on re-download")
            die(f"verification failed at part {part['index']}")
    log(f"{backup_id}: all {manifest['parts'][-1]['index']} parts verified round-trip")


def cmd_list(_argv: list[str]) -> None:
    if not HISTORY.exists():
        log("no runs yet")
        return
    for line in HISTORY.read_text().splitlines()[-20:]:
        r = json.loads(line)
        ident = r.get("backup_id") or r.get("bundle") or "-"
        extra = (r.get("error") or "")[:40]
        print(f"{r.get('ts', '-')}  {ident:<32} {r.get('status', '?'):<7} "
              f"{(r.get('bytes', 0) or 0) // (1024*1024):>4} MB  "
              f"parts={str(r.get('parts', '-')):>2}  "
              f"{r.get('duration_s', '-')}s  {extra}")


def cmd_notify_test(_argv: list[str]) -> None:
    incident_notify("DEGRADED", "telegram-offsite-backup", "manual notify-test — channel OK")
    log("failure-channel test posted to the incident receiver")


def main() -> None:
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(0)
    cmd = sys.argv[1]
    if cmd == "upload":
        if len(sys.argv) < 3:
            die("usage: telegram-offsite.py upload <bundle.age>")
        bundle = Path(sys.argv[2])
        CATALOG.mkdir(parents=True, exist_ok=True)
        with open(LOCK, "w") as lock_fh:
            fcntl.flock(lock_fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                cmd_upload(bundle)
            except BaseException as e:  # noqa: BLE001 — every failure is alert-worthy,
                import traceback
                log(traceback.format_exc())
                detail = str(e.args[0]) if isinstance(e, SystemExit) and e.args else str(e)
                with open(HISTORY, "a") as f:
                    f.write(json.dumps({
                        "ts": now_iso(), "status": "FAILED", "bundle": bundle.name,
                        "error": detail[:300],
                    }) + "\n")
                incident_notify("DOWN", "telegram-offsite-backup",
                                f"telegram offsite backup FAILED: {detail[:200]}")
                raise SystemExit(1)
    elif cmd == "verify":
        if len(sys.argv) < 3:
            die("usage: telegram-offsite.py verify <backup_id>")
        cmd_verify(sys.argv[2])
    elif cmd == "list":
        cmd_list(sys.argv[2:])
    elif cmd == "notify-test":
        cmd_notify_test(sys.argv[2:])
    else:
        die(f"unknown command: {cmd}")


if __name__ == "__main__":
    main()
