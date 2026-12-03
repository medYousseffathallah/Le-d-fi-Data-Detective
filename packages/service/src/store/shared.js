/**
 * Règles communes aux pilotes de persistance (SQLite et JSON) : validation des
 * entrées, forme publique d'une décision et erreur de conflit d'idempotence.
 */
import { HttpError } from "../errors.js";

const STRING_FIELDS = [
  "decisionId",
  "caseId",
  "decision",
  "reason",
  "normalizedReason",
  "actor",
  "normalizedActor",
  "proofHash",
  "requestHash",
  "createdAt",
];
const NUMBER_FIELDS = ["initialValue", "estimatedCorrectedValue", "delta"];

/** Vérifie qu'une entrée de décision est complète avant écriture. */
export function assertDecisionEntry(entry) {
  if (entry === null || typeof entry !== "object") throw new TypeError("L'entrée de décision doit être un objet.");
  for (const field of STRING_FIELDS) {
    if (typeof entry[field] !== "string" || entry[field] === "") {
      throw new TypeError(`Entrée de décision invalide : « ${field} » doit être une chaîne non vide.`);
    }
  }
  for (const field of NUMBER_FIELDS) {
    if (typeof entry[field] !== "number" || !Number.isFinite(entry[field])) {
      throw new TypeError(`Entrée de décision invalide : « ${field} » doit être un nombre fini.`);
    }
  }
  if (entry.idempotencyKey !== undefined && entry.idempotencyKey !== null && typeof entry.idempotencyKey !== "string") {
    throw new TypeError("Entrée de décision invalide : « idempotencyKey » doit être une chaîne ou null.");
  }
  if (entry.reviewId !== undefined && entry.reviewId !== null && (typeof entry.reviewId !== "string" || entry.reviewId === "")) {
    throw new TypeError("Entrée de décision invalide : « reviewId » doit être une chaîne non vide ou null.");
  }
}

/** Forme interne normalisée (camelCase, `idempotencyKey` null si absent). */
export function toStoredEntry(entry) {
  return {
    decisionId: entry.decisionId,
    caseId: entry.caseId,
    decision: entry.decision,
    reason: entry.reason,
    normalizedReason: entry.normalizedReason,
    actor: entry.actor,
    normalizedActor: entry.normalizedActor,
    initialValue: entry.initialValue,
    estimatedCorrectedValue: entry.estimatedCorrectedValue,
    delta: entry.delta,
    proofHash: entry.proofHash,
    idempotencyKey: entry.idempotencyKey ?? null,
    requestHash: entry.requestHash,
    createdAt: entry.createdAt,
    reviewId: entry.reviewId ?? null,
  };
}

/** Forme publique exposée par l'API (sans champs internes de normalisation). */
export function toPublicDecision(stored) {
  return {
    decisionId: stored.decisionId,
    caseId: stored.caseId,
    decision: stored.decision,
    reason: stored.reason,
    actor: stored.actor,
    initialValue: stored.initialValue,
    estimatedCorrectedValue: stored.estimatedCorrectedValue,
    delta: stored.delta,
    proofHash: stored.proofHash,
    idempotencyKey: stored.idempotencyKey ?? null,
    createdAt: stored.createdAt,
    reviewId: stored.reviewId ?? null,
  };
}

/**
 * Même triplet `(decision, normalizedReason, normalizedActor)` portant sur la
 * même revue (`reviewId`, null pour les cas d'adaptateur) et le même `proofHash`.
 * Une décision identique prise sur une nouvelle revue (nouveau `proofHash`)
 * n'est donc jamais avalée par la déduplication.
 */
export function isSamePayload(existing, next) {
  return (
    existing.decision === next.decision &&
    existing.normalizedReason === next.normalizedReason &&
    existing.normalizedActor === next.normalizedActor &&
    (existing.reviewId ?? null) === (next.reviewId ?? null) &&
    existing.proofHash === next.proofHash
  );
}

/* ------------------------------------------------------------------ */
/* Revues (instantanés de contrôle adressés par contenu)                */
/* ------------------------------------------------------------------ */

const REVIEW_STRING_FIELDS = ["reviewId", "caseId", "ruleType", "proofHash", "createdAt"];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Vérifie qu'une entrée de revue est complète avant écriture. */
export function assertReviewEntry(entry) {
  if (!isPlainObject(entry)) throw new TypeError("L'entrée de revue doit être un objet.");
  for (const field of REVIEW_STRING_FIELDS) {
    if (typeof entry[field] !== "string" || entry[field] === "") {
      throw new TypeError(`Entrée de revue invalide : « ${field} » doit être une chaîne non vide.`);
    }
  }
  if (!isPlainObject(entry.snapshot)) throw new TypeError("Entrée de revue invalide : « snapshot » doit être un objet.");
}

/** Forme interne normalisée d'une revue (copie profonde de l'instantané). */
export function toStoredReview(entry) {
  return {
    reviewId: entry.reviewId,
    caseId: entry.caseId,
    ruleType: entry.ruleType,
    proofHash: entry.proofHash,
    createdAt: entry.createdAt,
    snapshot: structuredClone(entry.snapshot),
  };
}

/** Forme renvoyée par les stockages : `{ reviewId, caseId, ruleType, proofHash, createdAt, snapshot }`. */
export function toPublicReview(stored) {
  return toStoredReview(stored);
}

export function idempotencyConflict(caseId, idempotencyKey) {
  return new HttpError(
    409,
    "IDEMPOTENCY_CONFLICT",
    "Cette clé d'idempotence a déjà été utilisée pour ce cas avec un contenu de décision différent.",
    { field: "idempotencyKey", caseId, idempotencyKey },
  );
}

export function storeClosedError(driver) {
  return new Error(`Le stockage « ${driver} » est fermé.`);
}
