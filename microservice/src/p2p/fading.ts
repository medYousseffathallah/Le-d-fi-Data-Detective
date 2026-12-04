/**
 * Fading hides old memories without deleting them. Freshness decays
 * exponentially from the last touch; restoring a memory touches it again.
 */
export const FADE_TAU_MS = 30 * 24 * 60 * 60 * 1000;
export const HIDE_THRESHOLD = 0.15;

/** Negative ages (clock skew, a peer ahead of us) clamp to zero. */
export function freshness(
  lastTouched: number,
  now: number,
  tauMs: number = FADE_TAU_MS,
): number {
  const age = Math.max(0, now - lastTouched);
  return Math.exp(-age / tauMs);
}

export function isFaded(
  lastTouched: number,
  now: number,
  tauMs: number = FADE_TAU_MS,
): boolean {
  return freshness(lastTouched, now, tauMs) < HIDE_THRESHOLD;
}
