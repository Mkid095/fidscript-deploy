import Link from 'next/link';

import { HealthLabel, ScrollArea, StatusLabel } from '@/components/design/ui';
import type { DeployStatus, HealthState } from '@/lib/design/types';
import type { InstantApp, ProjectShape } from '@/lib/api/types';
import type {
  Database,
  Deployment,
  Domain,
  Function,
  ProjectEvent,
} from '@/lib/api/resources';
import type {
  HealthServiceName,
  ProjectHealthReport,
  ServiceHealth,
  ServiceState,
} from '@/lib/api/project';
import { sayEvent, sayWhen } from '@/lib/events';

/**
 * The project overview.
 *
 * It is the screen the project opens on, so it is a **dashboard of the
 * services the project lives on** — what is up, what is not, and where to
 * go from here. Every number is read from the API; a number that cannot
 * be read says so, and nothing here is a zero dressed up as one.
 */
export function ProjectOverview({
  projectSlug,
  shape,
  deploymentOn,
  instant,
  deployments,
  domains,
  databases,
  functions,
  emailDomains,
  buckets,
  memberCount,
  whatsapp,
  events,
  health,
  deploymentRows,
}: {
  projectSlug: string;
  shape: ProjectShape;
  deploymentOn: boolean;
  instant: {
    available: boolean;
    dashboardUrl: string | null;
    app: InstantApp | null;
  } | null;
  deployments: Deployment[];
  domains: Domain[];
  databases: Database[];
  functions: Function[];
  emailDomains: number;
  buckets: Array<{ id: string; name: string }>;
  memberCount: number;
  /** The WhatsApp platform is a property of the machine, not the project. */
  whatsapp: boolean;
  events: ProjectEvent[];
  /** The platform's live answer to "is each service actually working?". */
  health: ProjectHealthReport | null;
  /**
   * What the "Your app" card's deployment rows are. The page passes the
   * inspector's own rows when a press should open the slide-over; without
   * it, the rows are plain links to the deployment's screen.
   */
  deploymentRows?: (deployments: Deployment[]) => React.ReactNode;
}) {
  const base = `/projects/${projectSlug}`;
  const hasBackend = shape === 'BACKEND' || shape === 'BOTH';

  const running = deployments.filter(
    (deployment) => deployment.status.toUpperCase() === 'SUCCESS',
  );
  const failed = deployments.filter(
    (deployment) => deployment.status.toUpperCase() === 'FAILED',
  );
  const live = running[0];
  const activeDomains = domains.filter(
    (domain) => (domain.dnsStatus ?? '').toUpperCase() === 'ACTIVE',
  );
  const readyDatabases = databases.filter(
    (database) => database.status === 'ready',
  );
  const brokenDatabases = databases.filter(
    (database) => database.status === 'unhealthy',
  );

  const next = nextStep({
    hasBackend,
    hasApp: Boolean(instant?.app),
    deploymentOn,
    deploymentCount: deployments.length,
    memberCount,
    domainCount: domains.length,
    href: base,
  });

  const services: Array<{
    name: string;
    detail: string;
    state: 'live' | 'idle' | 'off' | 'broken';
    href: string;
  }> = [
    {
      name: 'App',
      detail: live
        ? live.deploymentUrl ?? 'deployed'
        : failed.length > 0
          ? `${failed.length} failed build(s)`
          : 'Not deployed yet',
      state: live ? 'live' : failed.length > 0 ? 'broken' : 'off',
      href: `${base}/deployments`,
    },
    {
      name: 'Domains',
      detail:
        domains.length === 0
          ? 'Nothing points here yet'
          : `${activeDomains.length} live of ${domains.length}`,
      state:
        activeDomains.length > 0 ? 'live' : domains.length > 0 ? 'idle' : 'off',
      href: `${base}/domains`,
    },
    {
      name: 'Databases',
      detail:
        databases.length === 0
          ? 'Not created yet'
          : brokenDatabases.length > 0
            ? `${brokenDatabases.length} unhealthy`
            : `${readyDatabases.length} ready of ${databases.length}`,
      state:
        readyDatabases.length > 0
          ? 'live'
          : brokenDatabases.length > 0
            ? 'broken'
            : databases.length > 0
              ? 'idle'
              : 'off',
      href: `${base}/databases`,
    },
    {
      name: 'Functions',
      detail:
        functions.length === 0 ? 'None yet' : `${functions.length} deployed`,
      state: functions.length > 0 ? 'live' : 'off',
      href: `${base}/functions`,
    },
    {
      name: 'Mail',
      detail:
        emailDomains === 0
          ? 'No mail domain yet'
          : `${emailDomains} mail domain(s)`,
      state: emailDomains > 0 ? 'live' : 'off',
      href: `${base}/email`,
    },
    {
      name: 'Storage',
      detail:
        buckets.length === 0 ? 'No bucket yet' : `${buckets.length} bucket(s)`,
      state: buckets.length > 0 ? 'live' : 'off',
      href: `${base}/databases`,
    },
    {
      name: 'Packages',
      detail: 'Shared libraries this project can use',
      state: 'idle',
      href: `${base}/packages`,
    },
    {
      name: 'WhatsApp',
      detail: whatsapp
        ? 'Available on this machine'
        : 'Not available on this machine',
      state: whatsapp ? 'live' : 'off',
      href: `${base}/whatsapp`,
    },
  ];

  return (
    <>
      {deploymentOn ? (
        <section className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 overflow-hidden">
          <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Your app
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                The latest thing that is up, and how to reach it.
              </p>
            </div>
            <Link
              href={`${base}/deployments`}
              className="text-xs font-medium whitespace-nowrap text-orange-600 hover:underline dark:text-orange-400"
            >
              All deployments
            </Link>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 bg-zinc-50/60 px-6 py-4 dark:bg-zinc-900/60">
            <div className="min-w-0">
              {live?.deploymentUrl ? (
                <>
                  <a
                    href={live.deploymentUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm font-mono font-medium text-orange-600 hover:underline dark:text-orange-400"
                  >
                    {live.deploymentUrl}
                  </a>
                  {activeDomains.length > 0 ? (
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                      {activeDomains.map((entry) => (
                        <a
                          key={entry.id}
                          href={`https://${entry.domain}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                        >
                          {entry.domain}
                        </a>
                      ))}
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">
                        connected domains
                      </span>
                    </div>
                  ) : null}
                  <div className="mt-0.5 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                    The running deployment
                    {live.completedAt ? ` · up since ${sayWhen(live.completedAt)}` : ''}
                  </div>
                </>
              ) : failed.length > 0 ? (
                <div className="text-sm text-rose-600 dark:text-rose-400">
                  The last build failed — the previous build may still be up.
                </div>
              ) : (
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  Nothing is up yet.
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-3 text-xs">
              {live?.deploymentUrl ? (
                <a
                  href={live.deploymentUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-md border border-zinc-200 bg-white px-3.5 py-1.5 font-medium text-zinc-900 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
                >
                  Open the app
                </a>
              ) : (
                <Link
                  href={`${base}/deployments/new`}
                  className="rounded-md bg-orange-500 px-3.5 py-1.5 font-medium text-white hover:bg-orange-600"
                >
                  Deploy your application
                </Link>
              )}
              <Link
                href={`${base}/logs`}
                className="text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100"
              >
                Logs
              </Link>
              <Link
                href={`${base}/monitoring`}
                className="text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100"
              >
                Monitoring
              </Link>
            </div>
          </div>

          <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
            {deploymentRows ? (
              deploymentRows(deployments)
            ) : (
              deployments.slice(0, 3).map((deployment) => {
                const status = deployStatus(deployment.status);
                return (
                  <Link
                    key={deployment.id}
                    href={`${base}/deployments/${deployment.id}`}
                    className="flex items-center justify-between gap-4 px-6 py-3 text-xs transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-900 dark:text-zinc-100">
                        A deployment ·{' '}
                        <span className="font-mono text-zinc-500 dark:text-zinc-400">
                          {deployment.release?.version ??
                            deployment.release?.commitSha?.slice(0, 8) ??
                            'no version'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-zinc-500 dark:text-zinc-400">
                        {deployment.release?.branch ?? 'no branch'}
                        {deployment.completedAt ?? deployment.createdAt
                          ? ` · ${sayWhen(
                              deployment.completedAt ?? deployment.createdAt,
                            )}`
                          : ''}
                      </div>
                    </div>
                    <StatusLabel status={status} labelOverride={deployStatusLabel(status)} />
                  </Link>
                );
              })
            )}
          </div>
        </section>
      ) : null}

      {health ? (
        <section className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Health
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                What the platform can verify, right now — not what the records say.
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs tabular-nums">
              <span
                className={`font-medium ${overallClass(health.overall)}`}
              >
                {health.overall}
              </span>
              <span className="text-zinc-400">·</span>
              <span className="font-mono text-zinc-500 dark:text-zinc-400">
                Checked {sayWhen(health.checkedAt)}
              </span>
            </div>
          </div>
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
            {health.services.map((service) => (
              <HealthRow key={service.service} base={base} service={service} />
            ))}
          </div>
        </section>
      ) : null}

      <section>
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Services
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            What this project lives on, and whether each of it is up.
          </p>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {services.map((service) => (
            <Link
              key={service.name}
              href={service.href}
              className="rounded-lg border border-zinc-200 bg-white p-4 transition-colors hover:border-zinc-300 dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:hover:border-zinc-700"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {service.name}
                </span>
                <span className={stateClass(service.state)}>
                  {stateLabel(service.state)}
                </span>
              </div>
              <div className="mt-1.5 truncate font-mono text-xs text-zinc-500 dark:text-zinc-400">
                {service.detail}
              </div>
            </Link>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {hasBackend ? (
          <section className="flex flex-col justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40 xl:col-span-5">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                The backend
              </h2>
              {instant?.app ? (
                <div className="mt-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {instant.app.title}
                    </span>
                    <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      {instant.app.status}
                    </span>
                  </div>
                  <div className="break-all text-xs font-mono text-zinc-500 dark:text-zinc-400">
                    {instant.app.appId}
                  </div>
                </div>
              ) : (
                <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                  {instant?.available
                    ? 'No application backend yet.'
                    : 'The platform holds no Instant credential, so no backend can be created yet.'}
                </p>
              )}
            </div>
            <div className="flex items-center gap-3">
              <Link
                href={`${base}/connect`}
                className="rounded-md border border-zinc-200 px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Connect an app
              </Link>
              {instant?.app ? (
                <Link
                  href={
                    instant.dashboardUrl
                      ? `${instant.dashboardUrl.replace(/\/+$/, '')}/dash?app=${instant.app.appId}`
                      : `${base}/backend`
                  }
                  target={instant.dashboardUrl ? '_blank' : undefined}
                  rel={instant.dashboardUrl ? 'noreferrer' : undefined}
                  className="text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
                >
                  Open the console
                </Link>
              ) : null}
            </div>
          </section>
        ) : null}

        <section className="flex flex-col rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 overflow-hidden xl:col-span-7">
          <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Recent activity
            </h2>
            <Link
              href={`${base}/activity`}
              className="text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
            >
              Everything
            </Link>
          </div>
          {events.length === 0 ? (
            <div className="p-6 text-xs text-zinc-500 dark:text-zinc-400">
              Nothing has happened yet — every change in this project will
              show up here.
            </div>
          ) : (
            <ScrollArea
              orientation="vertical"
              className="max-h-44 divide-y divide-zinc-200 dark:divide-zinc-800/80"
            >
              {events.slice(0, 5).map((event) => (
                <div
                  key={event.id}
                  className="flex items-center justify-between gap-4 px-6 py-2.5 text-xs"
                >
                  <span className="truncate font-mono text-zinc-800 dark:text-zinc-200">
                    {sayEvent(event.type)}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-400">
                    {sayWhen(event.timestamp)}
                  </span>
                </div>
              ))}
            </ScrollArea>
          )}
        </section>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div>
          <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Next
          </div>
          <div className="mt-0.5 text-sm font-medium text-zinc-900 dark:text-zinc-100">
            {next
              ? next.label
              : 'Nothing is waiting — this project is set up.'}
          </div>
        </div>
        {next ? (
          <Link
            href={next.href}
            className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white hover:bg-orange-600"
          >
            Go there
          </Link>
        ) : null}
      </div>
    </>
  );
}

/** The one word a service state becomes on a tile. */
function stateLabel(state: 'live' | 'idle' | 'off' | 'broken'): string {
  if (state === 'live') return 'live';
  if (state === 'broken') return 'needs attention';
  if (state === 'idle') return 'open';
  return 'not yet';
}

function stateClass(state: 'live' | 'idle' | 'off' | 'broken'): string {
  if (state === 'live') return 'text-[11px] font-medium text-emerald-600 dark:text-emerald-400';
  if (state === 'broken') return 'text-[11px] font-medium text-rose-600 dark:text-rose-400';
  if (state === 'idle') return 'text-[11px] font-medium text-amber-600 dark:text-amber-400';
  return 'text-[11px] font-medium text-zinc-400 dark:text-zinc-500';
}

/** The overall answer, in the colour it deserves. */
function overallClass(overall: 'healthy' | 'degraded' | 'unhealthy'): string {
  if (overall === 'healthy') return 'text-emerald-600 dark:text-emerald-400';
  if (overall === 'degraded') return 'text-amber-600 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
}

/** The five service states, into the design's health words. */
function toHealthState(state: ServiceState): HealthState {
  switch (state) {
    case 'healthy':
      return 'Healthy';
    case 'unhealthy':
      return 'Unhealthy';
    case 'unknown':
      return 'Unknown';
    default:
      return 'Not configured';
  }
}

/** One service on the health report: its state, its reason, when it was
    last checked, and where to go from here. A service the project does
    not use says so plainly and links nowhere. */
function HealthRow({
  base,
  service,
}: {
  base: string;
  service: ServiceHealth;
}) {
  const configured = service.state !== 'not_configured';
  const stamp = service.lastFailureAt ?? service.lastGoodAt;
  const stampWord = service.lastFailureAt ? 'last failed' : 'last checked';

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-3 text-xs">
      <div className="flex min-w-[180px] items-center gap-4">
        <div className="w-28 shrink-0">
          {service.state === 'degraded' ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
              <span
                className="inline-block size-1.5 rounded-full bg-amber-500"
                aria-hidden
              />
              <span>Degraded</span>
            </span>
          ) : (
            <HealthLabel state={toHealthState(service.state)} />
          )}
        </div>
        <span className="font-medium text-zinc-900 dark:text-zinc-100">
          {SERVICE_LABELS[service.service] ?? service.service}
        </span>
      </div>

      <div className="ml-auto flex items-center justify-end gap-4 text-right">
        {service.reason ? (
          <span className="text-zinc-500 dark:text-zinc-400" title={service.reason}>
            {service.reason}
          </span>
        ) : null}
        {stamp ? (
          <span className="hidden font-mono text-[11px] tabular-nums text-zinc-400 md:inline">
            {stampWord} {sayWhen(stamp)}
          </span>
        ) : null}
        {configured ? (
          <Link
            href={`${base}${service.link}`}
            className="shrink-0 font-medium text-orange-600 hover:underline dark:text-orange-400"
          >
            Open
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The platform's status words into the design's outcomes, kept local so
 * the overview stays a plain server component — the inspector's own
 * mapping lives where the slide-over lives.
 */
function deployStatus(status: string): DeployStatus {
  const s = status.toUpperCase();
  if (s === 'READY' || s === 'SUCCESS') return 'success';
  if (s === 'BLOCKED') return 'blocked';
  if (s === 'BUILDING' || s === 'IN_PROGRESS' || s === 'RUNNING')
    return 'building';
  if (s === 'QUEUED' || s === 'PENDING') return 'queued';
  return 'failed';
}

function deployStatusLabel(status: DeployStatus): string | undefined {
  if (status === 'success') return 'Success';
  return undefined;
}

/** The service names, said the way the operator says them. */
const SERVICE_LABELS: Record<HealthServiceName, string> = {
  deployment: 'Deployment',
  database: 'Database',
  instantdb: 'Backend',
  domains: 'Domains',
  email: 'Mail',
  cron: 'Scheduled jobs',
  functions: 'Functions',
  storage: 'Storage',
};

/**
 * The next step — the first that applies.
 *
 * The order is the guide's: the backend, then a deployment, then a domain,
 * then a teammate. After that, nothing is urgent.
 */
export function nextStep(input: {
  hasBackend: boolean;
  hasApp: boolean;
  deploymentOn: boolean;
  deploymentCount: number;
  domainCount?: number;
  memberCount: number;
  href: string;
}): { label: string; href: string } | null {
  const {
    hasBackend,
    hasApp,
    deploymentOn,
    deploymentCount,
    domainCount = 0,
    memberCount,
    href,
  } = input;

  if (hasBackend && !hasApp) {
    return {
      label: 'Create the application backend',
      href: `${href}/backend`,
    };
  }
  if (deploymentOn && deploymentCount === 0) {
    return {
      label: 'Deploy your application',
      href: `${href}/deployments/new`,
    };
  }
  if (deploymentOn && deploymentCount > 0 && domainCount === 0) {
    return { label: 'Connect a domain', href: `${href}/domains` };
  }
  if (memberCount <= 1) {
    return { label: 'Invite a teammate', href: `${href}/members` };
  }
  return null;
}
