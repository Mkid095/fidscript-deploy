import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import { getWhatsappState } from '@/lib/api/whatsapp';
import { applications } from '@/lib/api/platform';
import { WhatsappPanel } from '@/components/project/whatsapp-panel';

export const metadata = { title: 'WhatsApp' };

/**
 * The project's WhatsApp.
 *
 * The messaging is the WhatsApp platform's; this is the project's door to
 * it — the key it holds, and the instance it owns.
 */
export default async function ProjectWhatsAppPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const [state, catalogue] = await Promise.all([
    getWhatsappState(project.id),
    applications().catch(() => []),
  ]);

  const whatsapp = catalogue.find((application) => application.id === 'whatsapp');

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          WhatsApp
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          The messaging side of this project — the instances it holds, and
          how they stand.
        </p>
      </div>

      <section>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          The connection
        </h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          The key this project reaches the WhatsApp platform with.
        </p>
        <div className="mt-3">
          <WhatsappPanel
            projectId={project.id}
            state={state}
            consoleUrl={whatsapp?.url ?? null}
          />
        </div>
      </section>

      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Advanced
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            The settings the WhatsApp platform already has an interface for.
          </p>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            The channels, the tokens and the webhooks live in the WhatsApp
            platform&apos;s own console. Nothing is duplicated here — this
            screen is the project&apos;s view of them.
          </p>
          {whatsapp?.url ? (
            <a
              href={whatsapp.url}
              target="_blank"
              rel="noreferrer"
              className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
            >
              Open the console
            </a>
          ) : null}
        </div>
      </section>
    </div>
  );
}
