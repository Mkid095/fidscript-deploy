import { browserApi } from './browser';
import type { ContainerStat } from './metrics';

/**
 * The machine's containers, read from the browser.
 *
 * The page's own live reads — the state the strip, the matrix, and the
 * fault banner show — go through the proxy, which carries the session:
 * no token ever reaches the page.
 */
export type { ContainerStat };

/**
 * Restart one container from the browser — the same hands the operator
 * gets on the System screen.
 */
export async function restartContainer(
  name: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    return await browserApi.post<{ ok: boolean; error?: string }>(
      `/system/containers/${encodeURIComponent(name)}/restart`,
    );
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'The restart failed.',
    };
  }
}

/** The last lines a container said, so the failure can be read. */
export async function containerLogTail(
  name: string,
  tail = 40,
): Promise<{ ok: boolean; lines: string[]; error?: string }> {
  try {
    return await browserApi.get<{ ok: boolean; lines: string[]; error?: string }>(
      `/system/containers/${encodeURIComponent(name)}/logs?tail=${tail}`,
    );
  } catch (err) {
    return {
      ok: false,
      lines: [],
      error: err instanceof Error ? err.message : 'The log tail failed.',
    };
  }
}
