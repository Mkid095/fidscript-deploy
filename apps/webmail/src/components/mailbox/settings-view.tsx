'use client';

import { useEffect, useRef, useState } from 'react';

import {
  avatarUrlFor,
  deleteAvatar,
  getMailClients,
  getSettings,
  hasAvatar,
  listFilterRules,
  listMailboxes,
  saveFilterRules,
  uploadAvatar,
  FilterRuleAction,
  FilterRuleMatchKey,
  MailClientConfig,
  SettingsShape,
} from '@/lib/mailbox/api';
import { getInitials } from '@/lib/mailbox/format';
import type { Mailbox } from '@/lib/mailbox/types';
import {
  Plane,
  Filter,
  MonitorSmartphone,
  Check,
  Save,
  Plus,
  Trash2,
  Copy,
  Sun,
  Moon,
  KeyRound,
  ChevronDown,
  UserRound,
  Camera,
} from 'lucide-react';

interface SettingsViewProps {
  email: string;
}

type Tab = 'profile' | 'auto-reply' | 'filters' | 'clients';

const tabs: Array<{ value: Tab; label: string; icon: typeof Plane }> = [
  { value: 'profile', label: 'Profile', icon: UserRound },
  { value: 'auto-reply', label: 'Auto-reply', icon: Plane },
  { value: 'filters', label: 'Filters & Forwarding', icon: Filter },
  { value: 'clients', label: 'Mail Clients', icon: MonitorSmartphone },
];

/** A rule as it lives in the form, before it is written down. */
interface RuleDraft {
  key: string;
  matchKey: FilterRuleMatchKey;
  matchValue: string;
  action: FilterRuleAction;
  target: string;
}

const ruleMatchLabels: Record<FilterRuleMatchKey, string> = {
  from: 'If the sender contains',
  subject: 'If the subject contains',
};

const ruleActionLabels: Record<FilterRuleAction, string> = {
  move: 'Move to folder',
  forward: 'Forward to address',
  junk: 'Mark as spam',
};

// ── The picture in the signature ──────────────────────────────────────
// The signature carries the picture between two marked comments, so the
// toggle can put it in and out without touching the rest of the words.
// Its source is the picture's public URL — stable per address, so it
// keeps working while the picture itself is replaced.

const AVATAR_OPEN = '<!-- fidscript:avatar -->';
const AVATAR_CLOSE = '<!-- /fidscript:avatar -->';

function avatarBlock(url: string): string {
  return `${AVATAR_OPEN}\n<p style="margin:0 0 10px 0;"><img src="${url}" width="48" height="48" alt="" style="width:48px;height:48px;border-radius:50%;display:inline-block;vertical-align:middle;"></p>\n${AVATAR_CLOSE}`;
}

function withoutAvatarBlock(html: string): string {
  const pattern = new RegExp(
    `[ \\t]*${AVATAR_OPEN}[\\s\\S]*?${AVATAR_CLOSE}[ \\t]*`,
  );
  return html.replace(pattern, '').trim();
}

function withAvatarBlock(html: string, url: string): string {
  return `${avatarBlock(url)}\n${withoutAvatarBlock(html)}`.trim();
}

/**
 * The account's settings, in-app and in the design's language.
 *
 * Auto-reply and the sieve the filters compile to are Stalwart's, written
 * through the settings and filter-rules endpoints. The mail-client card is
 * plain configuration this server publishes. The theme switch lives in the
 * top bar, not here; the signature lives with the templates.
 */
