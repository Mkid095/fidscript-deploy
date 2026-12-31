#!/usr/bin/env python3
"""telegram-offsite-restore.py — pull an off-site backup back out of the
private FIDScript Telegram channel and hand it to the restore pipeline.

Restoration flow (the disaster-recovery path):
  1. read the catalogue manifest for the backup (local record — we never
     depend on Telegram message links alone; the manifest carries every
     part's file_id + sha256)
  2. re-download every part via the Bot API (getFile; parts are 18 MiB,
     under the 20 MB bot download ceiling)
  3. verify each part's sha256, reassemble the encrypted bundle, and
     verify the whole-bundle sha256
  4. age-decrypt with the independently-custodied backup key
  5. (optional) run the isolated restore drill: platform-restore.sh
     --scratch, which brings up throwaway services and checks row counts

Commands:
  restore <backup_id|latest> [--out DIR]      stop at the decrypted bundle
  restore <backup_id|latest> --scratch        …then run the scratch drill
  fetch   <backup_id|latest> --out DIR        steps 1–3 only (encrypted)
  keys                                      where the age key lives + how

Runs as root (age key + platform-restore access). Stdlib only.
"""

import hashlib
import json
import os
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

OPS = Path(os.environ.get("FIDSCRIPT_OPS", "/opt/fidscript-deploy/ops"))
CATALOG = Path(os.environ.get("TELEGRAM_BACKUP_CATALOG", str(OPS / "telegram-backups")))
MANIFESTS = CATALOG / "manifests"
RESTORE_OUT = CATALOG / "restored"
TELEGRAM_ENV = Path(os.environ.get("TELEGRAM_ENV_FILE",
                                   "/opt/fidscript-deploy/installer/ops/backup/telegram.env"))
AGE_KEY = os.environ.get("FIDSCRIPT_BACKUP_AGE_KEY", "/home/ken/.backup/age.key")
API = "https://api.telegram.org"
RESTORE_SH = "/opt/fidscript-deploy/installer/ops/backup/platform-restore.sh"

# --- networking: force IPv4 to Telegram (mirror of telegram-offsite.py) -----
# This host's IPv6 egress to Telegram's AAAA record is blackholed; the
# default resolver will pick it and hang every download for the full
# timeout. A records only, with a normal-resolution fallback.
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


def log(m: str) -> None:
    print(f"[tg-restore] {m}", flush=True)


def die(m: str) -> None:
    log(f"FAILED: {m}")
    sys.exit(1)


def load_telegram_cfg():
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    if TELEGRAM_ENV.exists():
        for line in TELEGRAM_ENV.read_text().splitlines():
            if line.startswith("TELEGRAM_BOT_TOKEN="):
                token = line.split("=", 1)[1].strip()
    if not token:
        die(f"no TELEGRAM_BOT_TOKEN in {TELEGRAM_ENV}")
    return token


def get_manifest(backup_id: str) -> dict:
    if backup_id == "latest":
        files = sorted(MANIFESTS.glob("*.json"))
        if not files:
            die(f"no manifests in {MANIFESTS} — nothing uploaded yet?")
        backup_id = files[-1].stem
        log(f"latest manifest: {backup_id}")
    mf = MANIFESTS / f"{backup_id}.json"
    if not mf.exists():
        die(f"no catalogue record for {backup_id} ({mf} missing)")
    return json.loads(mf.read_text())


def fetch(manifest: dict, out: Path) -> Path:
    """Steps 1–3: re-download + verify + reassemble the encrypted bundle."""
    token = load_telegram_cfg()
    out.mkdir(parents=True, exist_ok=True)
    bundle = out / f"{manifest['backup_id']}.age"
    h = hashlib.sha256()
    with open(bundle, "wb") as w:
        for part in manifest["parts"]:
            idx = part["index"]
            log(f"part {idx}/{manifest['parts'][-1]['index']}: getFile {part['file_id'][:24]}…")
            r = urllib.request.urlopen(
                f"{API}/bot{token}/getFile?file_id={urllib.parse.quote(part['file_id'], safe='')}",
                timeout=120,
            )
            body = json.loads(r.read())
            fp = (body.get("result") or {}).get("file_path")
            if not fp:
                die(f"part {idx}: no file_path (bot cannot download >20 MB files — check part size)")
            urlretrieve = urllib.request.urlretrieve(
                f"{API}/file/bot{token}/{fp}", out / f".part{idx:02d}")
            p = out / f".part{idx:02d}"
            part_sha = hashlib.sha256(p.read_bytes()).hexdigest()
            if part_sha != part["sha256"]:
                die(f"part {idx} sha256 MISMATCH — refusing to reassemble")
            with open(p, "rb") as src:
                for chunk in iter(lambda: src.read(1 << 20), b""):
                    w.write(chunk)
                    h.update(chunk)
            p.unlink()
    whole = h.hexdigest()
    if manifest.get("bundle_sha256") and whole != manifest["bundle_sha256"]:
        die(f"reassembled bundle sha256 {whole[:16]}… != catalogue {manifest['bundle_sha256'][:16]}…")
    log(f"bundle reconstructed: {bundle} ({bundle.stat().st_size} B, whole-sha OK)")
    return bundle


def decrypt(bundle: Path, out: Path) -> Path:
    if not Path(AGE_KEY).exists():
        die(f"age key missing at {AGE_KEY} — it is deliberately NOT stored with "
            "the backup; obtain it from key custody (see `keys`)")
    dest = out / bundle.name[:-4]
    r = subprocess.run(["age", "-d", "-i", AGE_KEY, "-o", str(dest), str(bundle)],
                       capture_output=True, text=True)
    if r.returncode != 0:
        die(f"age decryption failed: {r.stderr.strip()}")
    log(f"decrypted: {dest}")
    return dest


def cmd_keys(_argv: list[str]) -> None:
    log(f"age backup key: {AGE_KEY} (mode 600, custodied on the backup host — "
        "never inside any backup bundle or Telegram message)")
    log("key rotation: generate a new key pair (age-keygen -o new.key), export the "
        "public recipient, and re-encrypt historical bundles on restore; old "
        "bundles stay decryptable with their original key version")


def main() -> None:
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(0)
    cmd, args = sys.argv[1], sys.argv[2:]
    scratch = "--scratch" in args
    args = [a for a in args if a not in ("--scratch", "--out")]
    out_dir = RESTORE_OUT
    if "--out" in args:
        i = args.index("--out")
        out_dir = Path(args[i])
        del args[: i + 1]
    if not args:
        die("usage: telegram-offsite-restore.py restore <backup_id|latest> [--scratch] [--out DIR]")
    backup_id = args[0]
    manifest = get_manifest(backup_id)
    log(f"{backup_id}: {manifest['parts'][-1]['index']} part(s), "
        f"{manifest['bundle_bytes'] // (1024*1024)} MB encrypted, "
        f"created {manifest['created_utc']}")
    bundle = fetch(manifest, out_dir / "parts")
    if cmd == "fetch":
        log("fetch complete (still encrypted): " + str(bundle))
        return
    plain = decrypt(bundle, out_dir)
    if scratch:
        log("running the isolated scratch restore drill (throwaway services; production untouched)")
        r = subprocess.run(["bash", RESTORE_SH, "--scratch", str(plain)], text=True)
        sys.exit(r.returncode)
    log(f"done. Next step (isolated drill): {RESTORE_SH} --scratch {plain}")


if __name__ == "__main__":
    main()
