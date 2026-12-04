import { describe, expect, it } from 'vitest';
import { admitEvent, pruneWindow } from '../../src/p2p/rate';

const limits = { windowMs: 1_000, maxEvents: 2, maxBytes: 100 };

describe('admitEvent', () => {
  it('admits events within both the count and byte budget', () => {
    const first = admitEvent([], 0, 40, limits);
    expect(first.admitted).toBe(true);
    const second = admitEvent(first.entries, 1, 40, limits);
    expect(second.admitted).toBe(true);
  });

  it('rejects once the event count is reached within the window', () => {
    let entries = admitEvent([], 0, 1, limits).entries;
    entries = admitEvent(entries, 1, 1, limits).entries;
    expect(admitEvent(entries, 2, 1, limits).admitted).toBe(false);
  });

  it('rejects when the byte budget would be exceeded, without recording the event', () => {
    const first = admitEvent([], 0, 90, limits);
    const rejected = admitEvent(first.entries, 1, 20, limits);
    expect(rejected.admitted).toBe(false);
    expect(rejected.entries).toHaveLength(1);
  });

  it('frees budget once events age out of the window', () => {
    const first = admitEvent([], 0, 90, limits);
    expect(admitEvent(first.entries, 999, 20, limits).admitted).toBe(false);
    expect(admitEvent(first.entries, 1_000, 20, limits).admitted).toBe(true);
  });

  it('keeps events with future timestamps (clock skew) inside the window', () => {
    const entries = [{ at: 5_000, bytes: 10 }];
    expect(pruneWindow(entries, 0, 1_000)).toEqual(entries);
  });
});
