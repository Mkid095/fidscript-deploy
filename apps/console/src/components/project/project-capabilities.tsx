import Link from 'next/link';

/**
 * The capabilities.
 *
 * A capability is something the project can use beyond the shape. What is
 * shown here is what is **true** — and what the platform cannot do yet says
 * so, rather than showing a switch that would do nothing.
 *
 * Email is on when the project has a mail domain: that is what "on" means
 * here, and the way to turn it on is to add one.
 */
export function ProjectCapabilities({
  emailDomains,
  projectSlug,
}: {
  emailDomains: number;
  projectSlug: string;
}) {
  const emailOn = emailDomains > 0;

  return (
    <section className="rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 overflow-hidden">
      <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Capabilities
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          What else this project can use.
        </p>
      </div>
      <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80 text-xs">
        <CapabilityRow
          name="Email"
          state={emailOn ? 'On' : 'Off'}
          detail="Mail domains and mailboxes for this project."
          href={`/projects/${projectSlug}/email`}
        />
        <CapabilityRow
          name="WhatsApp"
          state="Not available yet"
          detail="The instances live in the WhatsApp platform's console."
          href={`/projects/${projectSlug}/whatsapp`}
        />
        <CapabilityRow
          name="Packages"
          state="On"
          detail="The registry, and how to publish to it."
          href={`/projects/${projectSlug}/packages`}
        />
      </div>
    </section>
  );
}

function CapabilityRow({
  name,
  state,
  detail,
  href,
}: {
  name: string;
  state: string;
  detail: string;
  href: string;
}) {
  const open = state === 'On';
  return (
    <div className="px-6 py-3.5 flex items-center justify-between gap-3">
      <div>
        <div className="font-medium text-zinc-900 dark:text-zinc-100">
          {name}
        </div>
        <div className="text-zinc-500 dark:text-zinc-400">
          {state === 'Not available yet' ? detail : state}
        </div>
      </div>
      <Link
        href={href}
        className={`font-medium ${
          open
            ? 'text-orange-600 dark:text-orange-400 hover:underline'
            : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'
        }`}
      >
        {open ? 'Open' : 'Turn on'}
      </Link>
    </div>
  );
}
