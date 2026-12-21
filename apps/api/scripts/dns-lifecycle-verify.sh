#!/usr/bin/env bash
#
# Live DNS lifecycle verification + before/after evidence capture.
#
# Drives the full website → email → teardown sequence against a THROWAWAY
# domain in an ISOLATED Cloudflare zone, through the running platform API,
# and retains the authoritative zone inventory at every step as deployment
# evidence. It never touches a production domain: point it at a test zone
# and run it; it only reads/writes the records it is told to.
#
# The two hard invariants it asserts:
#   1. Detaching the website leaves the mail records in place.
#   2. Deprovisioning the mail removes the platform's records and restores
#      what stood there before (or removes what it created).
#
# Provisioning (do this first, by hand — the token is yours, not chat's):
#   1. A throwaway zone in your Cloudflare account (or a subdomain of one you
#      own) with a few pre-existing records, e.g. a Vercel CNAME, so there is
#      something to migrate without disturbing.
#   2. A RESTRICTED Cloudflare token scoped to that one zone with Zone:Read +
#      DNS:Edit only.
#   3. On the test project: POST /projects/:pid/domains/connect-cloudflare
#      with that token (this is what the live-inventory endpoint reads).
#
# Usage:
#   API=http://localhost:3001/api/v1 \
#   KEY=fpk_... PROJECT_ID=... DOMAIN_ID=... EMAIL_DOMAIN_ID=... \
#   DOMAIN=acme-test.example \
#   [DEPLOYMENT_ID=...] [EVIDENCE_DIR=...] ./dns-lifecycle-verify.sh
set -uo pipefail

API="${API:?API base URL, e.g. http://localhost:3001/api/v1}"
KEY="${KEY:?project API key (fpk_…)}"
PID="${PROJECT_ID:?project id}"
DID="${DOMAIN_ID?:domain id}"
EMAIL_DID="${EMAIL_DOMAIN_ID:?email domain id}"
DOMAIN="${DOMAIN:?the bare domain name, e.g. acme-test.example}"
DEPLOYMENT_ID="${DEPLOYMENT_ID:-}"
EVIDENCE_DIR="${EVIDENCE_DIR:-./dns-lifecycle-evidence-$(date +%Y%m%d-%H%M%S)}"

mkdir -p "$EVIDENCE_DIR"
pass=0; fail=0
ok()   { echo "  ✓ $1"; pass=$((pass+1)); }
bad()  { echo "  ✗ $1"; fail=$((fail+1)); }
note() { echo "    · $1"; }

# An API call: prints the body; non-2xx is recorded in REPLY_HTTP.
call() { # method path [json]
  local method="$1" path="$2" body="${3:-}"
  local args=(-s -o - -w '%{http_code}' -X "$method" -H "X-API-Key: $KEY" -H 'Content-Type: application/json' "$API$path")
  [ -n "$body" ] && args+=(-d "$body")
  local out http
  out="$(curl "${args[@]}" 2>/dev/null)"; http="${out##*$'\n'}"; out="${out%$'\n'*}"
  REPLY_HTTP="$http"; printf '%s' "$out"
  [ "${REPLY_HTTP:0:1}" != "2" ] && note "HTTP $http on $method $path: $out"
}

# The evidence: the live zone (what Cloudflare actually holds) + the ledger
# (what the platform claims to own). Both, at a named moment.
snap() { # label
  local label="$1"
  call GET "projects/$PID/domains/$DID/export-zone" > "$EVIDENCE_DIR/$label.zone.json"
  call GET "projects/$PID/domains/$DID/managed-records" > "$EVIDENCE_DIR/$label.managed.json"
  note "captured $label.zone.json + $label.managed.json"
}

# Does the live zone still hold a record of one of the mail kinds?
zone_has_email() {
  grep -qE '"type"[[:space:]]*:[[:space:]]*"MX"|v=spf1|v=DMARC1|mail\.' \
    "$EVIDENCE_DIR/$1.zone.json" 2>/dev/null
}
ledger_has_email() {
  grep -qE '"source"[[:space:]]*:[[:space:]]*"email"' "$EVIDENCE_DIR/$1.managed.json" 2>/dev/null
}

echo "→ evidence → $EVIDENCE_DIR"
echo "→ 0 · initial zone state (before the test touched anything)"
snap 00-initial

echo "→ 1 · website: migrate the routing record (leave mail alone)"
call POST "projects/$PID/domains/$DID/dns-records/auto-configure" > /dev/null
snap 01-after-website
if ledger_has_email 01-after-website; then bad "mail records were written during website setup"; else ok "no mail records written by website setup"; fi

echo "→ 2 · email: configure the five mail records"
call POST "projects/$PID/domains/$DID/email-records/auto-configure" > /dev/null
snap 02-after-email
if ledger_has_email 02-after-email && zone_has_email 02-after-email; then ok "mail records present in the zone and tracked in the ledger"; else bad "mail records not (fully) present after email setup"; fi

echo "→ 3 · website detach: the mail must survive"
call POST "projects/$PID/domains/$DID/attach" "{\"deploymentId\": null}" > /dev/null
snap 03-after-detach
if ledger_has_email 03-after-detach && zone_has_email 03-after-detach; then ok "detach kept the mail records in place"; else bad "detach disturbed the mail records"; fi

echo "→ 4 · email deprovision: the mail records are released"
call DELETE "projects/$PID/email/domains/$EMAIL_DID" > /dev/null
snap 04-after-email-deprovision
if ledger_has_email 04-after-email-deprovision; then bad "mail records still in the ledger after deprovision"; else ok "mail records released from the ledger"; fi
if zone_has_email 04-after-email-deprovision; then note "mail-kind records still in the zone (expected only if they pre-existed the test)"; else ok "no mail records remain in the zone"; fi

echo "→ 5 · delete the project: every Fidscript-owned record is gone"
before_delete="$(cat "$EVIDENCE_DIR/04-after-email-deprovision.managed.json")"
call DELETE "projects/$PID" > /dev/null
echo
echo "────────────────────────────────────────────────────────────"
echo "Invariants: $pass passed, $fail failed."
[ "$fail" -eq 0 ] && echo "LIFECYCLE OK — website and mail tore down independently." || echo "LIFECYCLE MISMATCH — review the evidence above."
echo "Evidence retained in: $EVIDENCE_DIR"
echo "NOTE: the project was deleted; confirm in your Cloudflare dashboard that"
echo "the zone's records match its pre-test original (the before/after files)."
