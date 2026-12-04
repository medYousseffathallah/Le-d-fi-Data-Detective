import type { PresenceSession } from './presence';

/**
 * The "one soul = one browser" check, run entirely in the browser. It never
 * changes the sessions it is given and sends nothing anywhere.
 */

export interface SoulRecord {
  /** Per-snapshot label (`sess-a`, ...), never the transport id. */
  readonly recordId: string;
  /** Per-snapshot pseudonym (`p1`, ...), never the key hash. */
  readonly participantHash: string;
  readonly value: 1;
  readonly gallery: 'hall';
}

export interface SoulDuplicate {
  readonly recordId: string;
  readonly issue: 'duplicate';
  readonly duplicateOf: string;
  readonly excludedValue: 1;
  /** Service explanation, to be rendered as text only. Absent for a local check. */
  readonly reason?: string;
}

export interface SoulCheck {
  readonly sourceDataPreserved: true;
  readonly faultyRecords: readonly SoulDuplicate[];
  readonly comparison: {
    readonly initialValue: number;
    readonly estimatedCorrectedValue: number;
    readonly delta: number;
    /**
     * Percentage of the initial value, rounded to two decimals like the Data
     * Detective engine. `null` when the initial value is 0 (empty hall).
     */
    readonly deltaPercent: number | null;
    readonly percentBase: 'initial';
    readonly unit: 'âmes';
  };
}

/** Same rounding as the engine's `round2(((c - i) / i) * 100)`, without a negative zero. */
export function soulDeltaPercent(initialValue: number, delta: number): number | null {
  if (initialValue === 0) return null;
  const raw = Math.round((delta / initialValue) * 100 * 100) / 100;
  return Object.is(raw, -0) ? 0 : raw;
}

/** 0 -> a, 25 -> z, 26 -> aa. */
function letters(index: number): string {
  const prefix = index >= 26 ? letters(Math.floor(index / 26) - 1) : '';
  return prefix + String.fromCharCode(97 + (index % 26));
}

/**
 * Freeze the sessions into records that carry no identifier reusable between
 * two checks. Order is deterministic: arrival time, then session id.
 */
export function buildSoulSnapshot(sessions: readonly PresenceSession[]): readonly SoulRecord[] {
  const ordered = [...sessions].sort(
    (first, second) =>
      first.joinedAt - second.joinedAt ||
      (first.sessionId < second.sessionId ? -1 : first.sessionId > second.sessionId ? 1 : 0),
  );
  const pseudonyms = new Map<string, string>();
  return Object.freeze(
    ordered.map((session, index) => {
      const pseudonym = pseudonyms.get(session.participantHash) ?? `p${pseudonyms.size + 1}`;
      pseudonyms.set(session.participantHash, pseudonym);
      return Object.freeze({
        recordId: `sess-${letters(index)}`,
        participantHash: pseudonym,
        value: 1 as const,
        gallery: 'hall' as const,
      });
    }),
  );
}

/** Keep the first record of each participant and report the rest as duplicates. */
export function checkSouls(records: readonly SoulRecord[]): SoulCheck {
  const first = new Map<string, string>();
  const faultyRecords: SoulDuplicate[] = [];
  for (const record of records) {
    const original = first.get(record.participantHash);
    if (original === undefined) first.set(record.participantHash, record.recordId);
    else {
      faultyRecords.push({
        recordId: record.recordId,
        issue: 'duplicate',
        duplicateOf: original,
        excludedValue: 1,
      });
    }
  }
  const initialValue = records.length;
  const delta = first.size - initialValue;
  return {
    sourceDataPreserved: true,
    faultyRecords,
    comparison: {
      initialValue,
      estimatedCorrectedValue: first.size,
      delta,
      deltaPercent: soulDeltaPercent(initialValue, delta),
      percentBase: 'initial',
      unit: 'âmes',
    },
  };
}

/**
 * Local fingerprint of a snapshot, for tracing a decision. It depends only on
 * the records. It is not the Data Detective service's proofHash.
 */
export async function snapshotHash(records: readonly SoulRecord[]): Promise<string> {
  const canonical = JSON.stringify([
    'musee-2046-souls-v1',
    ...records.map((record) => [record.recordId, record.participantHash]),
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Demo helper: a local copy with one session duplicated. It is never broadcast. */
export function withReplayedDuplicate(
  sessions: readonly PresenceSession[],
): readonly PresenceSession[] {
  const source = sessions.find((session) => session.self) ?? sessions[0];
  if (!source) return [...sessions];
  return [
    ...sessions,
    {
      ...source,
      sessionId: `rejeu-${source.sessionId}`,
      joinedAt: source.joinedAt + 1,
      self: false,
    },
  ];
}
