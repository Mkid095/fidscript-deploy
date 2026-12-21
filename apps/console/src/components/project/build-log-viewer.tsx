'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Terminal, Search, Copy, Check, X, Download } from 'lucide-react';

/**
 * A build log, read the way it is lived.
 *
 * The whole log is on screen — nothing is kept in the database and off the
 * screen. What makes a log useful at debugging size is the interaction:
 * search it (the failure is one line in ten thousand), read it numbered
 * (a "line 812" a debugger can point at), copy it (the report, the issue,
 * the ticket), follow it (the build, still speaking), and the lines that
 * say error are marked in the colour that says error.
 *
 * While the build runs it follows the tail, so what is on screen is what
 * the build is saying now. When it fails, the window opens on the tail —
 * where the failure is — and the first error line is scrolled into view.
 */

const ACTIVE_STATUSES = new Set(['PENDING', 'QUEUED', 'BUILDING', 'DEPLOYING']);

function isErrorLine(line: string): boolean {
  return (
    /^\[error\]/i.test(line) ||
    /\bERR!\b/.test(line) ||
    /\bFATAL\b/.test(line) ||
    /\berror:\s/i.test(line) ||
    /\bcommand failed\b/i.test(line) ||
    /^\[timeout\]/i.test(line) ||
    /\bcommand timed out\b/i.test(line)
  );
}

