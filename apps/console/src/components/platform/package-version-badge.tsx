'use client';

import { Badge } from '@/components/ui/feedback';

/**
 * The running number of a platform package, read from the registry at render
 * time and shown next to an install line. The number is the registry's own
 * answer, not a constant baked into the build — so the version a page shows
 * is the one an install will actually get. A null (the registry did not
 * answer) shows the name alone, not a guessed number.
 */
export function PackageVersionBadge({
  name,
  version,
  note,
}: {
  name: string;
  version?: string | null;
  note?: string;
}) {
  return (
    <Badge tone="neutral">
      {name}
      {version ? <span className="ml-1.5 opacity-70">v{version}</span> : null}
      {note ? <span className="ml-1.5 opacity-60">{note}</span> : null}
    </Badge>
  );
}
