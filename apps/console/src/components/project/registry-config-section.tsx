'use client';

import { CopyButton } from '@/components/design/ui';

import {
  CARD,
  SUB,
  TITLE,
} from './email-design';

/**
 * The registry configuration, generated for this project.
 *
 * Every snippet references the token as an environment variable — the
 * value never appears here. The token was shown once, at the connection;
 * the build reads it from the project's environment, and a machine reads
 * it from its own environment. Nothing on this screen is a secret.
 */
export function RegistryConfigSection({
  projectName,
  projectSlug,
  registryUrl,
  tokenUrl,
  assignedPackages,
  scopes,
}: {
  projectName: string;
  projectSlug: string;
  registryUrl: string;
  tokenUrl: string;
  assignedPackages: string[];
  scopes: string[];
}) {
  const host = registryUrl.replace(/^https?:\/\//, '');
  const scopeLine = scopes.length > 0 ? scopes : ['the registry’s own scopes'];

  const npmrc = [
    `registry=${registryUrl}/`,
    `//${host}/:_authToken=${'${FIDSCRIPT_REGISTRY_TOKEN}'}`,
    'always-auth=true',
  ].join('\n');

  const envVars = [
    '# The registry token, shown once at the connection.',
    '# Set it where the build and the machine run; it is a secret.',
    'FIDSCRIPT_REGISTRY_TOKEN=<the token, shown once>',
    '# The build also reads NPM_TOKEN as the registry auth token.',
  ].join('\n');

  const cli = [
    `# 1. Point npm at the registry, scoped packages first`,
    ...scopeLine.map((scope) => `echo "${scope}:registry=${registryUrl}" >> .npmrc`),
    `# 2. Install one of this project's packages`,
    assignedPackages[0]
      ? `npm install ${assignedPackages[0]} --registry ${registryUrl}`
      : `npm install <a package of the project> --registry ${registryUrl}`,
    `# 3. Publish one (the token comes from the environment, not a file)`,
    `npm publish --registry ${registryUrl}`,
  ].join('\n');

  const agent = [
    `# ${projectName} — private package registry`,
    '',
    `This project uses the Fidscript private registry at ${registryUrl}.`,
    assignedPackages.length > 0
      ? `The packages assigned to this project: ${assignedPackages.join(', ')}.`
      : 'No packages are assigned to this project yet; assign them from the console before installing them.',
    `Install with the project's package manager, pointed at the registry (the .npmrc above).`,
    '',
    'Security rules:',
    '- The registry token lives in the environment as FIDSCRIPT_REGISTRY_TOKEN. Never commit it, print it, or write it into a file, this document, or any generated code.',
    '- Do not install private packages that are not assigned to this project without the owner’s approval.',
    '- Do not publish without the owner’s authorization; publishing is a registry act, not a build step.',
    `The token page for a human is ${tokenUrl}.`,
  ].join('\n');

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <section className={CARD}>
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80">
          <h2 className={TITLE}>.npmrc</h2>
          <p className={`mt-0.5 ${SUB}`}>
            The token is the variable, never the value: the file can be
            committed, the secret cannot.
          </p>
        </div>
        <ConfigBlock code={npmrc} label=".npmrc" />
      </section>

      <section className={CARD}>
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80">
          <h2 className={TITLE}>Environment</h2>
          <p className={`mt-0.5 ${SUB}`}>
            Where the token value belongs: the environment of the build and
            the machine, not a file in the repository.
          </p>
        </div>
        <ConfigBlock code={envVars} label="env" />
      </section>

      <section className={CARD}>
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80">
          <h2 className={TITLE}>CLI</h2>
          <p className={`mt-0.5 ${SUB}`}>
            The same steps from a terminal, on the project’s package manager.
          </p>
        </div>
        <ConfigBlock code={cli} label="shell" />
      </section>

      <section className={CARD}>
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80">
          <h2 className={TITLE}>For an AI coding agent</h2>
          <p className={`mt-0.5 ${SUB}`}>
            The project’s registry rules in one block: what is assigned, how
            to install, and what must never happen. No credentials in it —
            by design.
          </p>
        </div>
        <ConfigBlock code={agent} label="agent instructions" />
      </section>
    </div>
  );
}

function ConfigBlock({ code, label }: { code: string; label: string }) {
  return (
    <div>
      <div className="px-5 py-3 flex items-center justify-between gap-3">
        <span className="text-xs font-semibold font-mono text-zinc-500 dark:text-zinc-400">
          {label}
        </span>
        <CopyButton value={code} label={`Copy ${label}`} />
      </div>
      <pre className="px-5 pb-5 bg-zinc-950 text-zinc-200 text-[11px] font-mono leading-relaxed overflow-x-auto">
        {code}
      </pre>
    </div>
  );
}