function isStepMarker(line: string): boolean {
  return (
    /^\[(runner|node-buildpackprovider|dockerfile-buildprovider|worker)\]/i.test(
      line,
    ) ||
    /^\s*#1 \d/.test(line) ||
    /^\s*=> \d+\[/i.test(line) ||
    /^\s*\d+ (CACHED|DONE|[A-Z]{2,})/i.test(line)
  );
}

/** A log line, broken to the query. The match is what gets the weight. */
function renderLine(line: string, needle: string): ReactNode {
  if (!needle) return line;
  const lower = line.toLowerCase();
  const out: ReactNode[] = [];
  let from = 0;
  let hit = lower.indexOf(needle);
  while (hit !== -1) {
    out.push(line.slice(from, hit));
    out.push(
      <mark key={`m${hit}`} className="rounded-sm bg-yellow-500/30 text-yellow-100">
        {line.slice(hit, hit + needle.length)}
      </mark>,
    );
    from = hit + needle.length;
    hit = lower.indexOf(needle, from);
  }
  out.push(line.slice(from));
  return out;
}

export function BuildLogViewer({
  logs,
  status,
  durationMs,
}: {
  logs: string;
  status: string;
  /** How long the build took, when it is over. */
  durationMs?: number | null;
}) {
  const allLines = useMemo(() => (logs ? logs.split('\n') : []), [logs]);
  const upper = status.toUpperCase();
  const active = ACTIVE_STATUSES.has(upper);
  const failed = upper === 'FAILED';
  const succeeded = upper === 'SUCCESS' || upper === 'READY';

  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(true);
  const [follow, setFollow] = useState(true);
  const [copiedVisible, setCopiedVisible] = useState(false);
  const [copiedErrors, setCopiedErrors] = useState(false);
  const [wrap, setWrap] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const scrollRoot = useRef<HTMLDivElement>(null);

  const TAIL_WINDOW = 100;
  // Above this many lines the viewer stops rendering every line: it keeps
  // the full log in memory and renders the window the scroll position says
  // to — the page stays fast, and nothing is truncated.
  const VIRTUALIZE_AT = 2000;
  const virtual = allLines.length > VIRTUALIZE_AT;

  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(448);
  const LINE_HEIGHT = 20;

  useEffect(() => {
    if (!virtual) return;
    const node = scrollRoot.current;
    if (!node) return;
    const measure = () => setViewHeight(node.clientHeight);
    measure();
    const onScroll = () => setScrollTop(node.scrollTop);
    node.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      node.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', measure);
    };
  }, [virtual, allLines.length]);

  const needle = query.trim().toLowerCase();
  // No query: the tail, by default when the log outgrows the window. A
  // query: exactly the lines that say what is being looked for — search
  // wins over the tail, always.
  const collapsed = !needle && !showAll && allLines.length > TAIL_WINDOW;
  const hiddenCount = collapsed ? allLines.length - TAIL_WINDOW : 0;
  // Search keeps the LINE NUMBERS — filter the indices, not the strings:
  // two equal lines are two places in the log, and both numbers matter.
  const matchedIndices = useMemo(
    () =>
      needle
        ? allLines.reduce<number[]>((acc, l, i) => {
            if (l.toLowerCase().includes(needle)) acc.push(i);
            return acc;
          }, [])
        : null,
    [allLines, needle],
  );
  const shownIndices = matchedIndices
    ? matchedIndices
    : collapsed
      ? Array.from({ length: TAIL_WINDOW }, (_, i) => hiddenCount + i)
      : allLines.map((_, i) => i);
  const shownLines = shownIndices.map((i) => allLines[i]);
  const matched = needle ? (matchedIndices?.length ?? 0) : 0;

  const firstErrorIndex = useMemo(() => {
    if (!needle && failed) {
      const i = allLines.findIndex(isErrorLine);
      return i;
    }
    return -1;
  }, [allLines, failed, needle]);

  useEffect(() => {
    if (active && follow && !needle) bottom.current?.scrollIntoView({ block: 'end' });
    if (failed && firstErrorIndex >= 0) {
      document
        .getElementById(`build-log-line-${firstErrorIndex}`)
        ?.scrollIntoView({ block: 'center' });
    }
  }, [shownLines.length, active, follow, failed, firstErrorIndex, needle]);

  const copyVisible = async () => {
    try {
      await navigator.clipboard.writeText(shownLines.join('\n'));
      setCopiedVisible(true);
      setTimeout(() => setCopiedVisible(false), 1500);
    } catch {
      /* the clipboard is not available — nothing to do */
    }
  };

  /** The report, not the scrollback: only the lines that say error. */
  const errorLines = useMemo(
    () => allLines.filter(isErrorLine),
    [allLines],
  );
  const copyErrors = async () => {
    try {
      await navigator.clipboard.writeText(errorLines.join('\n'));
      setCopiedErrors(true);
      setTimeout(() => setCopiedErrors(false), 1500);
    } catch {
      /* the clipboard is not available — nothing to do */
    }
  };

  /**
   * The full log, as the platform stored it — not the rendered window.
   * A download of "the log" means every line of it.
   */
  const download = () => {
    const blob = new Blob([logs], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `build-log-${new Date().toISOString().slice(0, 10)}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  /** "Jump to latest" as a button: one scroll to the tail, independent
   * of the follow toggle — the two are different things a person wants. */
  const jumpToLatest = () => {
    const node = scrollRoot.current;
    if (node) node.scrollTo({ top: node.scrollHeight });
    else bottom.current?.scrollIntoView({ block: 'end' });
  };

  const seconds =
    durationMs != null && durationMs > 0
      ? `${Math.round(durationMs / 100) / 10}s`
      : null;

  // The presentation layer: what is RENDERED is never what is STORED.
  // A finished build collapses to its summary — the duration and the
  // markers a report names — and a failed one leads with its errors,
  // jumped to, with the context around them. The full log is always one
  // click away; nothing here truncates the record.
  const [expanded, setExpanded] = useState(!failed && !succeeded || active);
  const markers = useMemo(() => {
    const out: string[] = [];
    for (const line of allLines) {
      if (isStepMarker(line) && out.length < 8) out.push(line.trim());
    }
    return out;
  }, [allLines]);
  const context = useMemo(() => {
    if (firstErrorIndex < 0) return [];
    const from = Math.max(0, firstErrorIndex - 2);
    return allLines.slice(from, firstErrorIndex + 1);
  }, [allLines, firstErrorIndex]);

  // The virtual window: the lines the scroll position names.
  const virtualRange = useMemo(() => {
    if (!virtual) return null;
    const first = Math.max(0, Math.floor(scrollTop / LINE_HEIGHT) - 5);
    const last = Math.min(
      allLines.length,
      Math.ceil((scrollTop + viewHeight) / LINE_HEIGHT) + 5,
    );
    return { first, last, padTop: first * LINE_HEIGHT };
  }, [virtual, scrollTop, viewHeight, allLines.length]);

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2.5 font-mono text-xs text-zinc-400">
        <div className="flex flex-wrap items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-orange-500" aria-hidden />
          <span>runner.stdout</span>
          <span>·</span>
          {active ? (
            <span className="flex items-center gap-1.5 text-orange-400">
              <span className="inline-block size-1.5 animate-pulse rounded-full bg-orange-400" />
              {status.toLowerCase()}
            </span>
          ) : failed ? (
            <span className="text-rose-400">failed</span>
          ) : succeeded ? (
            <span className="text-emerald-400">
              built{seconds ? ` in ${seconds}` : ''}
            </span>
          ) : (
            <span>{status.toLowerCase()}</span>
          )}
          <span>· {allLines.length} lines</span>
          {!needle && allLines.length > TAIL_WINDOW ? (
            <button
              type="button"
              onClick={() => setShowAll(!showAll)}
              className="text-orange-400 transition-colors hover:underline"
            >
              {showAll ? 'show the tail only' : `${hiddenCount} earlier lines hidden — show all`}
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          {active ? (
            <button
              type="button"
              onClick={() => setFollow(!follow)}
              className="text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
            >
              {follow ? 'following' : 'follow'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={jumpToLatest}
            className="text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
          >
            jump to latest
          </button>
          <button
            type="button"
            onClick={() => setWrap(!wrap)}
            className="text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
          >
            {wrap ? 'no wrap' : 'wrap'}
          </button>
          {allLines.length > 0 ? (
            <>
              {errorLines.length > 0 ? (
                <button
                  type="button"
                  onClick={copyErrors}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  {copiedErrors ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" /> Copied errors
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy errors ({errorLines.length})
                    </>
                  )}
                </button>
              ) : null}
              <button
                type="button"
                onClick={copyVisible}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
              >
                {copiedVisible ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" /> Copied visible
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> {needle ? `Copy ${matched}` : 'Copy visible'}
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={download}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
              >
                <Download className="h-3 w-3" /> Download
              </button>
            </>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-zinc-800/60 px-4 py-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the log — the error, the command, the module name"
            className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pl-8 pr-16 font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
          />
          {needle ? (
            <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-2">
              <span className="text-[10px] tabular-nums text-zinc-500">
                {matched} of {allLines.length}
              </span>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                aria-label="Clear the search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {allLines.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-zinc-500">
          {active
            ? 'The build log appears here as the build speaks.'
            : 'There is no build log for this deployment.'}
        </div>
      ) : shownLines.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-zinc-500">
          No lines say “{query.trim()}”.
        </div>
      ) : (
        <div
          ref={scrollRoot}
          onScroll={
            virtual
              ? () => setScrollTop(scrollRoot.current?.scrollTop ?? 0)
              : undefined
          }
          className="max-h-[28rem] overflow-y-auto overflow-x-hidden px-0 py-2"
        >
          <div className="font-mono text-xs leading-relaxed">
            {/* The failed build leads with its errors: the block the
             * report wants, jumped to on open, with the context around
             * it — and the whole log one click below it. */}
            {failed && !expanded && !needle && firstErrorIndex >= 0 ? (
              <div className="mb-3 rounded-md border border-rose-800/50 bg-rose-950/40 px-3 py-2">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-rose-300">
                    Where it failed — line {firstErrorIndex + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => setExpanded(true)}
                    className="text-[11px] text-orange-400 hover:underline"
                  >
                    expand the full log
                  </button>
                </div>
                {context.map((line, i) => (
                  <div
                    key={i}
                    className={`${wrap ? 'whitespace-normal' : 'whitespace-pre'} ${
                      isErrorLine(line) ? 'text-rose-300' : 'text-zinc-300'
                    }`}
                  >
                    {line}
                  </div>
                ))}
              </div>
            ) : null}

            {/* The finished build collapses to its summary: the number the
             * report names, and the markers it ran through. The full log
             * expands under it — presentation only, nothing truncated. */}
            {succeeded && !expanded && !needle ? (
              <div className="mb-3 rounded-md border border-zinc-800 bg-zinc-900/60 px-3 py-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-emerald-400">
                    built in {seconds ?? '—'} · {allLines.length} lines
                  </span>
                  <button
                    type="button"
                    onClick={() => setExpanded(true)}
                    className="text-[11px] text-orange-400 hover:underline"
                  >
                    expand the full log
                  </button>
                </div>
                {markers.length > 0 ? (
                  <div className="mt-1.5 space-y-0.5">
                    {markers.map((marker, i) => (
                      <div key={i} className="truncate text-[11px] text-zinc-400">
                        {marker}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* The lines themselves: virtualized past the window, when
             * the log outgrows it — the record stays complete, the
             * rendering does not. */}
            {virtual ? (
              <div style={{ height: allLines.length * LINE_HEIGHT, position: 'relative' }}>
                {Array.from(
                  { length: virtualRange!.last - virtualRange!.first },
                  (_, i) => {
                    const realIndex = virtualRange!.first + i;
                    const shown = needle
                      ? (matchedIndices ?? []).includes(realIndex)
                      : true;
                    if (!shown) return null;
                    const line = allLines[realIndex];
                    const error = isErrorLine(line);
                    const step = isStepMarker(line);
                    return (
                      <div
                        key={realIndex}
                        id={needle ? undefined : `build-log-line-${realIndex}`}
                        style={{
                          position: 'absolute',
                          top: realIndex * LINE_HEIGHT,
                          height: LINE_HEIGHT,
                        }}
                        className={`w-full ${wrap ? 'whitespace-normal' : 'whitespace-pre'} overflow-hidden ${
                          error ? 'bg-rose-500/10' : step ? 'bg-zinc-900/80' : ''
                        } hover:bg-zinc-900/60`}
                      >
                        <span
                          className={`w-12 shrink-0 select-none pr-3 text-right tabular-nums ${
                            error ? 'text-rose-500/70' : 'text-zinc-700'
                          }`}
                        >
                          {realIndex + 1}
                        </span>
                        <span
                          className={`pr-4 ${
                            error
                              ? 'text-rose-300'
                              : step
                                ? 'text-zinc-100'
                                : 'text-zinc-300'
                          }`}
                        >
                          {renderLine(line, needle) || ' '}
                        </span>
                      </div>
                    );
                  },
                )}
              </div>
            ) : (
              shownIndices.map((realIndex, index) => {
                const line = allLines[realIndex];
                const error = isErrorLine(line);
                const step = isStepMarker(line);
                const key = needle ? `${realIndex}-${index}` : realIndex;
                return (
                  <div
                    key={key}
                    id={needle ? undefined : `build-log-line-${realIndex}`}
                    className={`flex ${error ? 'bg-rose-500/10' : step ? 'bg-zinc-900/80' : ''} hover:bg-zinc-900/60`}
                  >
                    <span
                      className={`w-12 shrink-0 select-none pr-3 text-right tabular-nums ${
                        error ? 'text-rose-500/70' : 'text-zinc-700'
                      }`}
                    >
                      {realIndex + 1}
                    </span>
                    <span
                      className={`pr-4 ${wrap ? 'whitespace-normal' : 'whitespace-pre'} ${
                        error
                          ? 'text-rose-300'
                          : step
                            ? 'text-zinc-100'
                            : 'text-zinc-300'
                      }`}
                    >
                      {renderLine(line, needle) || ' '}
                    </span>
                  </div>
                );
              })
            )}
          </div>
          <div ref={bottom} />
        </div>
      )}
    </div>
  );
}