export function SettingsView({ email }: SettingsViewProps) {
  const [tab, setTab] = useState<Tab>('profile');
  const [data, setData] = useState<SettingsShape | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // ── Profile (the picture) ───────────────────────────────────────
  const [hasPicture, setHasPicture] = useState(false);
  const [inSignature, setInSignature] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // The picture's public source, while it is on file.
  const pictureSrc = avatarUrlFor(email);

  useEffect(() => {
    let cancelled = false;
    hasAvatar()
      .then((present) => {
        if (!cancelled) setHasPicture(present);
      })
      .catch(() => {
        /* no picture yet — the card shows the monogram */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    getSettings()
      .then((shape) => {
        if (cancelled) return;
        setData(shape);
        // Whether the picture already rides in the signature.
        setInSignature((shape.identities[0]?.signatureHtml ?? '').includes(AVATAR_OPEN));
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Settings could not be loaded.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function post(payload: Record<string, unknown>) {
    setNotice('');
    setError(null);
    setBusy(true);
    try {
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? 'That did not save.');
      });
      setNotice('Saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save.');
    } finally {
      setBusy(false);
    }
  }

  // Put the picture into — or out of — the signature. The block is marked,
  // so the words you wrote around it are kept as they are.
  async function syncSignatureAvatar(url: string | null) {
    const identity = data?.identities[0];
    if (!identity) return;
    const next = url
      ? withAvatarBlock(identity.signatureHtml ?? '', url)
      : withoutAvatarBlock(identity.signatureHtml ?? '');
    await post({ op: 'identity', id: identity.id, signatureHtml: next });
    setData((prev) =>
      prev
        ? {
            ...prev,
            identities: prev.identities.map((row) =>
              row.id === identity.id ? { ...row, signatureHtml: next } : row,
            ),
          }
        : prev,
    );
  }

  async function uploadPicture(file: File) {
    setAvatarBusy(true);
    setError(null);
    setNotice('');
    try {
      await uploadAvatar(file);
      setHasPicture(true);
      if (inSignature) await syncSignatureAvatar(pictureSrc);
      setNotice('Photo saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photo did not save.');
    } finally {
      setAvatarBusy(false);
    }
  }

  async function toggleInSignature(next: boolean) {
    setInSignature(next);
    if (next && hasPicture) {
      await syncSignatureAvatar(pictureSrc);
    } else {
      await syncSignatureAvatar(null);
    }
  }

  async function removePicture() {
    setAvatarBusy(true);
    setError(null);
    setNotice('');
    try {
      await deleteAvatar();
      const wasInSignature = inSignature;
      setHasPicture(false);
      if (wasInSignature) {
        setInSignature(false);
        await syncSignatureAvatar(null);
      }
      setNotice('Photo removed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photo did not remove.');
    } finally {
      setAvatarBusy(false);
    }
  }

  // ── Auto-reply ──────────────────────────────────────────────────────
  const vacation = data?.vacation ?? null;

  // ── Filters & forwarding ────────────────────────────────────────────
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [filtersActive, setFiltersActive] = useState(false);
  const [folders, setFolders] = useState<Mailbox[]>([]);
  const [generated, setGenerated] = useState<string>('');
  const [showSieve, setShowSieve] = useState(false);
  const [saving, setSaving] = useState(false);
  const [filterNotice, setFilterNotice] = useState('');
  const [filterError, setFilterError] = useState<string | null>(null);
  const ruleCounter = useRef(0);

  useEffect(() => {
    if (!data) return; // wait for the settings load; it carries the active flag
    let cancelled = false;
    (async () => {
      const [ruleList, mailboxList] = await Promise.all([
        listFilterRules().catch(() => ({ rules: [] })),
        listMailboxes().catch(() => ({ mailboxes: [] })),
      ]);
      if (cancelled) return;
      setRules(
        ruleList.rules.map((r) => ({
          key: r.id ?? `draft-${ruleCounter.current++}`,
          matchKey: r.matchKey,
          matchValue: r.matchValue,
          action: r.action,
          target: r.target,
        })),
      );
      setFolders(mailboxList.mailboxes.filter((m) => m.role !== 'sent' && m.role !== 'drafts'));
      setFiltersActive(Boolean(data.filters?.active));
      setRulesLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [data]);

  function addRule() {
    const fallback = folders.find((f) => f.role === 'all' || f.role === 'cur' || f.role === null);
    setRules((prev) => [
      ...prev,
      {
        key: `draft-${ruleCounter.current++}`,
        matchKey: 'from',
        matchValue: '',
        action: 'move',
        target: fallback?.id ?? '',
      },
    ]);
    setFilterNotice('');
  }

  function patchRule(key: string, patch: Partial<RuleDraft>) {
    setRules((prev) => prev.map((rule) => (rule.key === key ? { ...rule, ...patch } : rule)));
    setFilterNotice('');
  }

  function removeRule(key: string) {
    setRules((prev) => prev.filter((rule) => rule.key !== key));
    setFilterNotice('');
  }

  async function saveFilters() {
    setSaving(true);
    setFilterError(null);
    setFilterNotice('');
    try {
      const res = await saveFilterRules(
        rules.map(({ matchKey, matchValue, action, target }) => ({
          matchKey,
          matchValue: matchValue.trim(),
          action,
          target: action === 'junk' ? '' : target,
        })),
        filtersActive,
      );
      setGenerated(res.script);
      setFilterNotice(
        `${res.active ? 'Filters active' : 'Filters saved (inactive)'}, ${rules.length} rule${rules.length === 1 ? '' : 's'}.`,
      );
    } catch (err) {
      setFilterError(err instanceof Error ? err.message : 'The rules did not save.');
    } finally {
      setSaving(false);
    }
  }

  // ── Mail clients ────────────────────────────────────────────────────
  const [clients, setClients] = useState<MailClientConfig | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getMailClients()
      .then((config) => {
        if (!cancelled) setClients(config);
      })
      .catch(() => {
        /* the card shows nothing until the server answers */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function copyField(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied((prev) => (prev === label ? null : prev)), 1500);
    } catch {
      /* clipboard refused — the value stays selectable */
    }
  }

  const vacationEndDate = vacation?.endDate ?? null;

  function clientRow(
    label: string,
    value: string,
    copyable: boolean,
    note?: string,
  ) {
    const id = `${label}:${value}`;
    return (
      <div key={id} className="flex items-center justify-between gap-3 py-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
            {label}
          </p>
          <p className="truncate font-mono text-xs text-ink">
            {value}
            {note && <span className="ml-2 font-sans text-[11px] text-ink-faint">{note}</span>}
          </p>
        </div>
        {copyable && (
          <button
            type="button"
            onClick={() => void copyField(label, value)}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-ink-muted hover:bg-surface-subtle hover:text-ink dark:text-ink-faint dark:hover:bg-surface-subtle dark:hover:text-ink"
          >
            {copied === label ? (
              <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {copied === label ? 'Copied' : 'Copy'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="scroll-area h-full overflow-y-auto bg-surface-app">
      <div className="mx-auto max-w-3xl space-y-6 p-5 sm:p-8">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
            Settings
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{email}</p>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 rounded-lg bg-surface-subtle p-1 dark:bg-surface-subtle">
          {tabs.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => {
                  setTab(t.value);
                  setNotice('');
                }}
                className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                  tab === t.value
                    ? 'bg-surface-primary text-accent shadow-xs dark:bg-surface-primary dark:text-accent'
                    : 'text-ink-muted hover:text-ink dark:text-ink-faint dark:hover:text-ink'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.label}</span>
                <span className="sm:hidden">{t.label.split(' ')[0]}</span>
              </button>
            );
          })}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-danger/30 bg-bad-subtle px-3.5 py-2.5 text-xs font-medium text-bad dark:border-danger/30 dark:bg-bad-subtle dark:text-bad"
          >
            {error}
          </div>
        )}

        {/* ── Profile ─────────────────────────────────────────────── */}
        {tab === 'profile' && (
          <section className="space-y-4 rounded-xl border border-hairline bg-surface-primary p-5 dark:border-hairline dark:bg-surface-primary">
            <div>
              <h2 className="font-display text-sm font-semibold text-ink">
                Profile photo
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                Your photo stands in for the letters of your name — here in
                the webmail, and, when switched on, inside your email
                signature, so it travels with every message you send. The
                little circle a recipient's inbox shows next to your name
                belongs to their address book; this is how close a sender
                can get to it.
              </p>
            </div>

            <div className="flex items-center gap-4">
              {hasPicture ? (
                <img
                  src={pictureSrc}
                  alt=""
                  className="h-20 w-20 rounded-full border border-hairline object-cover dark:border-hairline"
                />
              ) : (
                <span className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface-subtle font-display text-xl font-bold text-ink-muted dark:border-hairline dark:bg-surface-subtle dark:text-ink-muted">
                  {getInitials(email.split('@')[0])}
                </span>
              )}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={avatarBusy}
                    className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-accent-hover disabled:opacity-60"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    {hasPicture ? 'Replace photo' : 'Upload photo'}
                  </button>
                  {hasPicture && (
                    <button
                      type="button"
                      onClick={() => void removePicture()}
                      disabled={avatarBusy}
                      className="flex items-center gap-1.5 rounded-lg border border-hairline px-3 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-subtle dark:border-hairline dark:text-ink-muted dark:hover:bg-surface-subtle"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Remove
                    </button>
                  )}
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void uploadPicture(file);
                    }}
                  />
                </div>
                {hasPicture && (
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-muted">
                    <input
                      type="checkbox"
                      checked={inSignature}
                      onChange={(e) => void toggleInSignature(e.target.checked)}
                      className="h-4 w-4 rounded border-hairline text-accent focus:ring-accent"
                    />
                    Show the photo in your email signature
                  </label>
                )}
              </div>
            </div>

            <p className="text-[11px] text-ink-faint">
              PNG, JPEG, WebP or GIF, up to 1 MB — a square photo fits the
              round frame best.
            </p>
          </section>
        )}

        {/* ── Auto-reply ────────────────────────────────────────────── */}
        {tab === 'auto-reply' && (
          <section className="space-y-4 rounded-xl border border-hairline bg-surface-primary p-5 dark:border-hairline dark:bg-surface-primary">
            <div>
              <h2 className="font-display text-sm font-semibold text-ink">
                Auto-reply while you're away
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                A vacation reply is the automatic message the server sends to
                anyone who emails you while it is on. Turn it on, say who you
                are and until when — every sender gets the same note, so keep
                it short.
              </p>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={vacation?.enabled ?? false}
                onChange={(e) =>
                  void post({
                    op: 'vacation',
                    enabled: e.target.checked,
                    subject: vacation?.subject ?? 'Out of office',
                    text: vacation?.text ?? '',
                    startDate: vacation?.startDate ?? null,
                    endDate: vacation?.endDate ?? null,
                  })
                }
                className="h-4 w-4 rounded border-hairline text-accent focus:ring-accent"
              />
              {vacation?.enabled ? 'Auto-reply is on' : 'Auto-reply is off'}
            </label>
            {vacation?.enabled && vacationEndDate && (
              <p className="text-xs text-ink-muted">
                Replies until{' '}
                <span className="font-medium text-ink">
                  {vacationEndDate.slice(0, 10)}
                </span>{' '}
                — the server stops on its own.
              </p>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="vac-start"
                  className="mb-1 block text-xs font-medium text-ink-muted"
                >
                  Reply from
                </label>
                <input
                  id="vac-start"
                  type="date"
                  defaultValue={vacation?.startDate?.slice(0, 10) ?? ''}
                  onChange={(e) =>
                    void post({
                      op: 'vacation',
                      enabled: true,
                      subject: vacation?.subject ?? 'Out of office',
                      text: vacation?.text ?? '',
                      startDate: e.target.value || null,
                      endDate: vacation?.endDate ?? null,
                    })
                  }
                  className="w-full rounded-lg border border-hairline bg-surface-subtle px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent dark:border-hairline dark:bg-surface-app dark:text-ink"
                />
              </div>
              <div>
                <label
                  htmlFor="vac-end"
                  className="mb-1 block text-xs font-medium text-ink-muted"
                >
                  Reply until (optional)
                </label>
                <input
                  id="vac-end"
                  type="date"
                  defaultValue={vacation?.endDate?.slice(0, 10) ?? ''}
                  onChange={(e) =>
                    void post({
                      op: 'vacation',
                      enabled: true,
                      subject: vacation?.subject ?? 'Out of office',
                      text: vacation?.text ?? '',
                      startDate: vacation?.startDate ?? null,
                      endDate: e.target.value || null,
                    })
                  }
                  className="w-full rounded-lg border border-hairline bg-surface-subtle px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent dark:border-hairline dark:bg-surface-app dark:text-ink"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="vac-subject"
                className="mb-1 block text-xs font-medium text-ink-muted"
              >
                Subject
              </label>
              <input
                id="vac-subject"
                type="text"
                defaultValue={vacation?.subject ?? 'Out of office'}
                onBlur={(e) =>
                  void post({
                    op: 'vacation',
                    enabled: true,
                    subject: e.target.value,
                    text: vacation?.text ?? '',
                    startDate: vacation?.startDate ?? null,
                    endDate: vacation?.endDate ?? null,
                  })
                }
                className="w-full rounded-lg border border-hairline bg-surface-subtle px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent dark:border-hairline dark:bg-surface-app dark:text-ink"
              />
            </div>
            <div>
              <label
                htmlFor="vac-text"
                className="mb-1 block text-xs font-medium text-ink-muted"
              >
                Message
              </label>
              <textarea
                id="vac-text"
                defaultValue={vacation?.text ?? ''}
                rows={3}
                onBlur={(e) =>
                  void post({
                    op: 'vacation',
                    enabled: true,
                    subject: vacation?.subject ?? 'Out of office',
                    text: e.target.value,
                    startDate: vacation?.startDate ?? null,
                    endDate: vacation?.endDate ?? null,
                  })
                }
                placeholder="I'm away until Monday and will reply when I'm back."
                className="w-full rounded-lg border border-hairline bg-surface-subtle p-3 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-accent dark:border-hairline dark:bg-surface-app dark:text-ink"
              />
            </div>
            <p className="text-[11px] text-ink-faint">
              Every sender receives the reply — this server cannot limit it to
              your contacts yet. It saves when a field loses focus.
            </p>
          </section>
        )}

        {/* ── Filters & forwarding ──────────────────────────────────── */}
        {tab === 'filters' && (
          <section className="space-y-4 rounded-xl border border-hairline bg-surface-primary p-5 dark:border-hairline dark:bg-surface-primary">
            <div>
              <h2 className="font-display text-sm font-semibold text-ink">
                Filters &amp; forwarding
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                A rule says: when mail matches, do this to it. The app turns
                the rules into the sorting script the server runs on every
                message — no sieve to write by hand.
              </p>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={filtersActive}
                onChange={(e) => setFiltersActive(e.target.checked)}
                className="h-4 w-4 rounded border-hairline text-accent focus:ring-accent"
              />
              {rules.length
                ? filtersActive
                  ? 'Rules are live on every incoming message'
                  : 'Rules are paused — they will not run'
                : 'Turn the rules live when you save them'}
            </label>

            {!rulesLoaded ? (
              <p className="text-xs text-ink-faint">Loading your rules…</p>
            ) : rules.length === 0 ? (
              <div className="rounded-lg border border-dashed border-hairline px-4 py-6 text-center text-xs text-ink-faint dark:border-hairline">
                No rules yet — the first one takes a minute.
              </div>
            ) : (
              <ul className="space-y-2.5">
                {rules.map((rule) => (
                  <li
                    key={rule.key}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-hairline bg-surface-subtle p-2.5 dark:border-hairline dark:bg-surface-app"
                  >
                    <select
                      value={rule.matchKey}
                      onChange={(e) =>
                        patchRule(rule.key, {
                          matchKey: e.target.value as FilterRuleMatchKey,
                        })
                      }
                      aria-label="What the rule looks at"
                      className="rounded-md border border-hairline bg-surface-primary px-2 py-1.5 text-xs font-medium text-ink dark:border-hairline dark:bg-surface-primary dark:text-ink"
                    >
                      {Object.entries(ruleMatchLabels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={rule.matchValue}
                      onChange={(e) =>
                        patchRule(rule.key, { matchValue: e.target.value })
                      }
                      placeholder={
                        rule.matchKey === 'from'
                          ? 'e.g. newsletter@example.com'
                          : 'e.g. invoice'
                      }
                      className="min-w-32 flex-1 rounded-md border border-hairline bg-surface-primary px-2 py-1.5 text-xs text-ink placeholder:text-ink-faint dark:border-hairline dark:bg-surface-primary dark:text-ink"
                    />
                    <span className="text-xs font-semibold text-ink-faint">→</span>
                    <select
                      value={rule.action}
                      onChange={(e) => {
                        const action = e.target.value as FilterRuleAction;
                        const patch: Partial<RuleDraft> = { action };
                        if (action === 'move' && !rule.target) {
                          patch.target = folders[0]?.id ?? '';
                        }
                        if (action === 'junk') patch.target = '';
                        patchRule(rule.key, patch);
                      }}
                      aria-label="What the rule does"
                      className="rounded-md border border-hairline bg-surface-primary px-2 py-1.5 text-xs font-medium text-ink dark:border-hairline dark:bg-surface-primary dark:text-ink"
                    >
                      {Object.entries(ruleActionLabels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    {rule.action === 'move' && (
                      <select
                        value={rule.target}
                        onChange={(e) => patchRule(rule.key, { target: e.target.value })}
                        aria-label="Target folder"
                        className="rounded-md border border-hairline bg-surface-primary px-2 py-1.5 text-xs font-medium text-ink dark:border-hairline dark:bg-surface-primary dark:text-ink"
                      >
                        {folders.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {rule.action === 'forward' && (
                      <input
                        type="email"
                        value={rule.target}
                        onChange={(e) => patchRule(rule.key, { target: e.target.value })}
                        placeholder="you@elsewhere.example"
                        aria-label="Forwarding address"
                        className="min-w-36 flex-1 rounded-md border border-hairline bg-surface-primary px-2 py-1.5 text-xs text-ink placeholder:text-ink-faint dark:border-hairline dark:bg-surface-primary dark:text-ink"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => removeRule(rule.key)}
                      aria-label="Remove the rule"
                      className="rounded-md p-1.5 text-ink-faint hover:bg-bad-subtle hover:text-bad dark:hover:bg-bad-subtle"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={addRule}
                className="flex items-center gap-1.5 rounded-lg border border-accent/30 bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent-soft dark:border-accent/40 dark:bg-accent-soft dark:text-accent dark:hover:bg-accent-soft"
              >
                <Plus className="h-3.5 w-3.5" /> Add a rule
              </button>
              <button
                type="button"
                onClick={() => void saveFilters()}
                disabled={saving}
                className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-accent-hover disabled:opacity-60"
              >
                <Save className="h-3.5 w-3.5" /> {saving ? 'Saving…' : 'Save rules'}
              </button>
            </div>

            {filterError && (
              <div
                role="alert"
                className="rounded-lg border border-danger/30 bg-bad-subtle px-3.5 py-2.5 text-xs font-medium text-bad dark:border-danger/30 dark:bg-bad-subtle dark:text-bad"
              >
                {filterError}
              </div>
            )}
            {filterNotice && (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                <Check className="h-4 w-4" /> {filterNotice}
              </div>
            )}

            {generated && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowSieve((v) => !v)}
                  className="flex items-center gap-1.5 text-xs font-medium text-ink-muted hover:text-ink dark:text-ink-faint dark:hover:text-ink"
                >
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${showSieve ? 'rotate-180' : ''}`}
                  />
                  {showSieve ? 'Hide the generated script' : 'View the generated script'}
                </button>
                {showSieve && (
                  <pre className="mt-2 overflow-x-auto rounded-lg bg-surface-inset p-3 font-mono text-[11px] leading-relaxed text-ink-muted">
                    {generated}
                  </pre>
                )}
                <p className="mt-1 text-[11px] text-ink-faint">
                  Advanced: you can also hand-write the sieve here — the rules
                  above regenerate it on every save.
                </p>
              </div>
            )}
          </section>
        )}

        {/* ── Mail clients (IMAP / SMTP for external apps) ────────── */}
        {tab === 'clients' && (
          <section className="space-y-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-ink">
                Use this account in other apps
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                Add these to Outlook, Thunderbird, Apple Mail — anything that
                speaks IMAP in and SMTP out. The webmail itself talks JMAP and
                needs none of this.
              </p>
            </div>
            {clients ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="divide-y divide-subtle-line rounded-xl border border-hairline bg-surface-primary p-4 dark:divide-subtle-line dark:border-hairline dark:bg-surface-primary">
                  <p className="pb-1 font-display text-xs font-bold tracking-wider text-accent">
                    INCOMING — IMAP
                  </p>
                  {clientRow('Host', clients.imap.host, true)}
                  {clientRow('Port', String(clients.imap.port), true)}
                  {clientRow('Encryption', clients.imap.security, false)}
                  {clientRow('Username', clients.imap.username, true)}
                  {clients.imap.starttls && (
                    <>
                      <p className="pt-2 font-display text-[10px] font-bold tracking-wider text-ink-faint">
                        OR — STARTTLS, FOR APPS THAT CANNOT USE SSL/TLS
                      </p>
                      {clientRow('Port', String(clients.imap.starttls.port), true)}
                      {clientRow('Encryption', clients.imap.starttls.security, false)}
                    </>
                  )}
                </div>
                <div className="divide-y divide-subtle-line rounded-xl border border-hairline bg-surface-primary p-4 dark:divide-subtle-line dark:border-hairline dark:bg-surface-primary">
                  <p className="pb-1 font-display text-xs font-bold tracking-wider text-accent">
                    OUTGOING — SMTP
                  </p>
                  {clientRow('Host', clients.smtp.host, true)}
                  {clientRow('Port', String(clients.smtp.port), true)}
                  {clientRow('Encryption', clients.smtp.security, false)}
                  {clientRow('Log in', clients.smtp.auth ? 'Yes' : 'No', false)}
                  {clientRow('Username', clients.smtp.username, true)}
                  {clients.smtp.starttls && (
                    <>
                      <p className="pt-2 font-display text-[10px] font-bold tracking-wider text-ink-faint">
                        OR — STARTTLS, FOR APPS THAT CANNOT USE SSL/TLS
                      </p>
                      {clientRow('Port', String(clients.smtp.starttls.port), true)}
                      {clientRow('Encryption', clients.smtp.starttls.security, false)}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-ink-faint">Loading the server settings…</p>
            )}
            {clients && (
              <div className="rounded-lg border border-hairline bg-surface-primary px-4 py-3 text-xs text-ink-muted dark:border-hairline dark:bg-surface-primary dark:text-ink-faint">
                <p>
                  <span className="font-semibold text-ink">
                    Password:
                  </span>{' '}
                  {clients.passwordNote}
                </p>
                <p className="mt-1">
                  If the app says it cannot reach the server, check that ports
                  993, 465 (or 143 / 587 on the STARTTLS option) are open
                  for your connection.
                </p>
              </div>
            )}
          </section>
        )}

        {/* A quiet theme reminder: the switch itself lives in the top bar. */}
        <div className="flex items-center gap-3 rounded-xl border border-hairline bg-surface-primary p-4 text-xs text-ink-muted dark:border-hairline dark:bg-surface-primary dark:text-ink-faint">
          {typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? (
            <Moon className="h-4 w-4 text-accent" />
          ) : (
            <Sun className="h-4 w-4 text-accent" />
          )}
          <span>Appearance is set from the top bar — it is shared with the console.</span>
          <KeyRound className="ml-auto h-4 w-4 text-ink-faint" />
        </div>

        {busy && (
          <p className="flex items-center gap-2 text-xs text-ink-faint">
            <Save className="h-3.5 w-3.5" /> Saving…
          </p>
        )}
        {notice && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
            <Check className="h-4 w-4" /> {notice}
          </div>
        )}
      </div>
    </div>
  );
}
