'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowRight,
  Check,
  Copy,
  Database,
  Globe,
  Mail,
  Moon,
  Package,
  Rocket,
  Server,
  Shield,
  Sun,
  Terminal,
  X,
} from 'lucide-react';

import { ScrollArea } from '@/components/design/ui';
import {
  findDocPage,
  type DocPage,
} from '@/content/docs';

/**
 * The platform's front door, in the FIDSCRIPTUI design.
 *
 * Ported from `FIDSCRIPTUI/src/pages/public/LandingPage.tsx`. The two things
 * that are different on purpose: the documentation drawer is fed by the
 * platform's real written guide (`src/content/docs`) instead of the design's
 * mock topics, and the theme toggle writes the real `fidscript_theme`
 * cookie so the next server render starts on the chosen theme.
 */

type DocSlug =
  | 'getting-started'
  | 'installation'
  | 'deploy-an-app'
  | 'configuration'
  | 'databases'
  | 'email'
  | 'packages'
  | 'monitoring';

export const LANDING_DOC_SLUGS: DocSlug[] = [
  'getting-started',
  'installation',
  'deploy-an-app',
  'configuration',
  'databases',
  'email',
  'packages',
  'monitoring',
];

const CORE_ENGINES = [
  {
    id: 'deploy',
    name: 'Deployment engine',
    mode: 'Native · Built-in',
    span: 'lg:col-span-2',
    desc: 'Git push to a running application. BuildKit caching, health probes, resource ceilings, and instant rollback — the core of the platform.',
    detail: 'Connects GitHub repositories via webhooks, detects runtimes automatically, and swaps Traefik routes only after /healthz responds 200 OK.',
    icon: Rocket,
  },
  {
    id: 'stalwart',
    name: 'Stalwart Mail',
    mode: 'Wrapped · Built-in',
    span: 'lg:col-span-1',
    desc: 'Mail on your own domain. Create aliases, verify DKIM/SPF/DMARC, send SMTP mail, and open Webmail without touching Postfix.',
    detail: 'Pre-configured submission on port 587, JMAP webmail access, and automated DNS record generation per project domain.',
    icon: Mail,
  },
  {
    id: 'instant',
    name: 'Instant BaaS',
    mode: 'Link out · Optional',
    span: 'lg:col-span-1',
    desc: 'Your realtime backend: tables, schemas, auth users, permissions, and object storage synced directly into your frontend SDK.',
    detail: 'Provisions dedicated InstantDB app IDs per project and exposes ready-to-paste React, Next.js, and Node Admin snippets.',
    icon: Database,
  },
  {
    id: 'verdaccio',
    name: 'Verdaccio Registry',
    mode: 'Wrapped · Optional',
    span: 'lg:col-span-1',
    desc: 'A private npm and Maven registry scoped to your organization, with per-scope public/private token rules.',
    detail: 'Supports scoped @fidscript packages, CI token authentication, and instant reachability diagnostics.',
    icon: Package,
  },
  {
    id: 'observability',
    name: 'Observability stack',
    mode: 'Wrapped · Optional',
    span: 'lg:col-span-1',
    desc: 'Prometheus, Loki, and Grafana pre-wired for every container — live CPU, RAM, structured logs, and custom alert rules.',
    detail: 'Inspect per-project container replicas, query indexed logs by severity, and dispatch alerts to Email, Slack, or Webhooks.',
    icon: Activity,
  },
  {
    id: 'viventure',
    name: 'Viventure & Runtime',
    mode: 'Managed · Optional',
    span: 'lg:col-span-1',
    desc: 'WhatsApp Evolution API messaging alongside an internal container image registry that manages layers invisibly.',
    detail: 'Shared host services stay healthy inside System telemetry with one-click BuildKit reclaim and deep-clean sweeps.',
    icon: Server,
  },
];

