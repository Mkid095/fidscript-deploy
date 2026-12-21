'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import {
  CARD,
  DIVIDE,
  MONO,
  P,
  SUB,
  TITLE,
  BTN,
  BTN_GHOST,
  WARN_BOX,
  OK_BOX,
} from './email-design';
import type { EmailDomain, EmailStatus } from '@/lib/api/email';
import {
  removeBimiLogoAction,
  setDmarcPolicyAction,
  uploadBimiLogoAction,
} from '@/app/(project)/projects/[projectId]/email/actions';

const POLICIES = [
  {
    value: 'none',
    label: 'Monitor',
    blurb: 'Report only — nothing is held back.',
  },
  {
    value: 'quarantine',
    label: 'Quarantine',
    blurb: 'Failures go to the spam folder, not the inbox.',
  },
  {
    value: 'reject',
    label: 'Reject',
    blurb: 'Failures are turned away outright.',
  },
] as const;

/**
 * The organisation's identity on mail.
 *
 * The brand, not the person: the DMARC level the zone enforces, and the
 * logo the inboxes that show one point at (the `_bimi` record). It is
 * deliberately the other half of the avatar story — a mailbox's own photo
 * stays with its mailbox; this is the domain's face.
 */
export function EmailBrandCard({
  status,
  domains,
  projectId,
}: {
  status: EmailStatus | null;
  domains: EmailDomain[];
  projectId: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);

  const domain = domains[0];
  const logoUrl = domain?.bimiLogoUrl ?? status?.bimi.logoUrl ?? null;
  const policy = status?.dmarc.policy ?? domain?.dmarcPolicy ?? 'quarantine';

  const run = (fn: () => Promise<void>, done: string | null) => {
    setNote(null);
    setError(null);
    startTransition(async () => {
      await fn();
      if (done) setNote(done);
      await router.refresh();
    });
  };

  const setPolicy = (value: (typeof POLICIES)[number]['value']) => {
    if (!domain) return;
    void run(async () => {
      const result = await setDmarcPolicyAction(projectId, domain.id, value);
      if (result.error) setError(result.error);
    }, 'The DMARC record was re-published.');
  };

  const onLogoFile = async (file: File | null) => {
    if (!domain || !file) return;
    // The same contract the platform enforces at the door: SVG is the
    // BIMI-spec format (32 KB), PNG / JPEG the raster marks (128 KB).
    const svg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
    const raster =
      file.type === 'image/png' ||
      file.type === 'image/jpeg' ||
      /\.(png|jpe?g)$/i.test(file.name);
    if (!svg && !raster) {
      setError('The logo must be an SVG, PNG, or JPEG image.');
      return;
    }
    const maxBytes = svg ? 32 * 1024 : 128 * 1024;
    if (file.size === 0) {
      setError('Choose a logo file first — nothing was selected.');
      return;
    }
    if (file.size > maxBytes) {
      setError(
        `The logo must be ${Math.round(maxBytes / 1024)} KB or less${svg ? ' (SVG is the BIMI-spec format)' : ''}.`,
      );
      return;
    }
    setLogoBusy(true);
    setError(null);
    setNote(null);
    try {
      const result = await uploadBimiLogoAction(projectId, domain.id, file);
      if (result.error) setError(result.error);
      else setNote('The logo is live; the _bimi record points at it.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The logo could not be uploaded.');
    } finally {
      setLogoBusy(false);
    }
    await router.refresh();
  };

  const removeLogo = () => {
    if (!domain) return;
    void run(async () => {
      const result = await removeBimiLogoAction(projectId, domain.id);
      if (result.error) setError(result.error);
    }, 'The logo and its record were removed.');
  };

  return (
    <section className={`${CARD} ${P}`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className={TITLE}>Email Brand Identity</h2>
          <p className={`mt-0.5 ${SUB}`}>
            {domain?.domain ?? 'The domain'} — the organisation&rsquo;s face,
            separate from any mailbox&rsquo;s.
          </p>
        </div>
        <span className={`text-xs font-medium ${SUB}`}>
          {status?.bimi.inZone ? 'Logo in the zone' : 'Domain identity'}
        </span>
      </div>

      {status === null || domain === null ? (
        <p className={`mt-4 ${SUB}`}>
          The brand is set on the mail domain, once one is there.
        </p>
      ) : (
        <>
          <div className={`mt-4 ${DIVIDE} text-xs`}>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <span className={SUB}>SPF authentication</span>
              <span
                className={`${MONO} font-medium ${
                  status.spf.verified
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {status.spf.verified ? 'Verified' : 'Pending'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <span className={SUB}>DKIM authentication</span>
              <span
                className={`${MONO} font-medium ${
                  status.dkim.verified
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {status.dkim.verified ? 'Verified' : 'Pending'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <span className={SUB}>DMARC enforcement</span>
              <span
                className={`${MONO} font-medium ${
                  status.dmarc.verified
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {status.dmarc.verified ? 'Verified' : 'Pending'} · p={policy}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <span className={SUB}>BIMI</span>
              <span
                className={`${MONO} font-medium ${
                  status.bimi.configured
                    ? status.bimi.inZone
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                    : 'text-zinc-500 dark:text-zinc-400'
                }`}
              >
                {status.bimi.configured
                  ? status.bimi.inZone
                    ? 'Published'
                    : 'Record pending'
                  : 'Not configured'}
              </span>
            </div>
          </div>

          {/* DMARC policy: what happens to mail that fails authentication. */}
          <div className="mt-4">
            <p className={`mb-2 ${SUB}`}>DMARC policy</p>
            <div className="flex flex-wrap gap-2">
              {POLICIES.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  disabled={pending}
                  onClick={() => setPolicy(option.value)}
                  className={
                    option.value === policy
                      ? `${BTN} bg-orange-500 text-white hover:bg-orange-600`
                      : `${BTN} ${BTN_GHOST}`
                  }
                  title={option.blurb}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className={`mt-2 ${SUB}`}>
              {POLICIES.find((option) => option.value === policy)?.blurb}
            </p>
          </div>

          {/* The logo: the brand mark, or its absence. */}
          <div className="mt-4 rounded-md border border-zinc-200 dark:border-zinc-800 p-3">
            <div className="flex items-center gap-3">
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt="Brand logo"
                  className="h-10 w-10 shrink-0 rounded-full bg-white object-contain p-1"
                />
              ) : (
                <span
                  className="flex h-10 w-10 items-center justify-center rounded-full border border-dashed border-zinc-300 dark:border-zinc-700"
                >
                  <span className={`text-xs ${SUB}`}>SVG</span>
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  Brand logo
                </p>
                <p className={`truncate ${SUB}`}>
                  {logoUrl ??
                    'No logo yet — square SVG (32 KB), PNG or JPEG (128 KB).'}
                </p>
              </div>
              <input
                type="file"
                accept="image/svg+xml,.svg,image/png,.png,image/jpeg,.jpg,.jpeg"
                disabled={logoBusy}
                onChange={(event) => {
                  void onLogoFile(event.target.files?.[0] ?? null);
                  event.target.value = '';
                }}
                className="text-xs text-zinc-500 dark:text-zinc-400"
              />
              {logoUrl ? (
                <button
                  type="button"
                  onClick={removeLogo}
                  disabled={pending}
                  className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
                >
                  Remove
                </button>
              ) : null}
            </div>
          </div>

          {note ? (
            <p className={`mt-3 ${OK_BOX} font-medium text-emerald-600 dark:text-emerald-400`}>
              {note}
            </p>
          ) : null}
          {error ? (
            <p className={`mt-3 ${WARN_BOX} text-rose-600 dark:text-rose-400`}>{error}</p>
          ) : null}

          <div className={`mt-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3`}>
            <p className={`text-xs ${SUB}`}>
              Inboxes that show a logo (Gmail included) require a Verified Mark
              Certificate behind it — without one, the record is live for the
              clients that accept it directly. The mark is a purchased
              add-on; the record is already in place for it.
            </p>
          </div>
        </>
      )}
    </section>
  );
}
