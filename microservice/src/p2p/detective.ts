import { checkSouls, snapshotHash, type SoulCheck, type SoulDuplicate, type SoulRecord } from './souls';

/**
 * Optional Data Detective check of a frozen soul snapshot. Call it only on an
 * explicit visitor action. Only the four pseudonymous record fields are sent,
 * as a persisted review (`POST /api/v1/reviews`); when the service cannot
 * answer, the check runs locally instead.
 */

const DEFAULT_TIMEOUT_MS = 4_000;
const REVIEWS_PATH = 'api/v1/reviews';
const REVIEW_STORAGE_KEY = 'musee-2046-soul-review';
const REVIEW_ID_PATTERN = /^rev_[0-9a-f]{32}$/;
const PROOF_HASH_PATTERN = /^[0-9a-f]{64}$/;
const TEXT_MAX = 1_000;

export const SOUL_CASE_ID = 'case-soul-counter';
export const SOUL_RULE_TYPE = 'sum_deduplicate';
export const SOUL_CONFIG = {
  valueField: 'value',
  recordIdField: 'recordId',
  uniqueKeyFields: ['participantHash'],
  galleryField: 'gallery',
  unit: 'âmes',
  entityLabelSingular: 'âme',
  entityLabelPlural: 'âmes',
} as const;

const FALLBACK_UNREACHABLE = 'Service injoignable : vérification locale.';
const FALLBACK_NO_REVIEWS = 'Service sans revues : vérification locale.';
const FALLBACK_UNUSABLE = 'Réponse du service inutilisable.';

export interface DetectiveOptions {
  /** Base URL of the Data Detective service. Without it nothing is sent. */
  readonly serviceUrl?: string;
  readonly timeoutMs?: number;
  readonly fetcher?: typeof fetch;
}

/** Device storage for the decision and the last review pointer (localStorage by default). */
export type DecisionStore = Pick<Storage, 'getItem' | 'setItem'>;

export interface VerifyOptions extends DetectiveOptions {
  readonly store?: DecisionStore;
}

/** A decision as recorded by the service on a review. Texts are rendered as text only. */
export interface RemoteSoulDecision {
  readonly decisionId: string;
  readonly decision: 'accepted' | 'flagged';
  readonly reason: string;
  readonly actor: string;
  readonly createdAt: string;
  readonly proofHash: string;
  readonly reviewId: string | null;
}

export interface SoulVerdict extends SoulCheck {
  readonly source: 'service' | 'local';
  /** The service proofHash, or the local snapshot hash. See `source`. */
  readonly proofHash: string;
  /** Service text, to be rendered as text only. */
  readonly summary?: string;
  readonly impactExplanation?: string;
  /** French, set when a configured service could not be used. */
  readonly fallbackReason?: string;
  /** Persisted review on the service (`rev_` + 32 hex), when `source` is `service`. */
  readonly reviewId?: string;
  /** True when the service already knew this exact snapshot. */
  readonly deduplicated?: boolean;
  readonly latestDecision?: RemoteSoulDecision | null;
}

export type SoulReviewResponse =
  | { readonly ok: true; readonly found: false }
  | {
      readonly ok: true;
      readonly found: true;
      readonly verdict: SoulVerdict;
      readonly decisions: readonly RemoteSoulDecision[];
    }
  | { readonly ok: false; readonly reason: string; readonly status?: number };

/** The service refused the snapshot; the message is French and safe to display. */
export class SoulCheckError extends Error {}

/* ------------------------------ Transport ------------------------------ */

/** Service URL joined with `path`. HTTPS only, except plain HTTP on the local machine. */
export function serviceEndpoint(serviceUrl: string, path: string): string {
  let base: URL;
  try {
    base = new URL(serviceUrl.endsWith('/') ? serviceUrl : `${serviceUrl}/`);
  } catch {
    throw new SoulCheckError('Adresse du service de vérification invalide.');
  }
  const local = base.hostname === 'localhost' || base.hostname === '127.0.0.1';
  if (
    base.username ||
    base.password ||
    !(base.protocol === 'https:' || (local && base.protocol === 'http:'))
  ) {
    throw new SoulCheckError('Adresse du service de vérification invalide.');
  }
  return new URL(path, base).href;
}

export interface ServiceReply {
  readonly status: number;
  /** Parsed JSON body, or `undefined` when the body is not JSON. */
  readonly body: unknown;
}

class ServiceTimeout extends Error {}

/**
 * One request to the service. A single timer covers both the response and its
 * body, even with a fetcher that ignores the abort signal. Rejects on network
 * failure or timeout.
 */