const THREE_LEVELS = [
  {
    id: 'platform',
    index: '01',
    name: 'Platform',
    question: 'What is installed, and who am I?',
    desc: 'Your account, your projects, your API keys, host disk cleanup, and the applications installed on this machine.',
    items: [
      'Account & 2FA sessions',
      'Cross-project deployment velocity',
      'Host memory, CPU & BuildKit reclaim',
      'GitHub & Cloudflare integrations',
    ],
  },
  {
    id: 'project',
    index: '02',
    name: 'Project',
    question: 'What does this project do, and what does it have?',
    desc: 'One isolated workspace: its Git repository, custom domains, Postgres database, mail aliases, and team members.',
    items: [
      '4-step Git deployment wizard',
      'Custom domains & TLS certificates',
      'Mail aliases & Stalwart Webmail',
      'Encrypted environment vault & logs',
    ],
  },
  {
    id: 'application',
    index: '03',
    name: 'Application',
    question: 'Is the tooling this platform relies on healthy?',
    desc: 'One-time infrastructure components installed once and monitored in Platform Settings — never cluttering your daily workflow.',
    items: [
      'Shared console, Grafana & Stalwart auth',
      'Registry scope visibility policies',
      'InstantDB & Traefik health verification',
      'MCP agent token permissions',
    ],
  },
] as const;

/** The one line of the guide page that the drawer leads with. */
function docLead(page: DocPage): string {
  const first = page.blocks.find((b) => b.paragraphs?.length);
  return first?.paragraphs?.[0] ?? page.description;
}

