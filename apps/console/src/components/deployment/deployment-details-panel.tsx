'use client';

/**
 * DeploymentDetailsPanel.tsx — FIDScript deployment details sheet (Vercel-grade).
 *
 * Self-contained: scoped `.fd-*` CSS + inline SVG icons, so it drops into a
 * Tailwind app without fighting the global styles. The panel is a
 * container-query context — it adapts to its own width (narrow sheet → wide
 * drawer), and every section is min-width:0 + overflow-wrap so content fits
 * the drawer and never overflows it.
 *
 * The icon-only buttons reveal their purpose on hover/focus through a portal
 * tooltip (never clipped by the panel's overflow). The sections are
 * collapsible accordions; the log viewer keeps the whole log in memory and
 * only presents a window.
 *
 * Fed from the console's real deployment record + the build log blob, plus the
 * live cutover probe and the queue's own diagnostic fields.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import type { Deployment as ConsoleDeployment } from '@/lib/api/resources';

/* ═══════════════════════════════ Types ═══════════════════════════════ */

export type DeploymentStatus = 'queued' | 'building' | 'ready' | 'failed' | 'canceled';
export type StepStatus = 'pending' | 'running' | 'success' | 'failed' | 'skipped';

export interface DeploymentStep {
  id: string;
  label: string;
  status: StepStatus;
  durationMs?: number;
}

export interface DeploymentCheck {
  label: string;
  status: 'passed' | 'failed' | 'warning';
  detail?: string;
}

/** The shape the panel renders from. Built from the console's record. */
export interface PanelDeployment {
  id: string;
  project: string;
  commitSha: string;
  commitMessage?: string;
  branch?: string;
  author?: string;
  environment: 'Production' | 'Preview';
  status: DeploymentStatus;
  triggerSource?: string | null;
  supersededBy?: string | null;
  retriedFrom?: string | null;
  createdAt: string;
  durationMs?: number;
  url?: string;
  domains?: string[];
  repo?: string;
  framework?: string;
  /** One-line human error, e.g. `Command "pnpm build" exited with 1` */
  errorMessage?: string;
  /** Raw `Command failed: …` blob from the runner */
  failedCommand?: string;
  steps: DeploymentStep[];
  checks?: DeploymentCheck[];
  logs: string[];
  /** Where a QUEUED row stands in the lane, 1 being the head. */
  queuePosition?: number | null;
  /** The live cutover probe, on a DEPLOYING row. */
  cutover?: ConsoleDeployment['cutover'];
  /** The stage the runner last wrote — a blue-green candidate's own position
   * (candidate · migrating · verifying · awaiting-promotion · retired). */
  stage?: string | null;
  /** Where the built image went: pushed (durable), skipped (no registry —
   * local-only by design), failed (reachable but the image did not reach
   * it). Null when the build never got to the push. */
  registryPushStatus?: 'pushed' | 'skipped' | 'failed' | null;
  registryPushTag?: string | null;
  registryPushReason?: string | null;
  /** The kind of failure, when the failure recorded one: build, docker,
   * health, routing, promotion, resource, … */
  failureClass?: string | null;
  /** How many times this commit has been tried on this row. */
  attempt?: number;
  maxAttempts?: number;
  /** Set while a cancel on a running build is armed: it takes effect at
   * the next stage boundary. */
  cancelRequestedAt?: string | null;
  /** What a queued row is actually waiting on, read live — null when the
   * lane is free or the occupant has settled. */
  waitingFor?: { deploymentId: string; status: string; stage: string | null; startedAt: string } | null;
}

export interface DeploymentDetailsPanelProps {
  deployment: PanelDeployment;
  open: boolean;
  onClose: () => void;
  /** Polling flag: the build is still speaking, keep the tail alive. */
  onRedeploy?: (d: PanelDeployment) => void;
  onCancel?: (d: PanelDeployment) => void;
  onFinalize?: (d: PanelDeployment) => void;
  onRetry?: (d: PanelDeployment) => void;
  /** Promote a verified blue-green candidate (the owner's button). */
  onPromote?: (d: PanelDeployment) => void;
}

/* ═══════════════════════════════ Styles ═══════════════════════════════ */

