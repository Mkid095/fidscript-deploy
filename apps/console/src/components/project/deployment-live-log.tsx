'use client';

import { useEffect, useRef, useState } from 'react';

import { browserApi } from '@/lib/api/browser';

/**
 * The application's own output, while it runs.
 *
 * It is read from the machine that runs it, a moment at a time, and it
 * follows — so the log fills in as the application says things, rather
 * than only after the build is finished.
 */
export function DeploymentLiveLog({
  projectSlug,
  deploymentId,
}: {
  projectSlug: string;
  deploymentId: string;
}) {
  const [lines, setLines] = useState<string[]>([]);
  const [following, setFollowing] = useState(true);
  const [copied, setCopied] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the clipboard is not available — nothing to do */
    }
  };

  useEffect(() => {
    let cancelled = false;

    const read = async () => {
      const container = `fidscript-${projectSlug}-${deploymentId.slice(0, 8)}`;
      const response = await browserApi.get<{
        lines?: Array<{ line: string }>;
      }>(`/system/logs?container=${encodeURIComponent(container)}&limit=200`);
      if (cancelled) return;
      setLines((response.lines ?? []).map((entry) => entry.line).reverse());
    };

    read();
    const timer = setInterval(read, 3000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [projectSlug, deploymentId]);

  useEffect(() => {
    if (following) bottom.current?.scrollIntoView({ block: 'end' });
  }, [lines, following]);

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
      <div className="flex items-center justify-between gap-3 border-b border-zinc-800 px-4 py-2.5 font-mono text-xs text-zinc-400">
        <p>
          application.stdout · {lines.length} lines
        </p>
        <div className="flex items-center gap-3">
          {lines.length > 0 ? (
            <button
              type="button"
              onClick={copy}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
            >
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setFollowing(!following)}
            className="text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
          >
            {following ? 'Following' : 'Following — click to stop'}
          </button>
        </div>
      </div>

      {lines.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-zinc-500">
          Nothing yet — what the application writes appears here as it
          writes it.
        </div>
      ) : (
        <div className="max-h-96 overflow-y-auto px-4 py-3">
          <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-zinc-200">
            {lines.join('\n')}
          </pre>
          <div ref={bottom} />
        </div>
      )}
    </div>
  );
}
