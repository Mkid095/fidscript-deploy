#!/bin/sh
# The wildcard cert loop: keep *.PLATFORM_DOMAIN issued and renewed, and
# publish a Traefik-consumable fullchain + key to /published (a bind mount
# at the host's traefik/certs/wildcard/ — the websecure entrypoint's
# defaultCertificate).
#
# A fresh install has no cert yet, so the first pass does a `run`
# (first-time issuance); after that every pass is a `renew` with a 60-day
# margin. The branch is on whether a cert file already exists, because
# `lego renew` against an empty state exits 0 ("nothing to renew") and the
# || fallback would never fire.
set -u

DOMAIN="${PLATFORM_DOMAIN:-fidscript.com}"
EMAIL="${ACME_EMAIL:-admin@fidscript.com}"
# The Cloudflare token the DNS-01 challenge is published with. Absent
# (a host without the platform's own Cloudflare account) the loop logs and
# retries; the edge simply keeps serving whatever cert it already has.
if [ -n "${CF_DNS_API_TOKEN_FILE:-}" ] && [ -f "$CF_DNS_API_TOKEN_FILE" ]; then
  export CF_DNS_API_TOKEN="$(cat "$CF_DNS_API_TOKEN_FILE")"
fi

has_cert() {
  # lego lays certs down as _.DOMAIN.crt (leaf) + _.DOMAIN.issuer.crt.
  ls /certs/certificates/*.crt 2>/dev/null | grep -vq issuer
}

publish() {
  leaf=$(ls /certs/certificates/*.crt 2>/dev/null | grep -v issuer | head -1)
  key=$(ls /certs/certificates/*.key 2>/dev/null | head -1)
  [ -z "$leaf" ] || [ -z "$key" ] && return 0
  # lego's .crt is the complete chain: leaf + intermediate + root(s).
  # Publish it verbatim. (Publishing only leaf+intermediate breaks
  # verification on hosts whose trust store lacks the newest root —
  # Let's Encrypt's E1 line terminates at "Root YE", which old bundles
  # do not carry. The extra root cert costs a few hundred bytes.)
  cp "$leaf" /published/fullchain.pem.new
  cp "$key" /published/privkey.pem.new
  chmod 644 /published/fullchain.pem.new
  chmod 600 /published/privkey.pem.new
  # Traefik re-reads on file change; rename is atomic.
  mv /published/fullchain.pem.new /published/fullchain.pem
  mv /published/privkey.pem.new /published/privkey.pem
  echo "[acme-wildcard] published *.${DOMAIN} cert ($(grep -c 'BEGIN CERTIFICATE' /published/fullchain.pem) certs in chain)"
}

while :; do
  if [ -n "${CF_DNS_API_TOKEN:-}" ]; then
    if has_cert; then
      # Renew when within 60 days of expiry. A no-op (still fresh) is fine.
      lego --dns cloudflare -m "$EMAIL" --path /certs \
        -d "*.${DOMAIN}" -d "${DOMAIN}" --accept-tos renew --days 60 2>&1 || true
    else
      # First issuance (or the state was wiped and the account is gone).
      lego --dns cloudflare -m "$EMAIL" --path /certs \
        -d "*.${DOMAIN}" -d "${DOMAIN}" --accept-tos run 2>&1 || true
    fi
    has_cert && publish
  fi
  echo "[acme-wildcard] sleeping until next check"
  sleep 21600   # 6 hours — renew --days 60 leaves wide margin
done
