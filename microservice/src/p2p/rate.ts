/** One accepted event in a sliding window: when it arrived and how many bytes it carried. */
export interface WindowEntry {
  readonly at: number;
  readonly bytes: number;
}

export interface WindowLimits {
  readonly windowMs: number;
  readonly maxEvents: number;
  readonly maxBytes: number;
}

export interface Admission {
  readonly admitted: boolean;
  readonly entries: readonly WindowEntry[];
}

/** Drop entries older than the window. Clock skew: entries from the future are kept. */
export function pruneWindow(
  entries: readonly WindowEntry[],
  now: number,
  windowMs: number,
): WindowEntry[] {
  return entries.filter((entry) => now - entry.at < windowMs);
}

/**
 * Admit one event of `bytes` if it fits both the event count and the byte
 * budget of the window. Rejected events are not recorded, so a flood cannot
 * push a sender into a longer penalty than the window itself.
 */
export function admitEvent(
  entries: readonly WindowEntry[],
  now: number,
  bytes: number,
  limits: WindowLimits,
): Admission {
  const live = pruneWindow(entries, now, limits.windowMs);
  const usedBytes = live.reduce((sum, entry) => sum + entry.bytes, 0);
  if (
    live.length >= limits.maxEvents ||
    usedBytes + bytes > limits.maxBytes
  ) {
    return { admitted: false, entries: live };
  }
  return { admitted: true, entries: [...live, { at: now, bytes }] };
}
