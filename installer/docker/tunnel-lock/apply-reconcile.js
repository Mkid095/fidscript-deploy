#!/usr/bin/env node
/**
 * apply-reconcile.js — the SINGLE authoritative Cloudflare Tunnel ingress
 * reconciler (P3 contract, 2026-12-29).
 *
 * Every ingress write goes through this script, under the shared kernel
 * lock, so the API service and the host resync timer can never interleave
 * their read-modify-write cycles:
 *
 *   flock -x -w <seconds> ingress.lock node apply-reconcile.js --writer <api|timer>
 *
 * Inputs (this directory):
 *   tunnel.json          { account, tunnel } — non-secret ids
 *   desired-<writer>.json  { writer, ts, entries: [{hostname, service}], removed: [hostname] }
 *                            written atomically (tmp+rename) by each writer BEFORE it
 *                            invokes us. A missing/failed writer simply leaves its
 *                            previous desired file in place (last-known-desired).
 *   dry-run.flag         presence = compute + log only, no Cloudflare writes
 * Outputs:
 *   applied.json         { writer, ts, ok, cfVersion, entries, noChange?, error? }
 *                          written atomically — operational telemetry only; the
 *                          database provisioning table remains the source of truth.
 *
 * Merge semantics: live config is read whole; unrelated entries are preserved
 * EXACTLY (finding 7); our entries replace or add; `removed` hostnames are
 * dropped from preservation and from every desired set; specific hosts stay
 * before wildcards, default 404 last. The PUT rewrites the whole config
 * object with only `ingress` changed, then a re-read confirms.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = __dirname;

const writer = process.argv.includes('--writer')
  ? process.argv[process.argv.indexOf('--writer') + 1]
  : 'unknown';

function jread(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
function atomicWrite(file, obj) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

async function main() {
  const tun = jread(path.join(DIR, 'tunnel.json'));
  if (!tun || !tun.account || !tun.tunnel) throw new Error('tunnel.json missing/invalid');
  const tokenFile = process.env.CF_API_TOKEN_FILE
    || '/opt/fidscript-deploy/installer/docker/secrets/cf_api_token';
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  const dry = fs.existsSync(path.join(DIR, 'dry-run.flag'));
  const BASE = `https://api.cloudflare.com/client/v4/accounts/${tun.account}/cfd_tunnel/${tun.tunnel}/configurations`;
  const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Desired state: union of every writer's latest desired file.
  const desiredFiles = fs.readdirSync(DIR)
    .filter((f) => f.startsWith('desired-') && f.endsWith('.json'))
    .map((f) => jread(path.join(DIR, f)))
    .filter(Boolean);
  const entries = new Map();
  const removed = new Set();
  for (const d of desiredFiles) {
    for (const h of d.removed || []) removed.add(h);
    for (const e of d.entries || []) {
      if (e && e.hostname && !removed.has(e.hostname)) entries.set(e.hostname, e.service);
    }
  }

  const liveRes = await (await fetch(BASE, { headers: H })).json();
  if (!liveRes.success) throw new Error(`CF read failed: ${JSON.stringify(liveRes.errors || liveRes)}`);
  const liveConfig = liveRes.result.config;
  const cur = Array.isArray(liveConfig.ingress) ? liveConfig.ingress : [];

  // Preserve live entries we do not own (and were not removed); replace/add
  // our entries; then re-impose the emission order. Each hostname is emitted
  // EXACTLY ONCE: the desired set wins in place, and only hostnames absent
  // from the live config are appended. (The pre-fix version appended every
  // desired entry after the preserved loop, doubling live+desired hosts on
  // every publish and ballooning the ingress array.)
  const merged = [];
  const emitted = new Set();
  for (const e of cur) {
    const h = e.hostname || '';
    if (h && removed.has(h)) continue;
    if (h && entries.has(h)) {
      merged.push({ hostname: h, service: entries.get(h) });
      emitted.add(h);
    } else {
      merged.push(e);
      if (h) emitted.add(h);
    }
  }
  for (const [h, s] of entries) {
    if (!emitted.has(h)) merged.push({ hostname: h, service: s });
  }
  const specifics = merged.filter((e) => e.hostname && !e.hostname.startsWith('*'));
  const wildcards = merged.filter((e) => e.hostname && e.hostname.startsWith('*'));
  const defaults = merged.filter((e) => !e.hostname);
  const next = [...specifics, ...wildcards, ...defaults];

  // Semantic comparison: Cloudflare may normalize/reorder, so compare as a
  // hostname→service map (plus the default), not a byte-exact array.
  const canonical = (list) => {
    const m = new Map();
    for (const e of list) m.set(e.hostname || '<default>', e.service);
    return JSON.stringify([...m.entries()].sort(([a], [b]) =>
      a === '<default>' ? 1 : b === '<default>' ? -1 : a < b ? -1 : a > b ? 1 : 0));
  };
  if (canonical(next) === canonical(cur)) {
    atomicWrite(path.join(DIR, 'applied.json'), {
      writer, ts: new Date().toISOString(), ok: true, noChange: true,
      cfVersion: liveRes.result.version, entries: next.length,
    });
    console.log(`[apply-reconcile:${writer}] no change (${next.length} entries, v${liveRes.result.version})`);
    return;
  }

  if (dry) {
    console.log(`[apply-reconcile:${writer}] DRY RUN — would publish ${next.length} entries:`);
    for (const e of next) console.log(`   ${e.hostname || '<default>'} -> ${e.service}`);
    atomicWrite(path.join(DIR, 'applied.json'), {
      writer, ts: new Date().toISOString(), ok: true, dryRun: true, entries: next.length,
    });
    return;
  }

  // Finding 7: rewrite the WHOLE config object; only `ingress` changes.
  const putRes = await (await fetch(BASE, {
    method: 'PUT', headers: H,
    body: JSON.stringify({ config: { ...liveConfig, ingress: next } }),
  })).json();
  if (!putRes.success) throw new Error(`CF PUT failed: ${JSON.stringify(putRes.errors || putRes)}`);

  // Confirm before claiming success. Compare SEMANTICALLY (hostname→service
  // map, order-insensitive): Cloudflare may reorder or normalize the ingress
  // array, so a byte-exact string compare false-positives a mismatch.
  const conf = await (await fetch(BASE, { headers: H })).json();
  const ok = conf.success &&
    canonical(Array.isArray(conf.result.config.ingress) ? conf.result.config.ingress : []) ===
    canonical(next);
  atomicWrite(path.join(DIR, 'applied.json'), {
    writer, ts: new Date().toISOString(), ok,
    cfVersion: putRes.result && putRes.result.version, entries: next.length,
  });
  if (!ok) throw new Error('post-PUT confirmation mismatch');
  console.log(`[apply-reconcile:${writer}] published v${putRes.result.version} (${next.length} entries)`);
}

main().catch((err) => {
  atomicWrite(path.join(DIR, 'applied.json'), {
    writer, ts: new Date().toISOString(), ok: false, error: String(err.message || err),
  });
  console.error(`[apply-reconcile:${writer}] FAILED: ${err.message || err}`);
  process.exit(1);
});
