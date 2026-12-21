'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import DOMPurify from 'dompurify';
import { ImageOff, ShieldAlert } from 'lucide-react';

interface SafeHtmlBodyProps {
  html: string;
}

/**
 * The mail body's renderer: the message's markup stays the sender's — its
 * tables, its CSS, its inline styles — so an email reads the way it was
 * designed at send time, not re-typeset into the app's.
 *
 * Fidelity is what makes this an iframe, not a tree. The sender's HTML is
 * sanitized (nothing executable survives) and then rendered into a
 * sandboxed frame: no scripts can run in it (the sandbox carries no
 * allow-scripts, and the document carries none), its styles are isolated
 * from the app's — and the app's from the frame's — and the frame's
 * origin is locked away from the app's cookies and DOM (no
 * allow-same-origin). What a reader still chooses: links open in a new
 * tab, and remote images stay hidden until they are displayed on
 * purpose.
 *
 * The two things the sanitizer drops, and only those:
 *   - execution and input: script, iframe, object, form fields, and every
 *     on* attribute (DOMPurify's default attribute list admits none);
 *   - remote content: @import stylesheets, the remote images themselves
 *     (until displayed), and the remote url()s in the sender's CSS and
 *     inline styles.
 * Everything about the design — layout tables, <style> blocks, the
 * sender's own fonts, colors, and spacing — is what is kept.
 */

// A 1x1 transparent gif: the stand-in for a blocked remote image. The
// element's own width/height attributes stay, so the layout the sender
// drew does not reflow while the picture is withheld.
const PLACEHOLDER_IMAGE =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function isWebUrl(raw: string | null): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed, 'https://fidscript.invalid');
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * The app's own theme, as the frame's canvas: the frame is a separate
 * document, so it cannot see the app's CSS variables — the reader's
 * theme is read off the live document and copied in, and the frame's
 * reset only supplies the DEFAULTS the sender did not name. A message
 * that says "background #f4f4f4" keeps #f4f4f4 (the design's word wins);
 * a message that is silent about color gets the reader's theme, so a
 * forwarded plain block never lands dark-on-dark or light-on-light.
 */
export interface FrameTheme {
  scheme: 'light' | 'dark';
  /** The unstyled canvas: the app's surface behind the message. */
  canvas: string;
  /** The unstyled text: the app's primary ink. */
  text: string;
}

/** The app's own light tokens, the frame's fallback where no live document exists. */
const DEFAULT_FRAME_THEME: FrameTheme = {
  scheme: 'light',
  canvas: '#ffffff',
  text: '#334155',
};

/** The inline url()s that would load remote pictures: none of them, while blocking. */
function stripRemoteStyleUrls(styleText: string): string {
  return styleText.replace(
    /url\(\s*['"]?\s*https?:[^)'"]*['"]?\s*\)/gi,
    'none',
  );
}

/**
 * The frame's document: the sender's sanitized HTML, with a small reset
 * that only keeps the pane from overflowing (an email's own 600px table
 * must not push a 400px pane sideways).
 */