const CSS = `
.fd-root{
  --fd-sans: var(--font-geist-sans, var(--font-sans, "Geist", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif));
  --fd-mono: var(--font-geist-mono, var(--font-mono, "Geist Mono", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace));
  --fd-bg:#0a0a0a; --fd-bg-2:#000; --fd-surface:#111;
  --fd-hover:rgba(255,255,255,.055); --fd-active:rgba(255,255,255,.09);
  --fd-border:rgba(255,255,255,.085); --fd-border-2:rgba(255,255,255,.145);
  --fd-fg:#ededed; --fd-muted:#a1a1a1; --fd-subtle:#6e6e6e;
  --fd-accent:#f97316; --fd-accent-soft:rgba(249,115,22,.14);
  --fd-red:#ff6369; --fd-red-soft:rgba(255,99,105,.08); --fd-red-border:rgba(255,99,105,.26);
  --fd-amber:#ffb224; --fd-amber-soft:rgba(255,178,36,.07);
  --fd-green:#3dd68c;
  --fd-ease:cubic-bezier(.32,.72,0,1);
  font-family:var(--fd-sans); color:var(--fd-fg); font-size:14px; line-height:20px;
  -webkit-font-smoothing:antialiased; -moz-osx-font-smoothing:grayscale;
}
.fd-root *,.fd-root *::before,.fd-root *::after{box-sizing:border-box}
:where(.fd-root) button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
.fd-root :focus-visible{outline:2px solid var(--fd-accent);outline-offset:2px;border-radius:6px}

.fd-backdrop{position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.6);opacity:0;pointer-events:none;transition:opacity .2s ease}
.fd-backdrop[data-open="true"]{opacity:1;pointer-events:auto}

.fd-panel{position:fixed;top:0;right:0;bottom:0;z-index:50;width:100vw;height:100vh;height:100dvh;
  display:flex;flex-direction:column;background:var(--fd-bg);
  border-left:1px solid var(--fd-border);box-shadow:-32px 0 64px rgba(0,0,0,.55);
  transform:translateX(100%);visibility:hidden;
  transition:transform .32s var(--fd-ease),width .25s var(--fd-ease),visibility 0s linear .32s}
.fd-panel[data-open="true"]{transform:none;visibility:visible;transition:transform .32s var(--fd-ease),width .25s var(--fd-ease)}
@media (min-width:640px){
  .fd-panel{width:min(720px,94vw)}
  .fd-panel[data-wide="true"]{width:min(1120px,96vw)}
}
@media (prefers-reduced-motion:reduce){.fd-panel,.fd-backdrop,.fd-acc-body{transition:none!important}}

.fd-cq{container-type:inline-size;container-name:fd;display:flex;flex-direction:column;min-height:0;flex:1}

/* top bar */
.fd-top{display:flex;align-items:center;gap:8px;height:56px;flex-shrink:0;padding:0 10px 0 16px;
  padding-top:env(safe-area-inset-top);border-bottom:1px solid var(--fd-border)}
.fd-crumbs{display:flex;align-items:center;gap:6px;min-width:0;flex:1;font-size:13px;color:var(--fd-muted)}
.fd-crumbs .fd-sep{color:var(--fd-subtle);flex-shrink:0}
.fd-crumb-id{font-family:var(--fd-mono);color:var(--fd-fg);flex-shrink:0}
.fd-actions{display:flex;align-items:center;gap:4px;flex-shrink:0}
.fd-vr{width:1px;height:20px;background:var(--fd-border);margin:0 4px}

.fd-trunc{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fd-mono{font-family:var(--fd-mono)}
.fd-root .fd-only-wide,.fd-root .fd-only-desktop{display:none}
@container fd (min-width:520px){
  .fd-root .fd-only-wide{display:inline-flex}
  .fd-root .fd-only-narrow{display:none}
}
@media (min-width:640px){.fd-root .fd-only-desktop{display:inline-flex}}

/* scroll body — the whole drawer clips horizontally, so no section can
   push content past the edge; each section is min-width:0 and wraps. */
.fd-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;
  padding:20px 16px calc(32px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:16px}
@container fd (min-width:520px){.fd-body{padding:28px 24px 40px;gap:20px}}
.fd-body>*{flex-shrink:0}
.fd-panel:focus{outline:none}
.fd-alert-icon{color:var(--fd-red);margin-top:1px}

/* title */
.fd-title{display:flex;flex-direction:column;gap:8px;min-width:0}
.fd-h1{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.02em}
@container fd (min-width:520px){.fd-h1{font-size:24px;line-height:32px}}
.fd-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;color:var(--fd-muted);font-size:13px;min-width:0}

/* buttons */
.fd-icon-btn{display:inline-flex;align-items:center;justify-content:center;position:relative;
  width:32px;height:32px;border-radius:6px;color:var(--fd-muted);transition:background .15s,color .15s}
.fd-icon-btn:hover{background:var(--fd-hover);color:var(--fd-fg)}
.fd-icon-btn:active{background:var(--fd-active)}
.fd-icon-btn[aria-pressed="true"]{color:var(--fd-fg);background:var(--fd-active)}
.fd-icon-btn:disabled{opacity:.35;cursor:not-allowed;background:none}
.fd-icon-btn[data-done="true"]{color:var(--fd-green)}
.fd-badge{position:absolute;top:2px;right:1px;min-width:15px;height:15px;padding:0 4px;border-radius:999px;
  background:var(--fd-red);color:#fff;font-size:10px;line-height:15px;font-weight:600;text-align:center;font-family:var(--fd-sans)}
.fd-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;
  border-radius:6px;font-size:14px;font-weight:500;white-space:nowrap;border:1px solid var(--fd-border-2)!important;
  transition:background .15s,border-color .15s;flex-shrink:0}
.fd-btn:hover{background:var(--fd-hover);border-color:rgba(255,255,255,.22)!important}
.fd-btn-primary{background:var(--fd-fg)!important;color:#0a0a0a!important;border-color:var(--fd-fg)!important}
.fd-btn-primary:hover{background:#cfcfcf!important}
.fd-btn-danger{border-color:var(--fd-red-border)!important;color:var(--fd-red)!important}
.fd-btn-danger:hover{background:var(--fd-red-soft)!important}
.fd-btn-sm{height:28px;padding:0 10px;font-size:13px}

/* status */
.fd-status{display:inline-flex;align-items:center;gap:7px;font-weight:500;color:var(--fd-fg)}
.fd-dot{width:8px;height:8px;border-radius:999px;flex-shrink:0}
.fd-dot[data-s="ready"]{background:var(--fd-green)}
.fd-dot[data-s="failed"]{background:var(--fd-red)}
.fd-dot[data-s="building"]{background:var(--fd-amber);animation:fd-pulse 1.4s ease-in-out infinite}
.fd-dot[data-s="queued"],.fd-dot[data-s="canceled"]{background:var(--fd-subtle)}
@keyframes fd-pulse{50%{opacity:.35}}
.fd-chip{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;
  border:1px solid var(--fd-border-2);font-size:12px;font-weight:500;color:var(--fd-fg);flex-shrink:0}

/* card / overview */
.fd-card{border:1px solid var(--fd-border);border-radius:12px;background:var(--fd-bg-2);min-width:0;overflow:hidden}
.fd-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:18px 24px;padding:18px 16px;margin:0}
@container fd (min-width:440px){.fd-grid{grid-template-columns:repeat(2,minmax(0,1fr));padding:20px}}
@container fd (min-width:820px){.fd-grid{grid-template-columns:repeat(3,minmax(0,1fr));padding:24px}}
.fd-field{min-width:0;display:flex;flex-direction:column;gap:4px}
.fd-field dt{font-size:13px;color:var(--fd-muted)}
.fd-field dd{margin:0;min-width:0;display:flex;align-items:center;gap:6px;color:var(--fd-fg);overflow:hidden}
.fd-field dd .fd-trunc{min-width:0}
.fd-span{grid-column:1/-1}
.fd-link{color:var(--fd-fg);text-decoration:none}
.fd-link:hover{text-decoration:underline;text-underline-offset:3px}
.fd-strike{color:var(--fd-subtle)}
.fd-ico-muted{color:var(--fd-subtle)}

/* alert */
.fd-alert{display:flex;gap:12px;align-items:flex-start;padding:14px 16px;border-radius:12px;
  border:1px solid var(--fd-red-border);background:var(--fd-red-soft);min-width:0;overflow-wrap:anywhere}
.fd-alert-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.fd-alert-title{font-weight:600;color:var(--fd-red)}
.fd-alert-msg{font-family:var(--fd-mono);font-size:12.5px;line-height:18px;color:var(--fd-fg);overflow-wrap:anywhere}
.fd-alert-cta{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}

/* accordion */
.fd-acc{border:1px solid var(--fd-border);border-radius:12px;background:var(--fd-bg-2);min-width:0;overflow:hidden;scroll-margin-top:16px}
.fd-acc-head{display:flex;align-items:center;gap:10px;width:100%;min-height:52px;padding:0 14px 0 12px;text-align:left;transition:background .15s;min-width:0}
.fd-acc-head:hover{background:var(--fd-hover)}
.fd-root .fd-acc-head:focus-visible{outline-offset:-2px;border-radius:12px}
.fd-chev{color:var(--fd-subtle);transition:transform .2s var(--fd-ease);flex-shrink:0}
.fd-acc[data-open="true"] .fd-chev{transform:rotate(90deg)}
.fd-acc-title{font-weight:500;flex:1;min-width:0}
.fd-acc-meta{display:flex;align-items:center;gap:8px;flex-shrink:0;color:var(--fd-muted);font-size:13px;font-family:var(--fd-mono);min-width:0}
.fd-acc-body{display:grid;grid-template-rows:0fr;transition:grid-template-rows .24s var(--fd-ease)}
.fd-acc[data-open="true"] .fd-acc-body{grid-template-rows:1fr}
.fd-acc-inner{min-height:0;min-width:0;overflow:hidden;visibility:hidden;transition:visibility 0s linear .24s}
.fd-acc[data-open="true"] .fd-acc-inner{visibility:visible;transition:none}
.fd-acc-content{border-top:1px solid var(--fd-border);min-width:0}

/* steps */
.fd-steps{list-style:none;margin:0;padding:6px 0}
.fd-step{display:flex;align-items:center;gap:12px;padding:9px 16px;min-width:0;position:relative}
.fd-step+.fd-step::before{content:"";position:absolute;left:25px;top:-9px;height:18px;width:1px;background:var(--fd-border-2)}
.fd-step-label{flex:1;min-width:0}
.fd-step[data-s="pending"] .fd-step-label,.fd-step[data-s="skipped"] .fd-step-label{color:var(--fd-subtle)}
.fd-step[data-s="failed"] .fd-step-label{color:var(--fd-red)}
.fd-step-dur{font-family:var(--fd-mono);font-size:12.5px;color:var(--fd-muted);flex-shrink:0}
.fd-sicon{width:20px;height:20px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;background:var(--fd-bg-2);position:relative;z-index:1}
.fd-sicon[data-s="success"]{color:var(--fd-green);box-shadow:inset 0 0 0 1px rgba(61,214,140,.35)}
.fd-sicon[data-s="failed"]{color:var(--fd-red);box-shadow:inset 0 0 0 1px var(--fd-red-border)}
.fd-sicon[data-s="running"]{color:var(--fd-amber)}
.fd-sicon[data-s="pending"],.fd-sicon[data-s="skipped"]{box-shadow:inset 0 0 0 1px var(--fd-border-2);color:var(--fd-subtle)}
.fd-checks{list-style:none;margin:0;padding:10px 16px 14px;border-top:1px solid var(--fd-border);display:flex;flex-direction:column;gap:8px}
.fd-check{display:flex;align-items:center;gap:10px;min-width:0;font-size:13px}
.fd-check-detail{margin-left:auto;color:var(--fd-muted);font-family:var(--fd-mono);font-size:12px;flex-shrink:0}

/* cutover */
.fd-cut{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 20px;padding:16px}
@container fd (min-width:560px){.fd-cut{grid-template-columns:repeat(4,minmax(0,1fr))}}
.fd-cut-cell{min-width:0;display:flex;flex-direction:column;gap:4px}
.fd-cut-cell dt{font-size:12px;color:var(--fd-muted)}
.fd-cut-cell dd{margin:0;min-width:0;font-size:13px;overflow-wrap:anywhere}
.fd-cut-verdict{margin-top:2px}
.fd-cut-actions{display:flex;flex-wrap:wrap;gap:8px;padding:0 16px 16px}

/* code blocks */
.fd-code-wrap{padding:14px 16px 16px;display:flex;flex-direction:column;gap:14px;min-width:0}
.fd-code-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:13px;color:var(--fd-muted)}
.fd-code-head>span:first-child{min-width:0;overflow-wrap:anywhere}
.fd-code{margin:0;max-height:220px;overflow:auto;padding:10px 12px;border-radius:8px;border:1px solid var(--fd-border);
  background:#050505;font-family:var(--fd-mono);font-size:12.5px;line-height:20px;color:#cfcfcf;
  white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0}
.fd-code .fd-prompt{color:var(--fd-subtle);user-select:none}

/* logs */
.fd-logbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--fd-border)}
.fd-search{position:relative;flex:1 1 100%;min-width:0;display:flex;align-items:center}
@container fd (min-width:600px){.fd-search{flex:1 1 220px}}
.fd-search svg{position:absolute;left:10px;color:var(--fd-subtle);pointer-events:none}
.fd-search input{width:100%;min-width:0;height:32px;padding:0 56px 0 32px;border-radius:6px;border:1px solid var(--fd-border-2);
  background:var(--fd-bg);color:var(--fd-fg);font:inherit;font-size:13px;outline:none;transition:border-color .15s,box-shadow .15s}
.fd-search input::placeholder{color:var(--fd-subtle)}
.fd-search input:focus{border-color:rgba(255,255,255,.3);box-shadow:0 0 0 3px var(--fd-accent-soft)}
.fd-kbd{position:absolute;right:8px;font-family:var(--fd-mono);font-size:11px;color:var(--fd-subtle);
  border:1px solid var(--fd-border-2);border-radius:4px;padding:0 5px;line-height:18px;pointer-events:none}
.fd-logtools{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:1 1 100%;min-width:0}
@container fd (min-width:600px){.fd-logtools{flex:0 0 auto}}
.fd-seg{display:inline-flex;padding:2px;border-radius:8px;border:1px solid var(--fd-border);background:var(--fd-bg);min-width:0;flex-wrap:wrap}
.fd-seg button{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 9px;border-radius:6px;font-size:13px;color:var(--fd-muted);white-space:nowrap;transition:background .15s,color .15s}
.fd-seg button:hover{color:var(--fd-fg)}
.fd-seg button[aria-pressed="true"]{background:var(--fd-active);color:var(--fd-fg)}
.fd-seg .fd-count{font-family:var(--fd-mono);font-size:12px;color:var(--fd-subtle)}
.fd-seg button[aria-pressed="true"] .fd-count{color:var(--fd-muted)}
.fd-tools{display:flex;align-items:center;gap:2px;flex-wrap:wrap}

.fd-logwrap{position:relative}
.fd-log{max-height:min(62vh,560px);overflow:auto;background:#000;padding:8px 0;font-family:var(--fd-mono);font-size:12.5px;line-height:20px;overscroll-behavior:contain}
.fd-panel[data-wide="true"] .fd-log{max-height:min(70vh,720px)}
.fd-log[data-wrap="false"] .fd-lines{width:max-content;min-width:100%}
.fd-line{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:14px;padding:0 16px 0 14px;border-left:2px solid transparent}
.fd-line:hover{background:rgba(255,255,255,.035)}
.fd-line[data-l="error"]{background:var(--fd-red-soft);border-left-color:var(--fd-red)}
.fd-line[data-l="error"] .fd-text{color:#ffb3b5}
.fd-line[data-l="warn"]{background:var(--fd-amber-soft);border-left-color:var(--fd-amber)}
.fd-line[data-l="warn"] .fd-text{color:#ffe0a3}
.fd-gutter{color:#4a4a4a;user-select:none;text-align:right;font-variant-numeric:tabular-nums;min-width:3ch}
.fd-time{color:var(--fd-subtle);user-select:none;font-variant-numeric:tabular-nums;min-width:6.5ch;text-align:right}
.fd-text{color:#d4d4d4;min-width:0}
.fd-log[data-wrap="true"] .fd-text{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.fd-log[data-wrap="false"] .fd-text{white-space:pre}
.fd-mark{background:var(--fd-accent-soft);color:#ffd2ad;border-radius:2px;box-shadow:0 0 0 1px rgba(249,115,22,.35)}
.fd-empty{padding:36px 16px;text-align:center;color:var(--fd-muted);font-family:var(--fd-sans);font-size:13px}
.fd-jump{position:absolute;right:14px;bottom:14px;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;
  background:#1a1a1a!important;border:1px solid var(--fd-border-2)!important;font-size:12.5px;font-weight:500;box-shadow:0 8px 24px rgba(0,0,0,.5)}
.fd-jump:hover{background:#222!important}
.fd-logfoot{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;border-top:1px solid var(--fd-border);font-size:12px;color:var(--fd-subtle);font-family:var(--fd-mono)}
.fd-logfoot .fd-e{color:var(--fd-red)} .fd-logfoot .fd-w{color:var(--fd-amber)}
.fd-spin{animation:fd-spin .8s linear infinite}
@keyframes fd-spin{to{transform:rotate(360deg)}}
`;

