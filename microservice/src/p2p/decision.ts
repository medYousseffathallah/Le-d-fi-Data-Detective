import type { SoulCheck } from './souls';
import { SoulCheckError, type SoulVerdict } from './detective';

/** The visitor's last decision about a soul check, kept on this device only. */

const STORAGE_KEY = 'musee-2046-soul-decision';
const REASON_MIN = 5;
const REASON_MAX = 1_000;

export interface SoulDecision {
  readonly choice: 'accepted' | 'flagged';
  readonly reason: string;
  readonly author: string;
  readonly decidedAt: number;
  readonly comparison: SoulCheck['comparison'];
  readonly proofHash: string;
  readonly source: SoulVerdict['source'];
}

export type DecisionStore = Pick<Storage, 'getItem' | 'setItem'>;

export function saveSoulDecision(
  verdict: SoulVerdict,
  input: { readonly choice: SoulDecision['choice']; readonly reason?: string; readonly author: string },
  store?: DecisionStore,
  now: number = Date.now(),
): SoulDecision {
  const reason = (input.reason ?? '').trim();
  const length = [...reason].length;
  // A reason is mandatory to leave an anomaly flagged, optional to accept.
  if (length > REASON_MAX || (length < REASON_MIN && (input.choice === 'flagged' || length > 0))) {
    throw new SoulCheckError(`Le motif doit contenir entre ${REASON_MIN} et ${REASON_MAX} caractères.`);
  }
  const decision: SoulDecision = {
    choice: input.choice,
    reason,
    author: input.author,
    decidedAt: now,
    comparison: verdict.comparison,
    proofHash: verdict.proofHash,
    source: verdict.source,
  };
  try {
    (store ?? localStorage).setItem(STORAGE_KEY, JSON.stringify(decision));
  } catch {
    throw new SoulCheckError('La décision n’a pas pu être enregistrée sur cet appareil.');
  }
  return decision;
}

export function loadSoulDecision(store?: DecisionStore): SoulDecision | null {
  try {
    const raw = (store ?? localStorage).getItem(STORAGE_KEY);
    const value = raw ? (JSON.parse(raw) as Partial<SoulDecision> | null) : null;
    if (
      !value ||
      (value.choice !== 'accepted' && value.choice !== 'flagged') ||
      typeof value.reason !== 'string' ||
      typeof value.author !== 'string' ||
      typeof value.decidedAt !== 'number' ||
      typeof value.proofHash !== 'string' ||
      typeof value.comparison?.initialValue !== 'number' ||
      typeof value.comparison.estimatedCorrectedValue !== 'number'
    ) {
      return null;
    }
    return value as SoulDecision;
  } catch {
    return null;
  }
}
