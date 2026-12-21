import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import {
  getDnsConnection,
  getDnsRecords,
  type DnsRecord,
} from '@/lib/api/domains';
import { getDomains } from '@/lib/api/resources';
import { DnsConnectionCard } from '@/components/project/dns-connection-card';
import { DomainCard } from '@/components/project/domain-card';
import { DomainDnsPanel } from '@/components/project/domain-dns-panel';
import { DomainTabs } from '@/components/project/domain-tabs';
import { ProjectAddDomainForm } from '@/components/project/project-add-domain-form';
import { DomainZonePicker } from '@/components/project/domain-zone-picker';

export const metadata = { title: 'Domains' };

/**
 * The project's domains — one screen, three tabs.
 *
 * Status: where the project answers, per-domain DNS/SSL badges.
 * DNS Configuration: the records, their live status, and the write-it /
 * check-it paths. Settings: the DNS account that lets the platform write
 * the records itself.
 *
 * Where the project answers — and the DNS that makes it answer. The
 * account that holds the domain can be connected, and then the platform
 * writes the records itself. Without it, the records are shown and the
 * person sets them.
 */
export default async function ProjectDomainsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { projectId } = await params;
  const { tab } = await searchParams;
  const activeTab = tab === 'dns' || tab === 'settings' ? tab : 'status';

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const [domains, connection] = await Promise.all([
    getDomains(project.id).catch(() => []),
    getDnsConnection(project.id),
  ]);

  const recordBatches = await Promise.all(
    domains.map((domain) => getDnsRecords(project.id, domain.id).catch(() => null)),
  );
  const recordsByDomain: Record<string, DnsRecord[]> = {};
  domains.forEach((domain, index) => {
    recordsByDomain[domain.id] = recordBatches[index]?.records ?? [];
  });

  const canWrite = connection !== null;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Domains
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Where this project answers, and the DNS that makes it answer.
          </p>
        </div>
        <DomainTabs />
      </div>

      {activeTab === 'dns' ? (
        <DomainDnsPanel
          projectId={project.id}
          domains={domains}
          recordsByDomain={recordsByDomain}
          canWrite={canWrite}
        />
      ) : activeTab === 'settings' ? (
        <div className="space-y-4">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            The account that holds your domain. Connect it and the platform
            writes and verifies the records itself; without it you set them
            manually on the DNS tab.
          </div>
          <DnsConnectionCard projectId={project.id} connection={connection} />
        </div>
      ) : (
        <>
          {/* A project answers on a single name: the add form shows only
              when there is nothing yet. With a domain bound, the way to
              change it is to release it on its card and add the next. */}
          {domains.length === 0 ? (
            <ProjectAddDomainForm projectId={project.id} canWrite={canWrite} />
          ) : null}

          <div className="space-y-4">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">
              What is registered here is what the app, the mail, and the TLS
              certificates all ride on.
            </div>

            {domains.length === 0 ? (
              <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
                <p className="text-xs text-zinc-500">
                  No custom domains bound to {project.name} yet. Add one
                  above to generate verification records.
                </p>
                {canWrite ? (
                  <div className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800/80">
                    <DomainZonePicker projectId={project.id} />
                  </div>
                ) : null}
              </section>
            ) : (
              <div className="space-y-4">
                {domains.map((domain, index) => (
                  <DomainCard
                    key={domain.id}
                    projectId={project.id}
                    domainId={domain.id}
                    domain={domain.domain}
                    status={domain.dnsStatus ?? 'pending'}
                    records={recordsByDomain[domain.id] ?? []}
                    canWrite={canWrite}
                    sslStatus={domain.sslStatus}
                    sslExpiresAt={domain.sslExpiresAt}
                    proxy={
                      (domain.capabilities as Record<string, unknown> | undefined)
                        ?.proxy as 'proxied' | 'dns_only' | 'unknown' | undefined
                    }
                    hasDeployment={Boolean(domain.deploymentId)}
                  />
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
