'use client';

import { useEffect, useState } from 'react';

/**
 * A person's face: the picture the address has on file, or a Gravatar when
 * that address registered one — otherwise the initials stand in, so a face
 * is *always* there.
 *
 * The probe goes to /api/avatar?email=…: the app's own picture first, then
 * the Gravatar keyed to the address (see that route), then a 404. A failed
 * probe is not a failed page — the initials simply stay, as the app's
 * monogram does for any sender nobody has a face for yet.
 */

interface SenderAvatarProps {
  /** The address the face is looked up by. */
  email: string;
  /** The letters the fallback circle shows when there is no face. */
  initials: string;
  /** The circle's diameter; the default is the sender header's size. */
  size?: 'sm' | 'md';
}

const SIZES = {
  sm: { box: 'h-8 w-8', text: 'text-[11px]' },
  md: { box: 'h-10 w-10', text: 'text-xs' },
} as const;

const RING =
  'shrink-0 rounded-full border border-accent/30 bg-accent/10 font-display font-bold text-accent dark:border-accent/30 dark:bg-accent-soft/20 dark:text-accent';

export function SenderAvatar({ email, initials, size = 'md' }: SenderAvatarProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const address = email.trim().toLowerCase();

  useEffect(() => {
    setSrc(null);
    setFailed(false);
    if (!address) return;
    let cancelled = false;
    const url = `/api/avatar?email=${encodeURIComponent(address)}`;
    fetch(url, { method: 'HEAD', cache: 'force-cache' })
      .then((res) => {
        if (!cancelled && res.ok) setSrc(url);
        else if (!cancelled) setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [address]);

  const { box, text } = SIZES[size];

  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        onError={() => setFailed(true)}
        className={`${box} shrink-0 rounded-full border border-rail object-cover dark:border-rail-light`}
      />
    );
  }
  return (
    <span className={`flex ${box} items-center justify-center ${RING} ${text}`}>
      {initials}
    </span>
  );
}
