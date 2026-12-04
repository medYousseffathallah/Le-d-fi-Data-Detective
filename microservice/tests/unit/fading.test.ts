import { describe, expect, it } from 'vitest';
import { FADE_TAU_MS, freshness, HIDE_THRESHOLD, isFaded } from '../../src/p2p/fading';

const NOW = 1_800_000_000_000;

describe('freshness', () => {
  it('is 1 for a memory touched now', () => {
    expect(freshness(NOW, NOW)).toBe(1);
  });

  it('decays exponentially with age', () => {
    expect(freshness(NOW - FADE_TAU_MS, NOW)).toBeCloseTo(Math.exp(-1), 10);
  });

  it('clamps negative ages (clock skew) to zero', () => {
    expect(freshness(NOW + 60_000, NOW)).toBe(1);
  });
});

describe('isFaded', () => {
  it('hides a memory only below the threshold, never deletes it', () => {
    const justFresh = NOW - FADE_TAU_MS * 1.8;
    const justFaded = NOW - FADE_TAU_MS * 2;
    expect(freshness(justFresh, NOW)).toBeGreaterThan(HIDE_THRESHOLD);
    expect(isFaded(justFresh, NOW)).toBe(false);
    expect(isFaded(justFaded, NOW)).toBe(true);
  });

  it('restoring a memory (touching lastTouched) makes it visible again', () => {
    const old = NOW - FADE_TAU_MS * 5;
    expect(isFaded(old, NOW)).toBe(true);
    expect(isFaded(NOW, NOW)).toBe(false);
  });
});
