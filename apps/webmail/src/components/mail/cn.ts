/**
 * The class combiner the mail kit composes from: truthy class
 * strings, arrays, and `{ [className: string]: boolean }` objects.
 * No dependency, the reference design's own.
 */
export function cn(
  ...parts: Array<string | false | null | undefined | Record<string, boolean | undefined>>
): string {
  const out: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (typeof part === 'string') {
      if (part) out.push(part);
    } else {
      for (const [key, val] of Object.entries(part)) {
        if (val) out.push(key);
      }
    }
  }
  return out.join(' ');
}