export async function requestService(
  url: string,
  init: { readonly method: 'GET' | 'POST'; readonly headers?: Record<string, string>; readonly body?: string },
  options: DetectiveOptions,
): Promise<ServiceReply> {
  const fetcher = options.fetcher ?? fetch;
  const abort = new AbortController();
  const timedOut = new Promise<never>((_resolve, reject) => {
    abort.signal.addEventListener('abort', () => reject(new ServiceTimeout()), { once: true });
  });
  timedOut.catch(() => undefined);
  const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await Promise.race([
      fetcher(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        redirect: 'error',
        signal: abort.signal,
      }),
      timedOut,
    ]);
    let body: unknown;
    try {
      body = await Promise.race([response.json() as Promise<unknown>, timedOut]);
    } catch (error) {
      if (error instanceof ServiceTimeout || abort.signal.aborted) throw error;
      body = undefined;
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------- Parsing ------------------------------- */

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const optionalText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value.slice(0, TEXT_MAX) : undefined;

const errorCode = (body: unknown): unknown => asObject(asObject(body).error).code;

/** Throws unless every record is a per-snapshot pseudonym of one hall session. */
export function assertPseudonymous(records: readonly SoulRecord[]): void {
  for (const record of records as readonly unknown[]) {
    const { recordId, participantHash, value, gallery } = asObject(record);
    if (
      typeof recordId !== 'string' ||
      !/^sess-[a-z]+$/.test(recordId) ||
      typeof participantHash !== 'string' ||
      !/^p[1-9]\d*$/.test(participantHash) ||
      value !== 1 ||
      gallery !== 'hall'
    ) {
      throw new SoulCheckError('Instantané refusé : seules des fiches pseudonymes du hall peuvent être vérifiées.');
    }
  }
}

/** Rebuilt field by field so that nothing else can leave the device. */
function whitelisted(records: readonly SoulRecord[]): SoulRecord[] {
  return records.map(({ recordId, participantHash, value, gallery }) => ({
    recordId,
    participantHash,
    value,
    gallery,
  }));
}

function isPseudonymous(records: readonly SoulRecord[]): boolean {
  try {
    assertPseudonymous(records);
    return true;
  } catch {
    return false;
  }
}

export function parseRemoteDecision(value: unknown): RemoteSoulDecision | null {
  const entry = asObject(value);
  const { decisionId, decision, reason, actor, createdAt, proofHash, reviewId } = entry;
  if (
    typeof decisionId !== 'string' ||
    (decision !== 'accepted' && decision !== 'flagged') ||
    typeof reason !== 'string' ||
    typeof actor !== 'string' ||
    typeof createdAt !== 'string' ||
    typeof proofHash !== 'string' ||
    !(reviewId === null || reviewId === undefined || typeof reviewId === 'string')
  ) {
    return null;
  }
  return {
    decisionId: decisionId.slice(0, 200),
    decision,
    reason: reason.slice(0, TEXT_MAX),
    actor: actor.slice(0, 200),
    createdAt: createdAt.slice(0, 64),
    proofHash: proofHash.slice(0, 128),
    reviewId: typeof reviewId === 'string' ? reviewId.slice(0, 200) : null,
  };
}

function parseDecisions(value: unknown): RemoteSoulDecision[] {
  if (!Array.isArray(value)) return [];
  return value.map(parseRemoteDecision).filter((entry): entry is RemoteSoulDecision => entry !== null);
}

/**
 * Turn a review payload (`{ review, result, latestDecision }`) into a verdict,
 * only if it describes exactly `records` under the soul case and agrees with
 * the local check. Returns null otherwise.
 */
function reviewVerdict(records: readonly SoulRecord[], payload: unknown): SoulVerdict | null {
  const root = asObject(payload);
  const review = asObject(root.review);
  const result = asObject(root.result);
  const comparison = asObject(result.comparison);
  const anomaly = asObject(result.anomaly);
  const { proofHash } = asObject(result.reproducibility);
  if (
    typeof proofHash !== 'string' ||
    !PROOF_HASH_PATTERN.test(proofHash) ||
    review.reviewId !== `rev_${proofHash.slice(0, 32)}` ||
    review.proofHash !== proofHash ||
    review.caseId !== SOUL_CASE_ID ||
    review.ruleType !== SOUL_RULE_TYPE ||
    result.sourceDataPreserved !== true
  ) {
    return null;
  }
  const local = checkSouls(records);
  if (
    comparison.initialValue !== local.comparison.initialValue ||
    comparison.estimatedCorrectedValue !== local.comparison.estimatedCorrectedValue
  ) {
    return null;
  }
  const remoteFaulty = Array.isArray(anomaly.faultyRecords) ? anomaly.faultyRecords : [];
  if (remoteFaulty.length !== local.faultyRecords.length) return null;
  const reasons = new Map<string, string | undefined>();
  for (const entry of remoteFaulty) {
    const { recordId, duplicateOf, reason } = asObject(entry);
    if (typeof recordId !== 'string' || typeof duplicateOf !== 'string') return null;
    reasons.set(`${recordId}\u0000${duplicateOf}`, optionalText(reason));
  }
  const faultyRecords: SoulDuplicate[] = [];
  for (const duplicate of local.faultyRecords) {
    const key = `${duplicate.recordId}\u0000${duplicate.duplicateOf}`;
    if (!reasons.has(key)) return null;
    const reason = reasons.get(key);
    faultyRecords.push(reason === undefined ? duplicate : { ...duplicate, reason });
  }
  const summary = optionalText(anomaly.summary);
  const impactExplanation = optionalText(comparison.impactExplanation);
  return {
    ...local,
    faultyRecords,
    source: 'service',
    proofHash,
    reviewId: review.reviewId,
    ...(summary === undefined ? {} : { summary }),
    ...(impactExplanation === undefined ? {} : { impactExplanation }),
    latestDecision: parseRemoteDecision(root.latestDecision),
  };
}

/* ------------------------- Last review pointer ------------------------- */

/** Remember the last service review on this device. Returns false if storage failed. */
export function saveLastSoulReviewId(reviewId: string, store?: DecisionStore): boolean {
  if (!REVIEW_ID_PATTERN.test(reviewId)) return false;
  try {
    (store ?? localStorage).setItem(REVIEW_STORAGE_KEY, reviewId);
    return true;
  } catch {
    return false;
  }
}

export function loadLastSoulReviewId(store?: DecisionStore): string | null {
  try {
    const value = (store ?? localStorage).getItem(REVIEW_STORAGE_KEY);
    return typeof value === 'string' && REVIEW_ID_PATTERN.test(value) ? value : null;
  } catch {
    return null;
  }
}

/* ------------------------------- Actions ------------------------------- */

export async function verifySouls(
  records: readonly SoulRecord[],
  options: VerifyOptions = {},
): Promise<SoulVerdict> {
  const local = async (fallbackReason?: string): Promise<SoulVerdict> => ({
    ...checkSouls(records),
    source: 'local',
    proofHash: await snapshotHash(records),
    ...(fallbackReason ? { fallbackReason } : {}),
  });
  // The service refuses an empty snapshot (422); an empty hall needs no proof.
  if (!options.serviceUrl || records.length === 0) return local();
  assertPseudonymous(records);
  const url = serviceEndpoint(options.serviceUrl, REVIEWS_PATH);
  const sent = whitelisted(records);
  let reply: ServiceReply;
  try {
    reply = await requestService(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caseId: SOUL_CASE_ID,
          ruleType: SOUL_RULE_TYPE,
          records: sent,
          config: SOUL_CONFIG,
        }),
      },
      options,
    );
  } catch {
    return local(FALLBACK_UNREACHABLE);
  }
  const { status, body } = reply;
  if (status === 404 || status === 405 || status === 501) return local(FALLBACK_NO_REVIEWS);
  if (status === 400 || status === 413 || status === 415 || status === 422) {
    throw new SoulCheckError(`Le service a refusé la vérification (erreur ${status}).`);
  }
  if (status !== 200 && status !== 201) return local(FALLBACK_UNREACHABLE);
  const verdict = reviewVerdict(sent, body);
  if (!verdict) return local(FALLBACK_UNUSABLE);
  saveLastSoulReviewId(verdict.reviewId ?? '', options.store);
  return { ...verdict, deduplicated: asObject(body).deduplicated === true };
}