export function NewLanding({
  platformDomain,
}: {
  platformDomain?: string | null;
}) {
  // The install line + preview hostnames hang off this instance's OWN
  // platform domain (not fidscript.com) — the platform is domain-independent.
  // fidscript.com is only the fallback when the domain can't be read.
  const host = platformDomain ?? 'fidscript.com';
  const [osTab, setOsTab] = React.useState<'ubuntu' | 'debian' | 'docker'>(
    'ubuntu',
  );
  const [copiedCmd, setCopiedCmd] = React.useState(false);
  const [previewTab, setPreviewTab] = React.useState<
    'deployments' | 'mail' | 'telemetry'
  >('deployments');
  const [selectedEngineId, setSelectedEngineId] = React.useState('deploy');
  const [selectedLevelId, setSelectedLevelId] =
    React.useState<'platform' | 'project' | 'application'>('platform');
  const [activeDoc, setActiveDoc] = React.useState<DocSlug | null>(null);

  // The theme toggle flips the class the root layout set server-side, and
  // writes the same cookie so the next server render starts on it. No state
  // of its own: the icon and label follow the real <html> class via CSS.
  const toggleDark = () => {
    const next = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', next);
    document.cookie = `fidscript_theme=${next ? 'dark' : 'light'}; path=/; max-age=31536000; samesite=lax`;
  };

  const installCmd =
    osTab === 'ubuntu'
      ? `curl -sSL https://${host}/install.sh | bash`
      : osTab === 'debian'
        ? `curl -sSL https://${host}/install.sh | bash -s -- --debian`
        : `docker compose -f https://${host}/compose.yml up -d`;

  const copyInstallCmd = () => {
    void navigator.clipboard?.writeText(installCmd);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1600);
  };

  const selectedEngine =
    CORE_ENGINES.find((e) => e.id === selectedEngineId) || CORE_ENGINES[0];
  const selectedLevel =
    THREE_LEVELS.find((l) => l.id === selectedLevelId) || THREE_LEVELS[0];

  const openDoc = (slug: DocSlug) => setActiveDoc(slug);
  const activePage = activeDoc ? findDocPage(activeDoc) : undefined;

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 selection:bg-orange-500/20 selection:text-orange-500 dark:bg-zinc-950 dark:text-zinc-100">
      {/* Top bar: three zones. */}
      <header className="sticky top-0 z-50 h-16 shrink-0 border-b border-zinc-200 bg-white/85 backdrop-blur-xs dark:border-zinc-800/80 dark:bg-zinc-950/85">
        <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-8 px-6 lg:px-10">
          <Link
            href="/"
            className="flex items-center gap-2.5 text-sm font-semibold tracking-wider whitespace-nowrap text-zinc-900 uppercase dark:text-zinc-100"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-orange-500 font-mono text-xs font-bold text-white">
              FS
            </span>
            <span>Fidscript</span>
          </Link>

          <nav className="hidden items-center gap-7 text-sm font-medium text-zinc-600 md:flex dark:text-zinc-400">
            <a
              href="#applications"
              className="whitespace-nowrap transition-colors hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Applications
            </a>
            <a
              href="#architecture"
              className="whitespace-nowrap transition-colors hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Architecture
            </a>
            <button
              type="button"
              onClick={() => openDoc('getting-started')}
              className="whitespace-nowrap transition-colors hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Docs
            </button>
            <a
              href="https://github.com/Mkid095/fidscript-deploy"
              target="_blank"
              rel="noreferrer"
              className="whitespace-nowrap transition-colors hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Source
            </a>
          </nav>

          <div className="shrink-0">
            <Link
              href="/login"
              className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium whitespace-nowrap text-white transition-colors hover:bg-orange-600"
            >
              Log in
            </Link>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero */}
        <section className="mx-auto max-w-7xl px-6 pt-14 pb-16 lg:px-10 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12">
            <div className="space-y-6 lg:col-span-6">
              <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Your own application cloud · Self-hosted &amp; open source
              </div>

              <h1 className="text-4xl font-semibold tracking-tight text-zinc-900 leading-[1.08] sm:text-5xl lg:text-[3.5rem] dark:text-zinc-100 [text-wrap:balance]">
                A control plane for{' '}
                <span className="text-orange-500">your own hardware</span>
              </h1>

              <p className="max-w-xl text-base text-zinc-600 leading-relaxed dark:text-zinc-400">
                FIDScript installs best-in-class applications once — a
                realtime backend, mail, a private package registry, WhatsApp,
                and observability — and lets every project switch on only what
                it needs.
              </p>

              {/* The install bar */}
              <div className="rounded-lg border border-zinc-200 bg-white overflow-hidden dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: 'ubuntu', label: 'Ubuntu 24.04' },
                        { id: 'debian', label: 'Debian 12' },
                        { id: 'docker', label: 'Compose' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setOsTab(tab.id)}
                        className={`whitespace-nowrap rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          osTab === tab.id
                            ? 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
                            : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <span className="font-mono text-[11px] text-zinc-400">
                    root or sudo
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 bg-zinc-950 px-4 py-3 text-zinc-200">
                  <div className="flex min-w-0 items-center gap-2.5 font-mono text-xs">
                    <Terminal className="h-3.5 w-3.5 shrink-0 text-orange-500" />
                    <code className="truncate">{installCmd}</code>
                  </div>
                  <button
                    type="button"
                    onClick={copyInstallCmd}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    {copiedCmd ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3 text-zinc-400" />
                    )}
                    <span>{copiedCmd ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-orange-500 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-orange-600"
                >
                  <span>Log in to console</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>

                <button
                  type="button"
                  onClick={() => openDoc('getting-started')}
                  className="whitespace-nowrap rounded-md border border-zinc-200 bg-white px-4 py-2.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  Read the docs
                </button>
              </div>
            </div>

            {/* The interactive hardware console preview. Illustrative — it
                is the landing page's picture of the console, not a live
                view of one. */}
            <div className="lg:col-span-6">
              <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <div className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
                    fidscript-host-01 · {host}
                  </div>
                  <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
                    {(
                      [
                        { id: 'deployments', label: 'Deploy' },
                        { id: 'mail', label: 'Mail & Aliases' },
                        { id: 'telemetry', label: 'Telemetry' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setPreviewTab(tab.id)}
                        className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                          previewTab === tab.id
                            ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                            : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-5 p-6">
                  {previewTab === 'deployments' && (
                    <>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            Fidscript · production
                          </div>
                          <div className="font-mono text-xs text-zinc-500">
                            main @ c5cf6f2
                          </div>
                        </div>
                        <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                          Live · 200 OK
                        </span>
                      </div>

                      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-300 space-y-2.5">
                        <div className="text-zinc-500">$ git push main</div>
                        <div>[build] Detected Node 20 · Next.js 15</div>
                        <div>[cache] Reused 14/16 BuildKit layers (11s)</div>
                        <div className="text-emerald-400">
                          [traefik] Promoted the new release
                        </div>
                      </div>
                    </>
                  )}

                  {previewTab === 'mail' && (
                    <>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            Stalwart Mail &amp; Aliases
                          </div>
                          <div className="text-xs text-zinc-500">
                            DKIM 2048-bit + SPF + DMARC active
                          </div>
                        </div>
                        <span className="font-mono text-xs text-emerald-600 dark:text-emerald-400">
                      Webmail ready
                        </span>
                      </div>

                      <div className="rounded-lg border border-zinc-200 divide-y divide-zinc-200 text-xs dark:border-zinc-800 dark:divide-zinc-800">
                        {[
                          'aliases on your verified domain',
                          'JMAP inbox & compose',
                          'automated DNS records',
                        ].map((row) => (
                          <div
                            key={row}
                            className="flex items-center justify-between gap-2 px-4 py-3"
                          >
                            <span className="font-medium text-zinc-900 dark:text-zinc-100">
                              {row}
                            </span>
                            <span className="shrink-0 font-mono text-zinc-500">
                              active
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  {previewTab === 'telemetry' && (
                    <>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            Host Compute &amp; Containers
                          </div>
                          <div className="font-mono text-xs text-zinc-500">
                            containers live · refreshed every 5 s
                          </div>
                        </div>
                        <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                          Nominal
                        </span>
                      </div>

                      <div className="space-y-3 text-xs">
                        {[
                          { name: 'self-hosting', val: 'containers', pct: 82 },
                          { name: 'platform-api', val: 'memory', pct: 48 },
                          { name: 'traefik', val: 'routes', pct: 32 },
                        ].map((c) => (
                          <div key={c.name} className="space-y-1">
                            <div className="flex justify-between font-mono">
                              <span>{c.name}</span>
                              <span className="tabular-nums text-zinc-500">
                                {c.val}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                              <div
                                className="h-full rounded-full bg-orange-500"
                                style={{ width: `${c.pct}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* The claim strip */}
          <div className="mt-14 grid grid-cols-1 border border-zinc-200 rounded-lg bg-white sm:grid-cols-2 sm:divide-x lg:grid-cols-4 divide-y sm:divide-y-0 dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:divide-zinc-800/80">
            {[
              {
                metric: '1 command',
                sub: 'Install time under 4 minutes on Ubuntu or Debian',
              },
              {
                metric: '6 core engines',
                sub: 'Installed once at the platform layer, shared cleanly',
              },
              {
                metric: '3 clear levels',
                sub: 'Platform, Project, and Application separation',
              },
              {
                metric: '100% yours',
                sub: 'Self-hosted on your VPS with zero seat taxes',
              },
            ].map((item) => (
              <div key={item.metric} className="p-5">
                <div className="text-lg font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                  {item.metric}
                </div>
                <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  {item.sub}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* The applications */}
        <section
          id="applications"
          className="border-t border-zinc-200 py-20 dark:border-zinc-800/80"
        >
          <div className="mx-auto max-w-7xl space-y-10 px-6 lg:px-10">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-2xl">
                <h2 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-3xl dark:text-zinc-100">
                  The applications you install once
                </h2>
                <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                  The platform does not re-implement what these do well. It
                  installs them, keeps them healthy, and gives every project a
                  consistent way to use them.
                </p>
              </div>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Select any engine below to inspect its configuration
              </span>
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
              {CORE_ENGINES.map((engine) => {
                const Icon = engine.icon;
                const active = selectedEngine.id === engine.id;
                return (
                  <button
                    key={engine.id}
                    type="button"
                    onClick={() => setSelectedEngineId(engine.id)}
                    className={`${engine.span} flex flex-col justify-between gap-4 rounded-lg border p-6 text-left transition-colors ${
                      active
                        ? 'border-orange-500 bg-white dark:bg-zinc-900/70'
                        : 'border-zinc-200 bg-white hover:border-zinc-300 dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:hover:border-zinc-700'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <Icon
                            className={`h-4 w-4 ${active ? 'text-orange-500' : 'text-zinc-400'}`}
                          />
                          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            {engine.name}
                          </h3>
                        </div>
                        <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
                          {engine.mode}
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                        {engine.desc}
                      </p>
                    </div>

                    {active && (
                      <div className="border-t border-zinc-200 pt-3 text-xs text-zinc-700 dark:border-zinc-800/80 dark:text-zinc-300">
                        {selectedEngine.id === engine.id
                          ? engine.detail
                          : null}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* The three levels */}
        <section
          id="architecture"
          className="border-t border-zinc-200 py-20 dark:border-zinc-800/80"
        >
          <div className="mx-auto max-w-7xl space-y-10 px-6 lg:px-10">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-3xl dark:text-zinc-100">
                Three levels, and you always know which one you are in
              </h2>
              <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                Every screen belongs to one clear level. Menus are derived
                from what your project actually has enabled — one-time
                infrastructure setup never crowds your daily workspace.
              </p>
            </div>

            <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
              <div className="space-y-3 lg:col-span-5">
                {THREE_LEVELS.map((lvl) => {
                  const active = selectedLevel.id === lvl.id;
                  return (
                    <button
                      key={lvl.id}
                      type="button"
                      onClick={() => setSelectedLevelId(lvl.id)}
                      className={`w-full rounded-lg border p-5 text-left transition-colors ${
                        active
                          ? 'border-orange-500 bg-white dark:bg-zinc-900/70'
                          : 'border-zinc-200 bg-white hover:border-zinc-300 dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {lvl.index}. {lvl.name}
                        </span>
                        <span
                          className={`text-xs font-medium ${active ? 'text-orange-500' : 'text-zinc-400'}`}
                        >
                          Inspect
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-zinc-500 italic dark:text-zinc-400">
                        &ldquo;{lvl.question}&rdquo;
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                        {lvl.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col justify-between gap-6 rounded-lg border border-zinc-200 bg-white p-8 dark:border-zinc-800/80 dark:bg-zinc-900/40 lg:col-span-7">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs text-orange-500">
                      Level {selectedLevel.index} · {selectedLevel.name}
                    </span>
                    <Shield className="h-4 w-4 text-zinc-400" />
                  </div>
                  <h3 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
                    {selectedLevel.question}
                  </h3>
                  <p className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {selectedLevel.desc}
                  </p>

                  <div className="grid grid-cols-1 gap-3 border-t border-zinc-200 pt-4 text-xs sm:grid-cols-2 dark:border-zinc-800/80">
                    {selectedLevel.items.map((item) => (
                      <div
                        key={item}
                        className="flex items-center gap-2 rounded-md border border-zinc-200 bg-zinc-50/70 p-3 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300"
                      >
                        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        <span>{item}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200 pt-4 dark:border-zinc-800/80">
                  <span className="text-xs text-zinc-500">
                    Explore all three levels directly inside the live
                    dashboard.
                  </span>
                  <Link
                    href="/login"
                    className="rounded-md bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
                  >
                    Sign in to explore
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Footer */}
        <footer className="border-t border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-950">
          <div className="mx-auto grid max-w-7xl grid-cols-1 gap-10 px-6 py-14 md:grid-cols-12 lg:px-10">
            <div className="space-y-3 md:col-span-5">
              <div className="flex items-center gap-2.5 text-sm font-semibold tracking-wider text-zinc-900 uppercase dark:text-zinc-100">
                <span className="flex h-6 w-6 items-center justify-center rounded bg-orange-500 font-mono text-[11px] font-bold text-white">
                  FS
                </span>
                <span>Fidscript</span>
              </div>
              <p className="max-w-xs text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                A control plane for your own hardware. Self-hosted, open
                source, and built for teams that ship on their own metal.
              </p>
              <div className="flex items-center gap-4 pt-1 text-xs">
                <a
                  href="https://github.com/Mkid095/fidscript-deploy"
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-600 hover:text-orange-500 dark:text-zinc-300"
                >
                  View source &amp; installer
                </a>
              </div>
            </div>

            <div className="space-y-2.5 text-xs md:col-span-2">
              <div className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                Build
              </div>
              <ul className="space-y-2 text-zinc-600 dark:text-zinc-400">
                {(
                  [
                    ['getting-started', 'Getting started'],
                    ['installation', 'Installation'],
                    ['deploy-an-app', 'Deploy an app'],
                    ['configuration', 'Configuration'],
                  ] as [DocSlug, string][]
                ).map(([slug, label]) => (
                  <li key={slug}>
                    <button
                      onClick={() => openDoc(slug)}
                      className="hover:text-zinc-900 dark:hover:text-zinc-100"
                    >
                      {label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2.5 text-xs md:col-span-3">
              <div className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                Platform
              </div>
              <ul className="space-y-2 text-zinc-600 dark:text-zinc-400">
                {(
                  [
                    ['databases', 'Databases & InstantDB'],
                    ['email', 'Email & Webmail'],
                    ['packages', 'Private Packages'],
                    ['configuration', 'Domains & TLS'],
                  ] as [DocSlug, string][]
                ).map(([slug, label]) => (
                  <li key={slug}>
                    <button
                      onClick={() => openDoc(slug)}
                      className="hover:text-zinc-900 dark:hover:text-zinc-100"
                    >
                      {label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2.5 text-xs md:col-span-2">
              <div className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                Operate
              </div>
              <ul className="space-y-2 text-zinc-600 dark:text-zinc-400">
                <li>
                  <button
                    onClick={() => openDoc('monitoring')}
                    className="hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    Monitoring &amp; Alerts
                  </button>
                </li>
                <li>
                  <button
                    onClick={() => openDoc('monitoring')}
                    className="hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    Loki Log Streams
                  </button>
                </li>
                <li>
                  <Link
                    href="/login"
                    className="hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    Operator Console
                  </Link>
                </li>
                <li>
                  <Link
                    href="/docs"
                    className="hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    The full guide
                  </Link>
                </li>
              </ul>
            </div>
          </div>

          <div className="border-t border-zinc-200 dark:border-zinc-800/80">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-5 text-xs text-zinc-500 lg:px-10">
              <span>FIDScript Deploy — open source, self-hosted.</span>
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={toggleDark}
                  className="inline-flex items-center gap-1.5 hover:text-zinc-900 dark:hover:text-zinc-100"
                >
                  <Sun className="h-3.5 w-3.5 hidden dark:block" />
                  <Moon className="h-3.5 w-3.5 dark:hidden" />
                  <span className="hidden dark:inline">Light theme</span>
                  <span className="dark:hidden">Dark theme</span>
                </button>
                <Link
                  href="/login"
                  className="font-medium text-zinc-900 hover:text-orange-500 dark:text-zinc-100"
                >
                  Log in
                </Link>
              </div>
            </div>
          </div>
        </footer>
      </main>

      {/* The documentation drawer, fed by the real written guide */}
      {activePage && activeDoc && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-xl flex-col border-l border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
              <div className="flex items-center gap-2 font-mono text-xs text-orange-500">
                <Globe className="h-3.5 w-3.5" />
                <span>docs / {activeDoc}</span>
              </div>
              <button
                onClick={() => setActiveDoc(null)}
                className="rounded-md p-1.5 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <ScrollArea
              orientation="vertical"
              className="min-h-0 flex-1 space-y-6 p-6"
            >
              <div>
                <h3 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                  {activePage.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {docLead(activePage)}
                </p>
              </div>

              <div className="space-y-3">
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  How it works
                </div>
                <ol className="space-y-2.5 text-xs text-zinc-600 dark:text-zinc-300">
                  {(activePage.blocks
                    .find((b) => b.list?.length)?.list ??
                    activePage.blocks
                      .flatMap((b) => b.paragraphs ?? [])
                      .slice(0, 3)).map((step, i) => (
                    <li key={i} className="flex items-start gap-2.5">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-zinc-100 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-900">
                        {i + 1}
                      </span>
                      <span className="pt-0.5 leading-relaxed">{step}</span>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="flex flex-wrap gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                {LANDING_DOC_SLUGS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setActiveDoc(key)}
                    className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                      activeDoc === key
                        ? 'border-orange-500 text-orange-500'
                        : 'border-zinc-200 text-zinc-500 hover:text-zinc-900 dark:border-zinc-800 dark:hover:text-zinc-100'
                    }`}
                  >
                    {findDocPage(key)?.title ?? key}
                  </button>
                ))}
              </div>

              <Link
                href={`/docs/${activeDoc}`}
                className="inline-flex items-center gap-2 text-xs font-medium text-orange-500 hover:underline"
              >
                Read the full page
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </ScrollArea>
          </div>
        </div>
      )}
    </div>
  );
}
