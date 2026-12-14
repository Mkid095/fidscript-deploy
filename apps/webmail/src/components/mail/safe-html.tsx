'use client';

import {
  Fragment,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import DOMPurify from 'dompurify';
import { ImageOff, ShieldAlert } from 'lucide-react';

interface SafeHtmlBodyProps {
  html: string;
}

const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's',
  'del', 'sub', 'sup', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol',
  'li', 'blockquote', 'pre', 'code', 'table', 'thead', 'tbody', 'tfoot',
  'tr', 'th', 'td', 'a', 'img',
]);

/**
 * The mail body's one renderer: the message's markup becomes the app's
 * own typed elements, so an email reads in the product's type and never
 * runs what it was not meant to run.
 *
 * The pipeline is two steps. DOMPurify strips the document down to an
 * allowlist (no script, style, iframe, object, form or data attributes),
 * then the surviving tree is walked and re-rendered as React elements —
 * links are confined to http/https/mailto, images are classified, and
 * remote content is blocked until the reader says so.
 */
function isSafeLinkHref(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed, 'https://fidscript.invalid');
    if (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:'
    ) {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

function classifyImageSrc(
  raw: string | null,
): { kind: 'inline' | 'remote' | 'unsafe'; src: string } {
  if (!raw) return { kind: 'unsafe', src: '' };
  const trimmed = raw.trim();
  // An inline image: one the sender embedded (base64). Nothing else in
  // this application is a local asset an email could name.
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return { kind: 'inline', src: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return { kind: 'remote', src: parsed.toString() };
    }
  } catch {
    return { kind: 'unsafe', src: '' };
  }
  return { kind: 'unsafe', src: '' };
}

/**
 * The only inline styles an email is allowed to say: alignment and
 * emphasis, by value, never a url or an expression.
 */