async function readReview(path: string, options: DetectiveOptions): Promise<SoulReviewResponse> {
  if (!options.serviceUrl) {
    return { ok: false, reason: 'Aucun service de vérification configuré.' };
  }
  const url = serviceEndpoint(options.serviceUrl, path);
  let reply: ServiceReply;
  try {
    reply = await requestService(url, { method: 'GET' }, options);
  } catch {
    return { ok: false, reason: 'Service injoignable.' };
  }
  const { status, body } = reply;
  if (status === 404 && errorCode(body) === 'REVIEW_NOT_FOUND') return { ok: true, found: false };
  if (status === 404 || status === 405 || status === 501) {
    return { ok: false, reason: 'Service sans revues.', status };
  }
  if (status !== 200) return { ok: false, reason: `Service indisponible (erreur ${status}).`, status };
  const root = asObject(body);
  const snapshot = asObject(root.snapshot);
  const records = Array.isArray(snapshot.records) ? (snapshot.records as SoulRecord[]) : null;
  if (!records || snapshot.ruleType !== SOUL_RULE_TYPE || !isPseudonymous(records)) {
    return { ok: false, reason: FALLBACK_UNUSABLE, status };
  }
  const verdict = reviewVerdict(whitelisted(records), body);
  if (!verdict) return { ok: false, reason: FALLBACK_UNUSABLE, status };
  return { ok: true, found: true, verdict, decisions: parseDecisions(root.decisions) };
}

/** Read a persisted soul review (`GET /api/v1/reviews/:reviewId`). */
export async function fetchSoulReview(
  reviewId: string,
  options: DetectiveOptions = {},
): Promise<SoulReviewResponse> {
  if (!REVIEW_ID_PATTERN.test(reviewId)) {
    return { ok: false, reason: 'Identifiant de revue invalide.' };
  }
  return readReview(`${REVIEWS_PATH}/${encodeURIComponent(reviewId)}`, options);
}

/** Read the latest soul review of the museum (`GET /api/v1/cases/case-soul-counter/reviews/latest`). */
export async function fetchLatestSoulReview(options: DetectiveOptions = {}): Promise<SoulReviewResponse> {
  return readReview(`api/v1/cases/${encodeURIComponent(SOUL_CASE_ID)}/reviews/latest`, options);
}
