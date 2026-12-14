import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/require';
import { audit } from '@/lib/auth/session';
import { db } from '@/lib/db';

/**
 * Outbound usage, admin-only.
 *
 *   GET    /api/admin/usage — the send counters and the suppression list:
 *                            what went out, what was refused, and the
 *                            addresses the platform never sends to again.
 *   DELETE /api/admin/usage — clear one suppression ({ "address": "…" }),
 *                            recorded in the audit trail.
 *
 * The numbers are the application's own counters at the submission proxy —
 * the hourly sent/rejected the rate limits are enforced against — so they
 * are observed, not predicted: a quiet day is really quiet.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** "YYYY-MM-DDTHH" for the hour containing the date. */
function hourLabel(d: Date): string {
  return d.toISOString().slice(0, 13);
}

export async function GET(request: Request) {
  const context = await requireAdmin(request);
  if (!context) {
    return NextResponse.json({ error: 'Admin sign-in required.' }, { status: 401 });
  }

  const now = new Date();
  const day30 = hourLabel(new Date(now.getTime() - 29 * DAY_MS));

  const [rows, suppressed] = await Promise.all([
    db.sendStat.findMany({ where: { bucket: { gte: day30 } } }),
    db.suppressedAddress.findMany({ orderBy: { recordedAt: 'desc' } }),
  ]);

  // The 24 hourly buckets, zero-filled: an hour with no sends is a zero,
  // not a hole in the chart.
  const hourly: Array<{ bucket: string; sent: number; rejected: number }> = [];
  const seen = new Map(rows.map((r) => [r.bucket, r] as const));
  for (let i = 23; i >= 0; i--) {
    const label = hourLabel(new Date(now.getTime() - i * HOUR_MS));
    const row = seen.get(label);
    hourly.push({
      bucket: label,
      sent: row?.sent ?? 0,
      rejected: row?.rejected ?? 0,
    });
  }

  // The 30 daily buckets, aggregated from the hourly rows (already
  // bounded to the window by the query above).
  const byDay = new Map<string, { sent: number; rejected: number }>();
  for (const row of rows) {
    const day = row.bucket.slice(0, 10);
    const acc = byDay.get(day) ?? { sent: 0, rejected: 0 };
    acc.sent += row.sent;
    acc.rejected += row.rejected;
    byDay.set(day, acc);
  }
  const daily = [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-30)
    .map(([day, counts]) => ({ day, ...counts }));

  // Thirty-day totals and the busiest mailboxes, for the "who" half of
  // the usage story.
  const totals = { sent: 0, rejected: 0 };
  const byMailbox = new Map<string, { sent: number; rejected: number }>();
  for (const row of rows) {
    totals.sent += row.sent;
    totals.rejected += row.rejected;
    const acc = byMailbox.get(row.mailbox) ?? { sent: 0, rejected: 0 };
    acc.sent += row.sent;
    acc.rejected += row.rejected;
    byMailbox.set(row.mailbox, acc);
  }
  const topMailboxes = [...byMailbox.entries()]
    .map(([mailbox, counts]) => ({ mailbox, ...counts }))
    .sort((a, b) => b.sent - a.sent)
    .slice(0, 5);

  return NextResponse.json({
    windowDays: 30,
    totals,
    hourly,
    daily,
    topMailboxes,
    suppressed: suppressed.map((s) => ({
      address: s.address,
      reason: s.reason,
      note: s.note,
      untilAt: s.untilAt?.toISOString() ?? null,
      recordedAt: s.recordedAt.toISOString(),
    })),
  });
}

export async function DELETE(request: Request) {
  const context = await requireAdmin(request);
  if (!context) {
    return NextResponse.json({ error: 'Admin sign-in required.' }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'A JSON form is expected.' }, { status: 400 });
  }
  const address = String(body.address ?? '').trim().toLowerCase();
  if (!address) {
    return NextResponse.json({ error: 'The address to clear, please.' }, { status: 400 });
  }
  const existing = await db.suppressedAddress.findUnique({ where: { address } });
  if (!existing) {
    return NextResponse.json({ error: 'That address is not on the suppression list.' }, { status: 404 });
  }
  await db.suppressedAddress.delete({ where: { address } });
  await audit(
    context.session.email,
    'admin.suppression.clear',
    { address, reason: existing.reason },
    request.headers.get('x-forwarded-for') ?? '',
  );
  return NextResponse.json({ ok: true });
}