/* ═══════════════════════════════ Utils ═══════════════════════════════ */

const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');

const fmtDuration = (ms?: number) => {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const timeAgo = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const t = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(t.current), []);
  const copy = useCallback(async (key: string, text: string) => {
    await copyText(text);
    setCopied(key);
    window.clearTimeout(t.current);
    t.current = window.setTimeout(() => setCopied(null), 1600);
  }, []);
  return { copied, copy };
}

const ERROR_RE = /(\berror\b|\bfailed\b|ERR!|✖|Type error|exit code [1-9])/i;
const WARN_RE = /(\bwarn(ing)?\b|⚠|\bdeprecated\b)/i;
const LINE_RE = /^#\d+\s+(\d+\.\d+)\s?(.*)$/;

/* ═══════════════════════════════ Icons ═══════════════════════════════ */

const P = {
  x: 'M18 6 6 18M6 6l12 12',
  copy: 'M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1ZM16 9V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3',
  check: 'M20 6 9 17l-5-5',
  download: 'M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14',
  wrap: 'M4 6h16M4 12h13a3 3 0 0 1 0 6h-3m0 0 2-2m-2 2 2 2M4 18h6',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v4l2.5 2.5',
  arrowDown: 'M12 5v14m0 0-6-6m6 6 6-6',
  search: 'm20 20-4-4m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  chev: 'm9 6 6 6-6 6',
  alert: 'M12 8v5m0 3.5v.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  external: 'M14 4h6v6m0-6-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  branch: 'M6 3v12m12-6a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 0a9 9 0 0 1-9 9M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  commit: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM3 12h5.5m7 0H21',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3.5 9h17M3.5 15h17M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  shrink: 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7',
  terminal: 'm5 7 5 5-5 5m7 0h7',
  repo: 'M5 19V5a2 2 0 0 1 2-2h12v15H7a2 2 0 0 0-2 2Zm0 0a2 2 0 0 0 2 2h12',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0',
  shield: 'M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6l-7-3Z',
} as const;

