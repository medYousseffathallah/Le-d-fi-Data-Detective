import { describe, expect, it } from 'vitest';
import type { PresenceSession } from '../../src/p2p/presence';
import {
  buildSoulSnapshot,
  checkSouls,
  snapshotHash,
  withReplayedDuplicate,
} from '../../src/p2p/souls';

const session = (sessionId: string, participantHash: string, joinedAt: number): PresenceSession => ({
  sessionId,
  participantHash,
  joinedAt,
  self: joinedAt === 1,
});

const three = [session('tab-1', 'hash-x', 1), session('tab-2', 'hash-x', 2), session('tab-3', 'hash-y', 3)];

describe('soul snapshot', () => {
  it('labels sessions and participants per snapshot, with whitelisted fields only', () => {
    expect(buildSoulSnapshot(three)).toEqual([
      { recordId: 'sess-a', participantHash: 'p1', value: 1, gallery: 'hall' },
      { recordId: 'sess-b', participantHash: 'p1', value: 1, gallery: 'hall' },
      { recordId: 'sess-c', participantHash: 'p2', value: 1, gallery: 'hall' },
    ]);
    const serialized = JSON.stringify(buildSoulSnapshot(three));
    expect(serialized).not.toContain('tab-');
    expect(serialized).not.toContain('hash-');
  });

  it('gives the same records and hash whatever the input order', async () => {
    const shuffled = [three[2]!, three[0]!, three[1]!];
    expect(buildSoulSnapshot(shuffled)).toEqual(buildSoulSnapshot(three));
    expect(await snapshotHash(buildSoulSnapshot(shuffled))).toBe(
      await snapshotHash(buildSoulSnapshot(three)),
    );
  });

  it('labels more than 26 sessions uniquely', () => {
    const many = Array.from({ length: 30 }, (_, index) => session(`t${index}`, `h${index}`, index + 1));
    const ids = buildSoulSnapshot(many).map((record) => record.recordId);
    expect(new Set(ids).size).toBe(30);
    expect(ids[26]).toBe('sess-aa');
  });
});

describe('checkSouls', () => {
  it('reports the duplicate and the 3 to 2 gap of the project sheet', () => {
    const result = checkSouls(buildSoulSnapshot(three));
    expect(result.faultyRecords).toEqual([
      { recordId: 'sess-b', issue: 'duplicate', duplicateOf: 'sess-a', excludedValue: 1 },
    ]);
    expect(result.comparison).toMatchObject({
      initialValue: 3,
      estimatedCorrectedValue: 2,
      delta: -1,
      deltaPercent: -33.33,
    });
  });

  it('handles an empty hall', () => {
    expect(checkSouls([]).comparison).toMatchObject({ initialValue: 0, deltaPercent: 0 });
  });
});

describe('withReplayedDuplicate', () => {
  it('adds one duplicate without touching the source sessions', () => {
    const alone = [three[0]!];
    const replayed = withReplayedDuplicate(alone);
    expect(alone).toHaveLength(1);
    expect(checkSouls(buildSoulSnapshot(replayed)).comparison).toMatchObject({
      initialValue: 2,
      estimatedCorrectedValue: 1,
    });
  });
});
