import type { SpaceReport } from '@/lib/api/metrics';
import type { StorageSegment } from '@/lib/design/types';

const GIB = 1024 ** 3;

/**
 * The space report into the design's storage-allocation segments.
 *
 * What the docker categories do not hold of the used disk is the host
 * itself: the system files, the workspaces, the data in /home and /opt.
 * It is what remains, and it is shown as such — not named as something
 * the report measured.
 */
export function toStorageSegments(space: SpaceReport): {
  segments: StorageSegment[];
  totalGb: number;
} {
  const total = space.disk.total / GIB;
  const used = space.disk.used / GIB;
  const free = Math.max(0, total - used);

  const images = space.docker.images.total / GIB;
  const cache = space.docker.buildCache.total / GIB;
  const containers = space.docker.containers.total / GIB;
  const volumes = space.docker.volumes.total / GIB;

  const dockerSum = images + cache + containers + volumes;
  const system = Math.max(0, used - dockerSum);

  return {
    totalGb: total,
    segments: [
      {
        id: 'system',
        label: 'OS & Host Data',
        gb: Number(system.toFixed(1)),
        note: 'Root filesystem & platform state',
        colorClass: 'bg-zinc-600 dark:bg-zinc-500',
        hex: '#71717a',
      },
      {
        id: 'images',
        label: 'Container Images',
        gb: Number(images.toFixed(1)),
        note: `${(space.docker.images.reclaimable / GIB).toFixed(1)} GB reclaimable`,
        colorClass: 'bg-sky-500',
        hex: '#0ea5e9',
      },
      {
        id: 'cache',
        label: 'Build Cache',
        gb: Number(cache.toFixed(1)),
        note: 'Docker BuildKit layers',
        colorClass: 'bg-orange-500',
        hex: '#f97316',
      },
      {
        id: 'volumes',
        label: 'Volumes',
        gb: Number(volumes.toFixed(1)),
        note: 'Postgres, MinIO & Loki',
        colorClass: 'bg-emerald-500',
        hex: '#10b981',
      },
      {
        id: 'containers',
        label: 'Container Layers',
        gb: Number(containers.toFixed(1)),
        note: 'Writable layers of the running containers',
        colorClass: 'bg-violet-500',
        hex: '#8b5cf6',
      },
      {
        id: 'free',
        label: 'Available Free',
        gb: Number(free.toFixed(1)),
        note: 'Headroom before the gate',
        colorClass: 'bg-zinc-200 dark:bg-zinc-800',
        hex: '#27272a',
      },
    ],
  };
}
