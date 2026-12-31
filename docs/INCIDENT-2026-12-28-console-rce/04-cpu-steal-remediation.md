# CPU Steal (67–77%) — Remediation Plan

Hypervisor "steal" measured 34–36% (last night) → 61–83% (today), guest idle
near 0–7% most of the day. The VPS is overcommitted; the guest gets ~¼ of its
nominal 2 cores. This is the root cause of the chronic platform slowness and
of the API boot/restart flapping (each boot takes 5+ min under starvation).

## Evidence (capture continuously)

- `sar -u` (sysstat, 10-min samples) → `/var/log/sysstat/sa*`
- `/tmp/host-monitor.log` (steal + load + api health + scanner re-push, 5-min)
- Correlate: steal% vs load vs API `/health` latency in the same window

## Actions

1. **Provider escalation:** report sustained >50% steal with the sar/monitor
   data + timestamps; request investigation of host-node contention and
   migration to a less-contended hypervisor.
2. **Migration fallback:** prepare an alternative VPS (dedicated/less
   oversubscribed, ≥4 vCPU) so the platform stops depending on a
   contended 2-core box.
3. **Do not** keep optimizing app code to compensate — the host is the
   binding constraint.

## Owner / status

- Provider escalation: **OPEN** (user to send)
- VPS migration decision: **OPEN**
- Ongoing measurement: **ACTIVE** (host-monitor + sysstat)