function Icon({
  d,
  size = 16,
  className,
  style,
}: {
  d: keyof typeof P;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={{ flexShrink: 0, ...style }}
      aria-hidden
    >
      <path d={P[d]} />
    </svg>
  );
}

const Spinner = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" className="fd-spin" aria-hidden style={{ flexShrink: 0 }}>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".2" strokeWidth="2.5" fill="none" />
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinecap="round" />
  </svg>
);

/* ═══════════════════════════ Tooltip (portal, never clipped) ═══════════════ */

const TT_STYLE: CSSProperties = {
  position: 'fixed',
  zIndex: 1000,
  pointerEvents: 'none',
  whiteSpace: 'nowrap',
  padding: '5px 9px',
  borderRadius: 6,
  background: '#1a1a1a',
  color: '#ededed',
  border: '1px solid rgba(255,255,255,.12)',
  boxShadow: '0 8px 24px rgba(0,0,0,.45)',
  fontSize: 12,
  lineHeight: '16px',
  fontWeight: 500,
  fontFamily: 'var(--font-geist-sans, var(--font-sans, "Geist", "Inter", system-ui, sans-serif))',
};

function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null);

  const place = () => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = r.top < 52;
    const x = Math.min(Math.max(r.left + r.width / 2, 72), window.innerWidth - 72);
    setPos({ x, y: below ? r.bottom + 8 : r.top - 8, below });
  };
  const show = (delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(place, delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setPos(null);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!pos) return;
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [pos]);
  // keep the label fresh (e.g. "Copied") while visible
  useEffect(() => {
    if (pos) place();
  }, [label]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <span
      ref={ref}
      style={{ display: 'inline-flex' }}
      onPointerEnter={(e) => e.pointerType === 'mouse' && show(220)}
      onPointerLeave={hide}
      onFocus={(e) => (e.target as HTMLElement).matches(':focus-visible') && show(0)}
      onBlur={hide}
    >
      {children}
      {pos
        ? createPortal(
            <span
              role="tooltip"
              style={{ ...TT_STYLE, left: pos.x, top: pos.y, transform: `translate(-50%, ${pos.below ? '0' : '-100%'})` }}
            >
              {label}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}

function IconBtn({
  icon,
  label,
  onClick,
  pressed,
  done,
  badge,
  disabled,
  className,
}: {
  icon: keyof typeof P;
  label: string;
  onClick?: () => void;
  pressed?: boolean;
  done?: boolean;
  badge?: number;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Tooltip label={done ? 'Copied' : label}>
      <button
        type="button"
        className={cx('fd-icon-btn', className)}
        aria-label={label}
        aria-pressed={pressed}
        data-done={done || undefined}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon d={done ? 'check' : icon} />
        {!!badge && <span className="fd-badge">{badge}</span>}
      </button>
    </Tooltip>
  );
}

/* ═══════════════════════════ Building blocks ═══════════════════════════ */

const STATUS_LABEL: Record<DeploymentStatus, string> = {
  queued: 'Queued',
  building: 'Building',
  ready: 'Ready',
  failed: 'Error',
  canceled: 'Canceled',
};

/** The failure class, into what a person says: which machinery broke. */
const FAILURE_CLASS_LABEL: Record<string, string> = {
  build: 'Build',
  docker: 'Docker',
  health: 'Health',
  routing: 'Routing',
  promotion: 'Promotion',
  resource: 'Resources',
  env_validation: 'Environment',
  worker_interrupted: 'Interrupted',
  unknown: 'Unknown',
};

const Status = ({ s }: { s: DeploymentStatus }) => (
  <span className="fd-status">
    <span className="fd-dot" data-s={s} />
    {STATUS_LABEL[s]}
  </span>
);

function StepIcon({ s }: { s: StepStatus }) {
  return (
    <span className="fd-sicon" data-s={s}>
      {s === 'success' && <Icon d="check" size={12} />}
      {s === 'failed' && <Icon d="x" size={12} />}
      {s === 'running' && <Spinner size={12} />}
    </span>
  );
}

function Accordion({
  id,
  title,
  meta,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  meta?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section id={id} className="fd-acc" data-open={open}>
      <button
        type="button"
        className="fd-acc-head"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        onClick={onToggle}
      >
        <Icon d="chev" className="fd-chev" />
        <span className="fd-acc-title fd-trunc">{title}</span>
        {meta && <span className="fd-acc-meta">{meta}</span>}
      </button>
      <div className="fd-acc-body" id={`${id}-body`} role="region" aria-label={title}>
        <div className="fd-acc-inner" aria-hidden={!open}>
          <div className="fd-acc-content">{children}</div>
        </div>
      </div>
    </section>
  );
}

function Field({ label, children, span }: { label: string; children: ReactNode; span?: boolean }) {
  return (
    <div className={cx('fd-field', span && 'fd-span')}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function highlight(text: string, q: string): ReactNode {
  if (!q) return text;
  const re = new RegExp(`(${q.replace(/[.*+?^$()|[\]\\]/g, '\\$&')})`, 'ig');
  return text.split(re).map((part, i) =>
    i % 2 ? <mark key={i} className="fd-mark">{part}</mark> : part,
  );
}

function parseFailedCommand(raw: string) {
  const body = raw.replace(/^Command failed:\s*/i, '');
  const cut = body.search(/\s#\d+\s/);
  const command = (cut > -1 ? body.slice(0, cut) : body).trim();
  const output =
    cut > -1
      ? body
          .slice(cut)
          .split(/\s(?=#\d+\s)/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
  return { command, output };
}

/* ═══════════════════════════ Log viewer ═══════════════════════════ */

type Level = 'error' | 'warn' | 'info';
type Line = { n: number; raw: string; time?: string; msg: string; level: Level };
type Filter = 'all' | 'warn' | 'error';

function LogViewer({
  logs,
  failed,
  building,
  fileName,
  searchRef,
}: {
  logs: string[];
  failed: boolean;
  building: boolean;
  fileName: string;
  searchRef: Ref<HTMLInputElement>;
}) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [wrap, setWrap] = useState(true);
  const [times, setTimes] = useState(true);
  const [atBottom, setAtBottom] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const { copied, copy } = useCopy();

  const lines = useMemo<Line[]>(
    () =>
      logs.map((raw, i) => {
        const m = raw.match(LINE_RE);
        const msg = m ? m[2] : raw;
        const level: Level = ERROR_RE.test(msg) ? 'error' : WARN_RE.test(msg) ? 'warn' : 'info';
        return { n: i + 1, raw, time: m?.[1], msg, level };
      }),
    [logs],
  );

  const counts = useMemo(
    () => ({
      error: lines.filter((l) => l.level === 'error').length,
      warn: lines.filter((l) => l.level === 'warn').length,
    }),
    [lines],
  );

  const visible = useMemo(() => {
    const needle = q.toLowerCase();
    return lines.filter(
      (l) => (filter === 'all' || l.level === filter) && (!needle || l.raw.toLowerCase().includes(needle)),
    );
  }, [lines, filter, q]);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [visible.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const onScroll = () => {
    const el = box.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 32);
  };

  const errorText = () => lines.filter((l) => l.level === 'error').map((l) => l.raw).join('\n');

  return (
    <>
      <div className="fd-logbar">
        <label className="fd-search">
          <Icon d="search" size={14} />
          <input
            ref={searchRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search logs"
            aria-label="Search logs"
            onKeyDown={(e) =>
              e.key === 'Escape' &&
              (e.stopPropagation(), setQ(''))
            }
          />
          <span className="fd-kbd">{q ? visible.length : '/'}</span>
        </label>

        <div className="fd-logtools">
          <div className="fd-seg" role="group" aria-label="Filter log level">
            <button
              type="button"
              aria-pressed={filter === 'all'}
              onClick={() => setFilter('all')}
            >
              All <span className="fd-count">{lines.length}</span>
            </button>
            <button
              type="button"
              aria-pressed={filter === 'warn'}
              onClick={() => setFilter('warn')}
              aria-label={`Warnings (${counts.warn})`}
            >
              <span className="fd-dot" style={{ background: 'var(--fd-amber)', width: 6, height: 6 }} />
              <span className="fd-only-wide">Warnings</span> <span className="fd-count">{counts.warn}</span>
            </button>
            <button
              type="button"
              aria-pressed={filter === 'error'}
              onClick={() => setFilter('error')}
              aria-label={`Errors (${counts.error})`}
            >
              <span className="fd-dot" style={{ background: 'var(--fd-red)', width: 6, height: 6 }} />
              <span className="fd-only-wide">Errors</span> <span className="fd-count">{counts.error}</span>
            </button>
          </div>

          <div className="fd-tools">
            <IconBtn
              icon="wrap"
              label={wrap ? 'Disable line wrap' : 'Wrap lines'}
              pressed={wrap}
              onClick={() => setWrap((v) => !v)}
            />
            <IconBtn
              icon="clock"
              label={times ? 'Hide timestamps' : 'Show timestamps'}
              pressed={times}
              onClick={() => setTimes((v) => !v)}
            />
            <IconBtn
              icon="copy"
              label={`Copy errors (${counts.error})`}
              badge={counts.error}
              disabled={!counts.error}
              done={copied === 'err'}
              onClick={() => copy('err', errorText())}
            />
            <IconBtn
              icon="terminal"
              label="Copy visible lines"
              done={copied === 'vis'}
              onClick={() => copy('vis', visible.map((l) => l.raw).join('\n'))}
            />
            <IconBtn
              icon="download"
              label="Download full log"
              onClick={() => downloadText(fileName, logs.join('\n'))}
            />
          </div>
        </div>
      </div>

      <div className="fd-logwrap">
        <div
          ref={box}
          className="fd-log"
          data-wrap={wrap}
          onScroll={onScroll}
          role="log"
          aria-live={building ? 'polite' : 'off'}
        >
          {visible.length === 0 ? (
            <div className="fd-empty">No log lines match the current filters.</div>
          ) : (
            <div className="fd-lines">
              {visible.map((l) => (
                <div key={l.n} className="fd-line" data-l={l.level}>
                  {times ? (
                    <span className="fd-time">{l.time ? `${l.time}s` : ''}</span>
                  ) : (
                    <span className="fd-gutter">{l.n}</span>
                  )}
                  <span className="fd-text">{highlight(l.msg, q)}</span>
                </div>
              ))}
              {building && filter === 'all' && !q && (
                <div className="fd-line">
                  <span className="fd-time" />
                  <span className="fd-text" style={{ color: 'var(--fd-muted)' }}>
                    <Spinner size={12} />
                  </span>
                </div>
              )}
              {failed && filter === 'all' && !q && (
                <div className="fd-line" data-l="error">
                  <span className="fd-time" />
                  <span className="fd-text">Build process exited with a non-zero status.</span>
                </div>
              )}
            </div>
          )}
        </div>
        {!atBottom && (
          <button
            type="button"
            className="fd-jump"
            onClick={() => box.current?.scrollTo({ top: box.current.scrollHeight, behavior: 'smooth' })}
          >
            <Icon d="arrowDown" size={14} /> Latest
          </button>
        )}
      </div>

      <div className="fd-logfoot">
        <span className="fd-trunc">{visible.length} / {lines.length} lines</span>
        <span style={{ display: 'flex', gap: 12, flexShrink: 0 }}>
          <span className="fd-e">{counts.error} errors</span>
          <span className="fd-w">{counts.warn} warnings</span>
        </span>
      </div>
    </>
  );
}

/* ═══════════════════════════ Panel ═══════════════════════════ */

export function DeploymentDetailsPanel({
  deployment: d,
  open,
  onClose,
  onRedeploy,
  onCancel,
  onFinalize,
  onRetry,
  onPromote,
}: DeploymentDetailsPanelProps) {
  const [wide, setWide] = useState(false);
  const [sections, setSections] = useState({
    overview: true,
    steps: true,
    cutover: true,
    error: true,
    logs: true,
  });
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const { copied, copy } = useCopy();

  const sha = (d.commitSha || d.id).slice(0, 7);
  const failed = d.status === 'failed';
  const queued = d.status === 'queued';
  const building = d.status === 'building';
  const deploying = d.status === 'building' && d.cutover != null;
  const stuck = d.cutover?.verdict === 'stuck';
  const toggle = (k: keyof typeof sections) => setSections((s) => ({ ...s, [k]: !s[k] }));

  const parsedError = useMemo(
    () => (d.failedCommand ? parseFailedCommand(d.failedCommand) : null),
    [d.failedCommand],
  );
  const errorMessage = useMemo(() => {
    if (d.errorMessage) return d.errorMessage;
    const last = [...d.logs].reverse().find((l) => ERROR_RE.test(l));
    return last?.replace(LINE_RE, '$2') ?? 'The build exited with a non-zero status.';
  }, [d.errorMessage, d.logs]);

  // Esc to close, "/" to search, lock page scroll while open
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      const typing = (e.target as HTMLElement)?.closest('input,textarea,[contenteditable]');
      if (e.key === '/' && !typing) {
        e.preventDefault();
        setSections((s) => ({ ...s, logs: true }));
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }));
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  const viewLogs = () => {
    setSections((s) => ({ ...s, logs: true }));
    requestAnimationFrame(() =>
      document.getElementById('fd-logs')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    );
  };

  const stepsDone = d.steps.filter((s) => s.status === 'success').length;
  const failedStep = d.steps.find((s) => s.status === 'failed');
  const cutoverStuck = stuck;

  return (
    <div className="fd-root">
      <style>{CSS}</style>
      <div className="fd-backdrop" data-open={open} onClick={onClose} aria-hidden />

      <aside
        ref={panelRef}
        tabIndex={-1}
        className="fd-panel"
        data-open={open}
        data-wide={wide}
        role="dialog"
        aria-modal="true"
        aria-label={`Deployment ${sha}`}
      >
        <div className="fd-cq">
          {/* ── Top bar ── */}
          <header className="fd-top">
            <nav className="fd-crumbs" aria-label="Breadcrumb">
              <span className="fd-trunc">{d.project}</span>
              <span className="fd-sep">/</span>
              <span className="fd-only-wide">Deployments</span>
              <span className="fd-sep fd-only-wide">/</span>
              <span className="fd-crumb-id">{sha}</span>
              <IconBtn icon="copy" label="Copy deployment ID" done={copied === 'id'} onClick={() => copy('id', d.id)} />
            </nav>

            <div className="fd-actions">
              {onRedeploy && (
                <>
                  <button type="button" className="fd-btn fd-btn-sm fd-only-wide" onClick={() => onRedeploy(d)}>
                    <Icon d="refresh" size={14} /> Redeploy
                  </button>
                  <IconBtn icon="refresh" label="Redeploy" className="fd-only-narrow" onClick={() => onRedeploy(d)} />
                </>
              )}
              {d.url && d.status === 'ready' && (
                <IconBtn icon="external" label="Visit deployment" onClick={() => window.open(d.url, '_blank', 'noopener')} />
              )}
              <span className="fd-only-desktop">
                <IconBtn
                  icon={wide ? 'shrink' : 'expand'}
                  label={wide ? 'Collapse panel' : 'Expand panel'}
                  onClick={() => setWide((w) => !w)}
                />
              </span>
              <span className="fd-vr" />
              <Tooltip label="Close (Esc)">
                <button type="button" className="fd-icon-btn" aria-label="Close" onClick={onClose}>
                  <Icon d="x" />
                </button>
              </Tooltip>
            </div>
          </header>

          {/* ── Body ── */}
          <div className="fd-body">
            <div className="fd-title">
              <h1 className="fd-h1">Deployment Details</h1>
              <div className="fd-meta">
                <Status s={d.status} />
                <span className="fd-chip">{d.environment}</span>
                {d.triggerSource ? <span className="fd-chip">{d.triggerSource}</span> : null}
                {d.queuePosition != null && d.queuePosition > 0 ? (
                  <span className="fd-chip">position {d.queuePosition} in queue</span>
                ) : null}
                {d.failureClass ? (
                  <span className="fd-chip" title="The kind of failure, as the platform recorded it">
                    {d.failureClass === 'unknown' ? 'Failed' : FAILURE_CLASS_LABEL[d.failureClass] ?? d.failureClass}
                  </span>
                ) : null}
                {d.attempt != null && d.attempt > 1 ? (
                  <span className="fd-chip" title="Same row, next attempt — the queue's capped retry">
                    attempt {d.attempt}{d.maxAttempts ? ` of ${d.maxAttempts}` : ''}
                  </span>
                ) : null}
                <span className="fd-mono">{fmtDuration(d.durationMs)}</span>
                <span title={fmtDate(d.createdAt)}>{timeAgo(d.createdAt)}</span>
              </div>
            </div>

            {/* A waiting row: where it stands, what it is blocked on, and
                the one move that takes it off the lane without building. */}
            {queued && (
              <div className="fd-alert" role="alert" style={{ borderColor: 'var(--fd-amber)', background: 'var(--fd-amber-soft)' }}>
                <Icon d="clock" size={18} style={{ color: 'var(--fd-amber)' }} />
                <div className="fd-alert-body">
                  <span className="fd-alert-title" style={{ color: 'var(--fd-amber)' }}>
                    Waiting in the queue
                    {d.queuePosition != null && d.queuePosition > 1 ? ` — position ${d.queuePosition}` : ''}
                  </span>
                  <span className="fd-alert-msg" style={{ fontFamily: 'var(--fd-sans)', color: 'var(--fd-fg)' }}>
                    {d.waitingFor
                      ? `Blocked on ${d.waitingFor.deploymentId.slice(0, 8)} (${d.waitingFor.status}${
                          d.waitingFor.stage ? ` · ${d.waitingFor.stage}`
                        : ''}) — it moves the moment that settles.`
                      : 'The lane is free — the next queue tick starts this build.'}
                  </span>
                  {onCancel && (
                    <div className="fd-alert-cta">
                      <button type="button" className="fd-btn fd-btn-sm" onClick={() => onCancel(d)}>
                        <Icon d="x" size={14} /> Cancel this build
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* A cancel armed on a build still running: it takes effect at
                the next stage boundary, and the row says so on itself. */}
            {building && d.cancelRequestedAt && (
              <div className="fd-alert" role="alert" style={{ borderColor: 'var(--fd-amber)', background: 'var(--fd-amber-soft)' }}>
                <Icon d="clock" size={18} style={{ color: 'var(--fd-amber)' }} />
                <div className="fd-alert-body">
                  <span className="fd-alert-title" style={{ color: 'var(--fd-amber)' }}>
                    Cancel requested
                  </span>
                  <span className="fd-alert-msg" style={{ fontFamily: 'var(--fd-sans)', color: 'var(--fd-fg)' }}>
                    The build is still running — the stop takes effect at its next stage boundary, and production is untouched until then.
                  </span>
                </div>
              </div>
            )}

            {/* Failure alert: the outcome, the reason, and the moves */}
            {failed && (
              <div className="fd-alert" role="alert">
                <Icon d="alert" size={18} className="fd-alert-icon" />
                <div className="fd-alert-body">
                  <span className="fd-alert-title">
                    Build failed{failedStep ? ` at “${failedStep.label}”` : ''}
                  </span>
                  <span className="fd-alert-msg">{errorMessage}</span>
                  <div className="fd-alert-cta">
                    <button type="button" className="fd-btn fd-btn-sm fd-btn-primary" onClick={viewLogs}>
                      View build logs
                    </button>
                    <button
                      type="button"
                      className="fd-btn fd-btn-sm"
                      onClick={() => copy('msg', errorMessage)}
                    >
                      <Icon d={copied === 'msg' ? 'check' : 'copy'} size={14} />{' '}
                      {copied === 'msg' ? 'Copied' : 'Copy error'}
                    </button>
                    {onRetry && (
                      <button type="button" className="fd-btn fd-btn-sm" onClick={() => onRetry(d)}>
                        <Icon d="refresh" size={14} /> Retry
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* A blue-green candidate that verified and is holding: the
                owner's own button moves it. Production is untouched either
                way — promote flips, cancel discards the candidate. */}
            {deploying && d.stage === 'awaiting-promotion' && (
              <div className="fd-alert" role="alert" style={{ borderColor: 'var(--fd-green)', background: 'var(--fd-green-soft, rgba(61,214,140,.08))' }}>
                <Icon d="shield" size={18} style={{ color: 'var(--fd-green)' }} />
                <div className="fd-alert-body">
                  <span className="fd-alert-title" style={{ color: 'var(--fd-green)' }}>
                    Candidate verified — awaiting your call
                  </span>
                  <span className="fd-alert-msg" style={{ fontFamily: 'var(--fd-sans)', color: 'var(--fd-fg)' }}>
                    The new version passed every check and is running next to production, unrouted. Promote to flip the traffic, or discard it.
                  </span>
                  <div className="fd-alert-cta">
                    {onPromote && (
                      <button type="button" className="fd-btn fd-btn-sm fd-btn-primary" onClick={() => onPromote(d)}>
                        <Icon d="check" size={14} /> Promote to production
                      </button>
                    )}
                    {onCancel && (
                      <button type="button" className="fd-btn fd-btn-sm" onClick={() => onCancel(d)}>
                        <Icon d="x" size={14} /> Discard candidate
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* A cutover that is stuck: the panel says so and offers the move. */}
            {deploying && cutoverStuck && (
              <div className="fd-alert" role="alert" style={{ borderColor: 'var(--fd-amber)', background: 'var(--fd-amber-soft)' }}>
                <Icon d="shield" size={18} style={{ color: 'var(--fd-amber)' }} />
                <div className="fd-alert-body">
                  <span className="fd-alert-title" style={{ color: 'var(--fd-amber)' }}>
                    Cutover is stuck
                  </span>
                  <span className="fd-alert-msg" style={{ fontFamily: 'var(--fd-sans)', color: 'var(--fd-fg)' }}>
                    The new container has not answered within its startup budget. Finalize it, or cancel and keep the previous version.
                  </span>
                  <div className="fd-alert-cta">
                    {onFinalize && (
                      <button type="button" className="fd-btn fd-btn-sm fd-btn-primary" onClick={() => onFinalize(d)}>
                        <Icon d="check" size={14} /> Finalize cutover
                      </button>
                    )}
                    {onCancel && (
                      <button type="button" className="fd-btn fd-btn-sm fd-btn-danger" onClick={() => onCancel(d)}>
                        <Icon d="x" size={14} /> Cancel — keep old version
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            <Accordion
              id="fd-overview"
              title="Overview"
              open={sections.overview}
              onToggle={() => toggle('overview')}
              meta={<span className="fd-trunc" style={{ maxWidth: 140 }}>{d.id.slice(0, 14)}</span>}
            >
              <dl className="fd-grid">
                <Field label="Status"><Status s={d.status} /></Field>
                <Field label="Environment">{d.environment}</Field>
                <Field label="Duration"><span className="fd-mono">{fmtDuration(d.durationMs)}</span></Field>
                <Field label="Created"><span className="fd-trunc" title={new Date(d.createdAt).toISOString()}>{fmtDate(d.createdAt)}</span></Field>
                {d.triggerSource && <Field label="Trigger">{d.triggerSource}</Field>}
                {d.framework && <Field label="Framework">{d.framework}</Field>}
                {d.author && (
                  <Field label="Author">
                    <Icon d="user" size={14} className="fd-ico-muted" />
                    <span className="fd-trunc">{d.author}</span>
                  </Field>
                )}
                {d.retriedFrom && (
                  <Field label="Retry of"><span className="fd-mono fd-trunc">{d.retriedFrom.slice(0, 14)}</span></Field>
                )}
                {d.supersededBy && (
                  <Field label="Superseded by"><span className="fd-mono fd-trunc">{d.supersededBy.slice(0, 14)}</span></Field>
                )}
                <Field label="Source" span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, width: '100%' }}>
                    {d.repo && (
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
                        <Icon d="repo" size={14} className="fd-ico-muted" />
                        <span className="fd-trunc">{d.repo}</span>
                      </span>
                    )}
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
                      <Icon d="branch" size={14} className="fd-ico-muted" />
                      <span className="fd-mono fd-trunc">{d.branch ?? '—'}</span>
                    </span>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
                      <Icon d="commit" size={14} className="fd-ico-muted" />
                      <span className="fd-mono" style={{ flexShrink: 0 }}>{sha}</span>
                      {d.commitMessage && (
                        <span className="fd-trunc" style={{ color: 'var(--fd-muted)' }} title={d.commitMessage}>
                          {d.commitMessage}
                        </span>
                      )}
                      <IconBtn icon="copy" label="Copy commit SHA" done={copied === 'sha'} onClick={() => copy('sha', d.commitSha)} />
                    </span>
                  </div>
                </Field>
                <Field label={`Domains${d.domains?.length ? ` (${d.domains.length})` : ''}`} span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, width: '100%' }}>
                    {(d.domains?.length ? d.domains : ['—']).map((dom) => (
                      <span key={dom} style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
                        <Icon d="globe" size={14} className="fd-ico-muted" />
                        {d.status === 'ready' ? (
                          <a className="fd-link fd-trunc" href={`https://${dom}`} target="_blank" rel="noreferrer">{dom}</a>
                        ) : (
                          <span className="fd-trunc fd-strike" title={`${dom} — not assigned`}>{dom}</span>
                        )}
                      </span>
                    ))}
                  </div>
                </Field>
                {d.url && (
                  <Field label="URL" span>
                    <a className="fd-link fd-trunc" href={d.url} target="_blank" rel="noreferrer">
                      {d.url}
                    </a>
                  </Field>
                )}
              </dl>
            </Accordion>

            <Accordion
              id="fd-steps"
              title="Build steps"
              open={sections.steps}
              onToggle={() => toggle('steps')}
              meta={
                <>
                  {failed ? <Icon d="x" size={14} /> : building ? <Spinner /> : <Icon d="check" size={14} />}
                  <span>{stepsDone}/{d.steps.length}</span>
                </>
              }
            >
              <ol className="fd-steps">
                {d.steps.map((s) => (
                  <li key={s.id} className="fd-step" data-s={s.status}>
                    <StepIcon s={s.status} />
                    <span className="fd-step-label fd-trunc">{s.label}</span>
                    <span className="fd-step-dur">
                      {s.status === 'skipped' ? 'Skipped' : s.status === 'pending' ? '—' : fmtDuration(s.durationMs)}
                    </span>
                  </li>
                ))}
              </ol>
              {!!d.checks?.length && (
                <ul className="fd-checks">
                  {d.checks.map((c) => (
                    <li key={c.label} className="fd-check">
                      <span
                        className="fd-dot"
                        style={{
                          width: 6,
                          height: 6,
                          background:
                            c.status === 'passed'
                              ? 'var(--fd-green)'
                              : c.status === 'warning'
                                ? 'var(--fd-amber)'
                                : 'var(--fd-red)',
                        }}
                      />
                      <span className="fd-trunc">{c.label}</span>
                      {c.detail && <span className="fd-check-detail">{c.detail}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </Accordion>

            {/* The in-flight cutover: where the flip stands right now, and
                the two moves a person can make when it is stuck. */}
            {deploying && d.cutover && (
              <Accordion
                id="fd-cutover"
                title="Cutover"
                open={sections.cutover}
                onToggle={() => toggle('cutover')}
                meta={
                  <span style={{ color: cutoverStuck ? 'var(--fd-red)' : 'var(--fd-amber)' }}>
                    {cutoverStuck ? 'stuck' : 'progressing'} · {fmtDuration(d.cutover.waitingMs)}
                  </span>
                }
              >
                <dl className="fd-cut">
                  <div className="fd-cut-cell">
                    <dt>New container</dt>
                    <dd>{d.cutover.newContainer.healthy ? 'up and answering' : d.cutover.newContainer.running ? 'up, not answering yet' : 'down'}</dd>
                  </div>
                  <div className="fd-cut-cell">
                    <dt>Old version</dt>
                    <dd>{d.cutover.oldStillServing ? 'still serving' : 'no longer serving'}</dd>
                  </div>
                  <div className="fd-cut-cell">
                    <dt>In cutover</dt>
                    <dd>{fmtDuration(d.cutover.waitingMs)}</dd>
                  </div>
                  <div className="fd-cut-cell">
                    <dt>Verdict</dt>
                    <dd style={{ color: cutoverStuck ? 'var(--fd-red)' : 'var(--fd-green)', fontWeight: 500 }}>
                      {cutoverStuck ? 'stuck' : 'progressing'}
                    </dd>
                  </div>
                </dl>
                <div className="fd-cut-actions">
                  {onFinalize && (
                    <button type="button" className="fd-btn fd-btn-sm" onClick={() => onFinalize(d)}>
                      <Icon d="check" size={14} /> Finalize cutover
                    </button>
                  )}
                  {onCancel && (
                    <button type="button" className="fd-btn fd-btn-sm fd-btn-danger" onClick={() => onCancel(d)}>
                      <Icon d="x" size={14} /> Cancel — keep old version
                    </button>
                  )}
                </div>
              </Accordion>
            )}

            {failed && parsedError && (
              <Accordion
                id="fd-error"
                title="Failed command"
                open={sections.error}
                onToggle={() => toggle('error')}
                meta={<span style={{ color: 'var(--fd-red)' }}>exit 1</span>}
              >
                <div className="fd-code-wrap">
                  <div>
                    <div className="fd-code-head">
                      <span>Command</span>
                      <IconBtn icon="copy" label="Copy command" done={copied === 'cmd'} onClick={() => copy('cmd', parsedError.command)} />
                    </div>
                    <pre className="fd-code">
                      <span className="fd-prompt">$ </span>
                      {parsedError.command}
                    </pre>
                  </div>
                  {parsedError.output.length > 0 && (
                    <div>
                      <div className="fd-code-head">
                        <span>Output · last {Math.min(8, parsedError.output.length)} of {parsedError.output.length}</span>
                        <IconBtn icon="copy" label="Copy raw output" done={copied === 'raw'} onClick={() => copy('raw', d.failedCommand ?? '')} />
                      </div>
                      <pre className="fd-code" style={{ color: 'var(--fd-muted)' }}>
                        {parsedError.output.slice(-8).join('\n')}
                      </pre>
                    </div>
                  )}
                </div>
              </Accordion>
            )}

            <Accordion
              id="fd-logs"
              title="Build logs"
              open={sections.logs}
              onToggle={() => toggle('logs')}
              meta={
                <>
                  {building && <Spinner />}
                  <span style={{ color: failed ? 'var(--fd-red)' : undefined }}>{fmtDuration(d.durationMs)}</span>
                </>
              }
            >
              <LogViewer
                logs={d.logs}
                failed={failed}
                building={building}
                searchRef={searchRef}
                fileName={`${d.project}-${sha}.log`}
              />
            </Accordion>
          </div>
        </div>
      </aside>
    </div>
  );
}

export default DeploymentDetailsPanel;
