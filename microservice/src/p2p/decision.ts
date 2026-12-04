import type { SoulCheck } from './souls';
import {
  requestService,
  serviceEndpoint,
  SoulCheckError,
  type DecisionStore,
  type DetectiveOptions,
  type ServiceReply,
  type SoulVerdict,
} from './detective';

export type { DecisionStore } from './detective';

/**
 * The visitor's last decision about a soul check. It is always kept on this
 * device; when the verdict comes from a service review, it is also recorded
 * on that review (`POST /api/v1/reviews/:reviewId/decisions`).
 */

const STORAGE_KEY = 'musee-2046-soul-decision';
const REASON_MIN = 5;
const REASON_MAX = 1_000;
const ACTOR_MAX = 120;
const DEFAULT_ACTOR = 'Visiteur';
/** Sent to the service only, which requires a reason even to accept. */
const DEFAULT_ACCEPT_REASON = 'Contrôle accepté.';

export interface SoulDecision {
  readonly choice: 'accepted' | 'flagged';
  readonly reason: string;
  readonly author: string;
  readonly decidedAt: number;
  readonly comparison: SoulCheck['comparison'];
  readonly proofHash: string;
  readonly source: SoulVerdict['source'];
  /** Service review the decision belongs to, if any. */
  readonly reviewId?: string;
  /** Service decision id, once the service recorded it. */
  readonly decisionId?: string;
  /** Where the decision lives: on the service (mirrored here) or on this device only. */
  readonly persisted?: 'service' | 'local';
}

export interface SoulDecisionInput {
  readonly choice: SoulDecision['choice'];
  readonly reason?: string;
  readonly author?: string;
  /** Decision this one revises, if any. Part of the idempotency key only. */
  readonly baseDecisionId?: string | null;
}

type DecisionMeta = Pick<SoulDecision, 'reviewId' | 'decisionId' | 'persisted'>;

const codePoints = (text: string): number => [...text].length;

/** A reason is mandatory to leave an anomaly flagged, optional to accept. */
function checkedReason(choice: SoulDecision['choice'], reason: string | undefined): string {
  const text = (reason ?? '').normalize('NFC').trim();
  const length = codePoints(text);
  if (length > REASON_MAX || (length < REASON_MIN && (choice === 'flagged' || length > 0))) {
    throw new SoulCheckError(`Le motif doit contenir entre ${REASON_MIN} et ${REASON_MAX} caractères.`);
  }
  return text;
}

function writeDecision(decision: SoulDecision, store?: DecisionStore): void {
  try {
    (store ?? localStorage).setItem(STORAGE_KEY, JSON.stringify(decision));
  } catch {
    throw new SoulCheckError('La décision n’a pas pu être enregistrée sur cet appareil.');
  }
}

function buildDecision(
  verdict: SoulVerdict,
  choice: SoulDecision['choice'],
  reason: string,
  author: string,
  now: number,
  meta: DecisionMeta = {},
): SoulDecision {
  const reviewId = meta.reviewId ?? verdict.reviewId;
  return {
    choice,
    reason,
    author,
    decidedAt: now,
    comparison: verdict.comparison,
    proofHash: verdict.proofHash,
    source: verdict.source,
    ...(reviewId === undefined ? {} : { reviewId }),
    ...(meta.decisionId === undefined ? {} : { decisionId: meta.decisionId }),
    ...(meta.persisted === undefined ? {} : { persisted: meta.persisted }),
  };
}

/** Keep a decision on this device only. */
export function saveSoulDecision(
  verdict: SoulVerdict,
  input: { readonly choice: SoulDecision['choice']; readonly reason?: string; readonly author: string },
  store?: DecisionStore,
  now: number = Date.now(),
): SoulDecision {
  const decision = buildDecision(verdict, input.choice, checkedReason(input.choice, input.reason), input.author, now);
  writeDecision(decision, store);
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
    // Optional fields written by newer versions; malformed ones are dropped.
    const { reviewId, decisionId, persisted, ...rest } = value;
    return {
      ...(rest as Omit<SoulDecision, 'reviewId' | 'decisionId' | 'persisted'>),
      ...(typeof reviewId === 'string' ? { reviewId } : {}),
      ...(typeof decisionId === 'string' ? { decisionId } : {}),
      ...(persisted === 'service' || persisted === 'local' ? { persisted } : {}),
    };
  } catch {
    return null;
  }
}