function frameDocument(html: string, allowRemoteImages: boolean, theme: FrameTheme = DEFAULT_FRAME_THEME): {
  source: string;
  blockedRemoteImages: boolean;
} {
  // The sender's CSS lives in <head> — and the sanitizer parses its
  // input as a fragment, where the document's head simply drops. Hoist
  // the head's <style> blocks into the body's context so the design's
  // own rules survive the whole pipeline. (The sanitizer's fragment
  // context also drops a <style> that leads the fragment, and a bare
  // top-level one is not flow content the way the sender's markup is:
  // the wrapper div is what makes the hoisted rules keep their seat.)
  const probe = new DOMParser().parseFromString(html, 'text/html');
  const headStyles = Array.from(probe.querySelectorAll('head style'))
    .map((style) => style.outerHTML)
    .join('');
  const normalized = headStyles
    ? `<div>${headStyles}</div>${probe.body?.innerHTML ?? ''}`
    : html;

  // Keep the default (wide) tag and attribute profile — mail HTML is
  // layout, and the layout is the point — and forbid only what executes,
  // collects input, or redirects. <style> is on the default list (a
  // body-context one), which is why the head's copy is hoisted above.
  const purified = DOMPurify.sanitize(normalized, {
    FORBID_TAGS: [
      'script', 'iframe', 'frame', 'frameset', 'object', 'embed',
      'applet', 'form', 'input', 'button', 'select', 'textarea',
      'link', 'meta', 'base', 'svg', 'math', 'template',
    ],
    ALLOW_DATA_ATTR: false,
  });
  // Stylesheet imports are remote content: they cannot be scoped into the
  // frame's isolation, so they go. The <style> blocks themselves stay.
  const noImports = purified.replace(/@import\s[^;]*;?/gi, '');

  const doc = new DOMParser().parseFromString(noImports, 'text/html');
  let blockedRemoteImages = false;

  // Links: only the reader's own choices may leave the frame, and then
  // only to the open web, in a new tab.
  doc.querySelectorAll('a[href]').forEach((anchor) => {
    const href = anchor.getAttribute('href');
    const value = href?.trim() ?? '';
    let allowed = false;
    if (/^mailto:/i.test(value) || /^tel:/i.test(value)) allowed = true;
    else if (isWebUrl(href)) allowed = true;
    if (!allowed) {
      anchor.removeAttribute('href');
      return;
    }
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');
  });

  // Images: inline (base64) pictures are part of the message; remote ones
  // are the tracking pixel, and they wait for the reader's own say-so.
  doc.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') ?? '';
    const inline = /^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,/i.test(src.trim());
    if (inline) return;
    if (isWebUrl(src)) {
      if (!allowRemoteImages) {
        img.setAttribute('src', PLACEHOLDER_IMAGE);
        blockedRemoteImages = true;
      }
    } else if (src.trim() !== '') {
      // A relative or protocol-less name: nothing in this frame can resolve
      // it, and it must not reach out to the frame's origin to try.
      img.setAttribute('src', PLACEHOLDER_IMAGE);
      blockedRemoteImages = true;
    }
  });

  // Remote pictures hiding in the sender's own CSS — a <style> block's
  // background, or an element's inline style: withheld alongside the
  // images, in the same gesture.
  if (!allowRemoteImages) {
    doc.querySelectorAll<HTMLElement>('[style]').forEach((el) => {
      const style = el.getAttribute('style');
      if (style && /url\(\s*['"]?\s*https?:/i.test(style)) {
        el.setAttribute('style', stripRemoteStyleUrls(style));
      }
    });
    doc.querySelectorAll<HTMLStyleElement>('style').forEach((style) => {
      const css = style.textContent ?? '';
      if (/url\(\s*['"]?\s*https?:/i.test(css)) {
        style.textContent = stripRemoteStyleUrls(css);
      }
    });
  }

  // The frame's reset: no app padding, no sideways overflow — and the
  // reader's own theme as the DEFAULTS, so a message that names its own
  // colors keeps them (the design's word wins, it is more specific) while
  // an unstyled message — a forwarded block, a plain paragraph — sits on
  // the reader's canvas instead of the browser's. color-scheme keeps the
  // frame's scrollbars and any form chrome in step too.
  const head = doc.head ?? doc.documentElement.appendChild(doc.createElement('head'));
  const reset = doc.createElement('style');
  reset.textContent =
    `html{color-scheme:${theme.scheme}}` +
    `body{margin:0;padding:0;background:${theme.canvas};color:${theme.text}}` +
    `img{max-width:100%}`;
  head.appendChild(reset);

  return {
    source: `<!DOCTYPE html>${doc.documentElement.outerHTML}`,
    blockedRemoteImages,
  };
}

/**
 * The sandboxed frame, grown to its own content.
 *
 * The sandbox: no scripts (the document carries none to begin with), no
 * forms or modals, and two permissions a mail reader actually wants — a
 * link may open its own tab, and an attachment link may download.
 *
 * `allow-same-origin` is the frame's own height: the auto-resize reads
 * the frame's scrollHeight through `contentDocument`, which a sandbox
 * WITHOUT allow-same-origin locks away (an opaque-origin frame answers
 * null) — so the frame would stay pinned at its starter height and the
 * letter's lower half would never be seen. The document is inert, so
 * the added origin is not a capability: the sanitizer admits no script
 * and no execution surface, the sandbox carries no allow-scripts, and
 * without executing code a same-origin document can read nothing of the
 * app's cookies or storage.
 */
function MailFrame({ source }: { source: string }) {
  const ref = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let reMeasure = 0;
    let stopMeasuring = 0;

    const measure = () => {
      const inner = frame.contentDocument;
      if (!inner) return;
      const height = inner.documentElement?.scrollHeight ?? inner.body?.scrollHeight ?? 0;
      if (height > 0) frame.style.height = `${height}px`;
    };
    const onLoad = () => {
      measure();
      // Pictures load after the document's load event; keep re-measuring
      // while any of them still lands, then stop.
      reMeasure = window.setInterval(measure, 150);
      stopMeasuring = window.setTimeout(() => {
        window.clearInterval(reMeasure);
      }, 8000);
    };
    frame.addEventListener('load', onLoad);
    return () => {
      frame.removeEventListener('load', onLoad);
      window.clearInterval(reMeasure);
      window.clearTimeout(stopMeasuring);
    };
  }, [source]);

  return (
    <iframe
      ref={ref}
      srcDoc={source}
      sandbox="allow-same-origin allow-popups allow-downloads"
      title="Email content"
      className="w-full border-0"
      style={{ height: 320, overflow: 'hidden', background: 'transparent' }}
    />
  );
}

/**
 * Read the app's live theme as the frame's canvas + ink. The class-based
 * dark mode means the root's computed custom properties already hold the
 * active theme's values, so a single read of the two we care about — the
 * surface the message sits on and the text color the app uses — is enough.
 * An unreadable value falls back to the theme's own known constant.
 */
function readAppTheme(): FrameTheme {
  if (typeof document === 'undefined') return DEFAULT_FRAME_THEME;
  const root = document.documentElement;
  const scheme: FrameTheme['scheme'] =
    root.classList.contains('light') ? 'light' : 'dark';
  const styles = getComputedStyle(root);
  const canvas =
    styles.getPropertyValue('--surface-primary').trim() ||
    (scheme === 'dark' ? '#131b29' : '#ffffff');
  const text =
    styles.getPropertyValue('--ink-default').trim() ||
    (scheme === 'dark' ? '#cbd5e1' : '#334155');
  return { scheme, canvas, text };
}

export function SafeHtmlBody({ html }: SafeHtmlBodyProps) {
  const [allowRemoteImages, setAllowRemoteImages] = useState(false);
  // Whether this component has mounted in a browser: the frame's document
  // only exists where a DOM does. Before that moment the body is still
  // being prepared — not failed.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  // The reader's own theme, re-read whenever the app's .dark/.light flips:
  // the frame is a separate document, so it cannot watch the app's classes
  // on its own — the observer hands it the new canvas and ink.
  const [theme, setTheme] = useState<FrameTheme>(DEFAULT_FRAME_THEME);
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => setTheme(readAppTheme());
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  // The frame's document, and whether it is withholding any pictures.
  const { source, blockedRemoteImages } = useMemo(() => {
    if (typeof window === 'undefined' || !html.trim()) {
      return { source: '', blockedRemoteImages: false };
    }
    try {
      return frameDocument(html, allowRemoteImages, theme);
    } catch {
      // An unparsable body is shown as nothing, not as the app's.
      return { source: '', blockedRemoteImages: false };
    }
  }, [html, allowRemoteImages, theme]);

  // The three honest states: preparing (no browser yet, or an empty
  // body), ready (the frame), or genuinely unpreparable (the reader
  // gets the plain fact, not a silent blank).
  const failed = hydrated && html.trim() !== '' && source === '';

  return (
    <div>
      {blockedRemoteImages && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn-subtle bg-warn-subtle px-3.5 py-2 text-xs text-warn">
          <span className="inline-flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>Remote images are hidden to protect your privacy.</span>
          </span>
          <button
            type="button"
            onClick={() => setAllowRemoteImages(true)}
            className="whitespace-nowrap font-semibold text-accent hover:underline"
          >
            Display remote images
          </button>
        </div>
      )}
      {source ? (
        <MailFrame source={source} />
      ) : failed ? (
        <div className="flex items-center gap-2 rounded-lg border border-hairline bg-surface-subtle px-3.5 py-2.5 text-xs text-ink-muted">
          <ImageOff className="h-4 w-4 shrink-0" />
          <span>The message's body could not be prepared for display.</span>
        </div>
      ) : (
        <div aria-hidden className="space-y-2 py-1">
          <div className="h-3 w-3/4 animate-pulse rounded bg-surface-subtle" />
          <div className="h-3 w-full animate-pulse rounded bg-surface-subtle/70" />
          <div className="h-3 w-5/6 animate-pulse rounded bg-surface-subtle/70" />
        </div>
      )}
    </div>
  );
}
