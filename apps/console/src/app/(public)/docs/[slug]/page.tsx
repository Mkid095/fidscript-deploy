import { notFound } from 'next/navigation';

import { LandingNav } from '@/components/landing/landing-nav';
import { DocView } from '@/components/docs/doc-view';
import { findDocPage } from '@/content/docs';
import { getPlatformPackageVersions } from '@/lib/api/registry-versions';

export const metadata = { title: 'The guide · FIDScript' };

/**
 * One page of the guide.
 *
 * The words are written down, not fetched — so they are here even when the
 * platform is having a bad day. The package numbers beside the install
 * blocks are the one live piece: the registry's current `latest`, read at
 * render time (null when it cannot be read, never a guess).
 */
export default async function DocPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const page = findDocPage(slug);

  if (!page) notFound();

  const versions = await getPlatformPackageVersions().catch(() => ({
    cli: null,
    mcp: null,
  }));

  return (
    <div className="min-h-screen bg-canvas">
      <LandingNav />
      <DocView
        page={page}
        versions={{
          '@fidscript-deploy/cli': versions.cli ?? null,
          '@fidscript-deploy/mcp-server': versions.mcp ?? null,
        }}
      />
    </div>
  );
}
