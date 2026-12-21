'use client';

import { useRef, useState } from 'react';
import { Download, FileUp, FileJson } from 'lucide-react';

import { importEmailMessagesAction } from '@/app/(project)/projects/[projectId]/email/actions';

import {
  CARD,
  DIVIDE,
  ERROR_BOX,
  OK_TEXT,
  SUB,
  TITLE,
  BTN,
  BTN_GHOST,
  BTN_PRIMARY,
} from './email-design';

/**
 * Moving the project's mail record in and out.
 *
 * Export is the whole record — every inbound and outbound message the
 * platform knows for this project — as a JSON file the browser downloads.
 * The import template is the same document with no rows, a shape to fill in.
 * Import reads a filled file and writes its rows back into the record
 * (record-only: nothing is sent on import).
 */

// The browser's door to the API: the console's own proxy, which carries the
// session cookie. The export stream is read as text and re-published as a
// download on the client — the file never round-trips the server as a
// separate object.
const PROXY = '/console/api/v1';

export function EmailMessagesTransferCard({
  projectId,
}: {
  projectId: string;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [imported, setImported] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const exportNow = () => {
    setBusy(true);
    setError(null);
    // A fetch through the proxy: the session cookie rides on it, so the
    // platform's own record comes back as JSON.
    fetch(`${PROXY}/projects/${projectId}/email/messages/export`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.message ?? `Export failed (HTTP ${res.status})`);
        }
        const text = await res.text();
        const blob = new Blob([text], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `email-messages-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };

  const downloadTemplate = () => {
    const template = {
      version: 1,
      notes:
        'Import template. Each message: from + to (required), subject, text, html, ' +
        'direction ("in" | "out"), receivedAt (inbound) / sentAt (outbound, ISO 8601). ' +
        'Import is record-only — it writes rows into the message record; it does not send mail.',
      messages: [
        {
          from: 'sender@example.com',
          to: 'you@example.com',
          subject: 'An example row — delete before importing',
          text: 'The plain-text body.',
          html: '<p>The HTML body.</p>',
          direction: 'in',
          receivedAt: new Date().toISOString(),
        },
      ],
    };
    const blob = new Blob([JSON.stringify(template, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'email-import-template.json';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setImported(null);
    setBusy(true);
    try {
      const text = await file.text();
      const doc = JSON.parse(text) as {
        version?: number;
        messages: Array<
          | {
              from: string;
              to: string;
              subject?: string;
              text?: string;
              html?: string;
              direction: 'in' | 'out';
              receivedAt?: string;
              sentAt?: string;
            }
        >;
      };
      if (!Array.isArray(doc.messages)) {
        throw new Error('The file has no "messages" array.');
      }
      const result = await importEmailMessagesAction(projectId, {
        version: doc.version,
        messages: doc.messages,
      });
      if (result.error) {
        setError(result.error);
      } else {
        const skipped = result.skipped ?? 0;
        setImported(
          skipped > 0
            ? `Imported ${result.imported} message${result.imported === 1 ? '' : 's'}; ${skipped} skipped.`
            : `Imported ${result.imported} message${result.imported === 1 ? '' : 's'}.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The file could not be read.');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
        <div>
          <h2 className={TITLE}>Transfer</h2>
          <p className={`mt-0.5 ${SUB}`}>
            The project&rsquo;s mail record in and out: export every message,
            start from the template, import your own rows.
          </p>
        </div>
      </div>

      <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
        {/* Export */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <Download className="h-4 w-4 shrink-0 text-orange-500" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Export all messages
              </div>
              <div className={SUB}>
                Every inbound and outbound message, as a JSON file.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={exportNow}
            disabled={busy}
            className={`${BTN} ${BTN_PRIMARY} px-3 py-1.5`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>{busy ? 'Exporting…' : 'Export'}</span>
          </button>
        </div>

        {/* Template */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <FileJson className="h-4 w-4 shrink-0 text-orange-500" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Import template
              </div>
              <div className={SUB}>
                The exact shape the import expects, with one example row to
                delete.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={downloadTemplate}
            className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download template</span>
          </button>
        </div>

        {/* Import */}
        <div className="px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <FileUp className="h-4 w-4 shrink-0 text-orange-500" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Import messages
              </div>
              <div className={SUB}>
                A JSON file of messages; the rows are written into the record
                — no mail is sent.
              </div>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(event) =>
                onFile(event.target.files ? event.target.files[0] : undefined)
              }
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
              className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
            >
              <FileUp className="h-3.5 w-3.5" />
              <span>Choose a file…</span>
            </button>
            {imported ? (
              <span className={`text-xs ${OK_TEXT}`}>{imported}</span>
            ) : null}
          </div>
          {error ? (
            <div className={`${ERROR_BOX} mt-3`}>{error}</div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