/** Same normalization as the service uses for deduplication. */
function normalizeText(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase();
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/** FNV-1a 64-bit over the UTF-8 bytes, as 16 hex digits. */
function fnv1a64(text: string): string {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Deterministic `Idempotency-Key` for a decision on a review: the same
 * visitor resubmitting the same decision gets the service's existing record.
 */
export function soulDecisionIdempotencyKey(
  reviewId: string,
  input: {
    readonly choice: SoulDecision['choice'];
    readonly reason: string;
    readonly author?: string;
    readonly baseDecisionId?: string | null;
  },
): string {
  const payload = JSON.stringify([
    reviewId,
    input.baseDecisionId ?? 'initial',
    input.choice,
    normalizeText(input.reason),
    normalizeText(input.author ?? ''),
  ]);
  return `souls-${fnv1a64(payload)}-${fnv1a64(`${payload}#2`)}`;
}

function checkedActor(author: string | undefined): string {
  const actor = (author ?? '').normalize('NFC').trim();
  if (codePoints(actor) > ACTOR_MAX) {
    throw new SoulCheckError(`Le nom ne doit pas dépasser ${ACTOR_MAX} caractères.`);
  }
  return actor === '' ? DEFAULT_ACTOR : actor;
}

/**
 * Record the visitor's decision: on the service review when the verdict has
 * one, always mirrored on this device. If the service cannot be reached, the
 * decision stays local and `fallbackReason` says so.
 */
export async function submitSoulDecision(
  verdict: SoulVerdict,
  input: SoulDecisionInput,
  options: DetectiveOptions & { readonly store?: DecisionStore; readonly now?: number } = {},
): Promise<SoulDecision & { readonly fallbackReason?: string }> {
  const reason = checkedReason(input.choice, input.reason);
  const actor = checkedActor(input.author);
  const now = options.now ?? Date.now();
  const keepLocal = (fallbackReason?: string): SoulDecision & { readonly fallbackReason?: string } => {
    const decision = buildDecision(verdict, input.choice, reason, actor, now, { persisted: 'local' });
    writeDecision(decision, options.store);
    return fallbackReason ? { ...decision, fallbackReason } : decision;
  };

  const { reviewId } = verdict;
  if (verdict.source !== 'service' || !reviewId || !options.serviceUrl) return keepLocal();

  const url = serviceEndpoint(
    options.serviceUrl,
    `api/v1/reviews/${encodeURIComponent(reviewId)}/decisions`,
  );
  const idempotencyKey = soulDecisionIdempotencyKey(reviewId, {
    choice: input.choice,
    reason,
    author: actor,
    baseDecisionId: input.baseDecisionId,
  });
  let reply: ServiceReply;
  try {
    reply = await requestService(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          decision: input.choice,
          reason: reason === '' ? DEFAULT_ACCEPT_REASON : reason,
          actor,
        }),
      },
      options,
    );
  } catch {
    return keepLocal('Service injoignable : décision gardée sur cet appareil.');
  }

  const { status, body } = reply;
  if (status === 409) {
    throw new SoulCheckError('Cette décision entre en conflit avec une décision déjà enregistrée.');
  }
  if (status === 400 || status === 413 || status === 415 || status === 422) {
    throw new SoulCheckError(`Le service a refusé la décision (erreur ${status}).`);
  }
  if (status !== 200 && status !== 201) {
    return keepLocal(`Service indisponible (erreur ${status}) : décision gardée sur cet appareil.`);
  }
  const remote = typeof body === 'object' && body !== null ? (body as { decision?: unknown }).decision : undefined;
  const decisionId =
    typeof remote === 'object' && remote !== null ? (remote as { decisionId?: unknown }).decisionId : undefined;
  if (typeof decisionId !== 'string' || decisionId === '' || decisionId.length > 200) {
    return keepLocal('Réponse du service inutilisable : décision gardée sur cet appareil.');
  }
  const decision = buildDecision(verdict, input.choice, reason, actor, now, {
    reviewId,
    decisionId,
    persisted: 'service',
  });
  try {
    writeDecision(decision, options.store);
  } catch {
    // Already recorded by the service; the local mirror is a convenience.
  }
  return decision;
}