function parseSafeInlineStyle(styleText: string | null): CSSProperties | undefined {
  if (!styleText) return undefined;
  const result: CSSProperties = {};
  for (const part of styleText.split(';')) {
    const [rawProp, rawVal] = part.split(':');
    if (!rawProp || !rawVal) continue;
    const prop = rawProp.trim().toLowerCase();
    const val = rawVal.trim();
    if (val.includes('url(') || val.includes('expression(')) continue;
    if (prop === 'text-align' && /^(left|center|right|justify)$/.test(val)) {
      result.textAlign = val as CSSProperties['textAlign'];
    } else if (prop === 'font-weight' && /^(bold|normal|[1-9]00)$/.test(val)) {
      result.fontWeight = val as CSSProperties['fontWeight'];
    } else if (prop === 'font-style' && /^(italic|normal)$/.test(val)) {
      result.fontStyle = val as CSSProperties['fontStyle'];
    } else if (prop === 'text-decoration' && /^(underline|line-through|none)$/.test(val)) {
      result.textDecoration = val as CSSProperties['textDecoration'];
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function SafeHtmlBody({ html }: SafeHtmlBodyProps) {
  const [allowRemoteImages, setAllowRemoteImages] = useState(false);

  const { nodes, hasBlockedRemoteImages } = useMemo(() => {
    // The page's first paint has no message yet; the sanitizer only ever
    // runs where a browser ran first.
    if (typeof window === 'undefined' || !DOMPurify.isSupported) {
      return { nodes: [] as ReactNode[], hasBlockedRemoteImages: false };
    }

    const purified = DOMPurify.sanitize(html, {
      ALLOWED_TAGS: Array.from(ALLOWED_TAGS),
      ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'style', 'colspan', 'rowspan'],
      FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'form'],
      ALLOW_DATA_ATTR: false,
    });

    const parser = new DOMParser();
    const doc = parser.parseFromString(purified, 'text/html');
    let blockedRemote = false;

    function convertNode(node: ChildNode, keyPrefix: string): ReactNode {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return null;
      }

      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) {
        return Array.from(el.childNodes).map((child, idx) => (
          <Fragment key={`${keyPrefix}-${idx}`}>
            {convertNode(child, `${keyPrefix}-${idx}`)}
          </Fragment>
        ));
      }

      const children = Array.from(el.childNodes).map((child, idx) =>
        convertNode(child, `${keyPrefix}-${idx}`),
      );
      const style = parseSafeInlineStyle(el.getAttribute('style'));

      switch (tag) {
        case 'br':
          return <br key={keyPrefix} />;
        case 'hr':
          return <hr key={keyPrefix} className="my-4 border-hairline" />;
        case 'p':
          return (
            <p key={keyPrefix} style={style} className="mb-3 last:mb-0 leading-relaxed">
              {children}
            </p>
          );
        case 'div':
          return (
            <div key={keyPrefix} style={style} className="mb-2 last:mb-0">
              {children}
            </div>
          );
        case 'span':
          return (
            <span key={keyPrefix} style={style}>
              {children}
            </span>
          );
        case 'strong':
        case 'b':
          return (
            <strong key={keyPrefix} className="font-semibold text-ink-strong">
              {children}
            </strong>
          );
        case 'em':
        case 'i':
          return <em key={keyPrefix}>{children}</em>;
        case 'u':
          return <u key={keyPrefix}>{children}</u>;
        case 's':
        case 'del':
          return <s key={keyPrefix}>{children}</s>;
        case 'sub':
          return <sub key={keyPrefix}>{children}</sub>;
        case 'sup':
          return <sup key={keyPrefix}>{children}</sup>;
        case 'h1':
          return (
            <h1 key={keyPrefix} className="font-display mt-4 mb-2 text-lg font-bold text-ink-strong">
              {children}
            </h1>
          );
        case 'h2':
          return (
            <h2 key={keyPrefix} className="font-display mt-4 mb-2 text-base font-bold text-ink-strong">
              {children}
            </h2>
          );
        case 'h3':
        case 'h4':
        case 'h5':
        case 'h6':
          return (
            <h3 key={keyPrefix} className="font-display mt-3 mb-1.5 text-sm font-semibold text-ink-strong">
              {children}
            </h3>
          );
        case 'ul':
          return (
            <ul key={keyPrefix} className="mb-3 list-disc space-y-1 pl-5">
              {children}
            </ul>
          );
        case 'ol':
          return (
            <ol key={keyPrefix} className="mb-3 list-decimal space-y-1 pl-5">
              {children}
            </ol>
          );
        case 'li':
          return <li key={keyPrefix}>{children}</li>;
        case 'blockquote':
          return (
            <blockquote
              key={keyPrefix}
              className="my-3 border-l pl-3.5 py-1 italic text-ink-muted"
              style={{ borderLeftColor: 'var(--hairline)', ...style }}
            >
              {children}
            </blockquote>
          );
        case 'pre':
          return (
            <pre
              key={keyPrefix}
              className="my-3 overflow-x-auto rounded-lg bg-surface-subtle p-3 font-mono text-xs"
            >
              {children}
            </pre>
          );
        case 'code':
          return (
            <code key={keyPrefix} className="rounded bg-surface-subtle px-1 py-0.5 font-mono text-[12px]">
              {children}
            </code>
          );
        case 'table':
          return (
            <div key={keyPrefix} className="my-3 overflow-x-auto rounded-lg border border-hairline">
              <table className="w-full border-collapse text-left text-xs">{children}</table>
            </div>
          );
        case 'thead':
          return (
            <thead key={keyPrefix} className="border-b border-hairline bg-surface-subtle">
              {children}
            </thead>
          );
        case 'tbody':
          return <tbody key={keyPrefix} className="divide-y divide-subtle-line">{children}</tbody>;
        case 'tfoot':
          return <tfoot key={keyPrefix}>{children}</tfoot>;
        case 'tr':
          return <tr key={keyPrefix}>{children}</tr>;
        case 'th':
          return (
            <th key={keyPrefix} className="px-3 py-2 font-semibold text-ink">
              {children}
            </th>
          );
        case 'td':
          return (
            <td key={keyPrefix} className="px-3 py-2 text-ink">
              {children}
            </td>
          );
        case 'a': {
          const safeHref = isSafeLinkHref(el.getAttribute('href'));
          if (!safeHref) {
            return <span key={keyPrefix}>{children}</span>;
          }
          return (
            <a
              key={keyPrefix}
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="break-all text-accent underline underline-offset-2"
            >
              {children}
            </a>
          );
        }
        case 'img': {
          const info = classifyImageSrc(el.getAttribute('src'));
          const alt = el.getAttribute('alt') || 'Email image';
          if (info.kind === 'unsafe') return null;
          if (info.kind === 'remote' && !allowRemoteImages) {
            blockedRemote = true;
            return (
              <span
                key={keyPrefix}
                className="my-1 inline-flex items-center gap-1.5 rounded-md border border-hairline bg-surface-subtle px-2.5 py-1.5 text-xs text-ink-muted"
              >
                <ImageOff className="h-3.5 w-3.5 shrink-0" />
                <span>Remote image hidden ({alt})</span>
              </span>
            );
          }
          return (
            <img
              key={keyPrefix}
              src={info.src}
              alt={alt}
              referrerPolicy="no-referrer"
              className="my-2 h-auto max-w-full rounded-lg border border-hairline"
            />
          );
        }
        default:
          return <Fragment key={keyPrefix}>{children}</Fragment>;
      }
    }

    const rendered = Array.from(doc.body.childNodes).map((node, idx) =>
      convertNode(node, `root-${idx}`),
    );

    return { nodes: rendered, hasBlockedRemoteImages: blockedRemote };
  }, [html, allowRemoteImages]);

  return (
    <div className="space-y-3">
      {hasBlockedRemoteImages && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn-subtle bg-warn-subtle px-3.5 py-2 text-xs text-warn">
          <span className="inline-flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>Remote images were blocked to protect your privacy.</span>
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
      <div className="max-w-[78ch] break-words text-[14px] leading-relaxed text-ink">
        {nodes}
      </div>
    </div>
  );
}
