/**
 * Persistance SQLite via `node:sqlite` (journal WAL, busy_timeout 2000 ms).
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  assertDecisionEntry,
  assertReviewEntry,
  idempotencyConflict,
  isSamePayload,
  storeClosedError,
  toPublicDecision,
  toPublicReview,
  toStoredEntry,
  toStoredReview,
} from "./shared.js";

/** Import dynamique de `node:sqlite` (lève si le module est indisponible). */
export async function loadSqliteModule() {
  return import("node:sqlite");
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS decisions (
  decision_id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT NOT NULL,
  normalized_reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  normalized_actor TEXT NOT NULL,
  initial_value REAL NOT NULL,
  estimated_corrected_value REAL NOT NULL,
  delta REAL NOT NULL,
  proof_hash TEXT NOT NULL,
  idempotency_key TEXT,
  request_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_decisions_case_idem ON decisions(case_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_decisions_case_created ON decisions(case_id, created_at);
CREATE TABLE IF NOT EXISTS reviews (
  review_id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  rule_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  proof_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reviews_case_created ON reviews(case_id, created_at);
`;

/**
 * Migration douce (bases créées avant l'API /reviews) : ajoute la colonne
 * `decisions.review_id` si elle est absente, puis son index. Idempotente.
 */
function migrate(db) {
  const columns = db.prepare("PRAGMA table_info(decisions)").all().map((row) => ({ ...row }).name);
  if (!columns.includes("review_id")) db.exec("ALTER TABLE decisions ADD COLUMN review_id TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_decisions_review ON decisions(review_id, created_at)");
}

const ORDER = "ORDER BY created_at DESC, rowid DESC";

/** Convertit une ligne SQLite (prototype nul) en entrée camelCase ordinaire. */
function fromRow(row) {
  const r = { ...row };
  return {
    decisionId: r.decision_id,
    caseId: r.case_id,
    decision: r.decision,
    reason: r.reason,
    normalizedReason: r.normalized_reason,
    actor: r.actor,
    normalizedActor: r.normalized_actor,
    initialValue: Number(r.initial_value),
    estimatedCorrectedValue: Number(r.estimated_corrected_value),
    delta: Number(r.delta),
    proofHash: r.proof_hash,
    idempotencyKey: r.idempotency_key ?? null,
    requestHash: r.request_hash,
    createdAt: r.created_at,
    reviewId: r.review_id ?? null,
  };
}

function fromReviewRow(row) {
  const r = { ...row };
  return {
    reviewId: r.review_id,
    caseId: r.case_id,
    ruleType: r.rule_type,
    proofHash: r.proof_hash,
    createdAt: r.created_at,
    snapshot: JSON.parse(r.payload_json),
  };
}

export class SqliteStore {
  /**
   * @param {{ dataPath: string, DatabaseSync: typeof import("node:sqlite").DatabaseSync }} options
   */
  constructor({ dataPath, DatabaseSync }) {
    if (typeof dataPath !== "string" || dataPath === "") throw new TypeError("SqliteStore : « dataPath » est requis.");
    mkdirSync(dirname(dataPath), { recursive: true });
    this.dataPath = dataPath;
    this.db = new DatabaseSync(dataPath);
    try {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;");
      this.db.exec(SCHEMA);
      migrate(this.db);
      this.statements = {
        byKey: this.db.prepare("SELECT * FROM decisions WHERE case_id = ? AND idempotency_key = ? LIMIT 1"),
        latest: this.db.prepare(`SELECT * FROM decisions WHERE case_id = ? ${ORDER} LIMIT 1`),
        latestInScope: this.db.prepare(`SELECT * FROM decisions WHERE case_id = ? AND review_id IS ? ${ORDER} LIMIT 1`),
        byId: this.db.prepare("SELECT * FROM decisions WHERE decision_id = ? LIMIT 1"),
        insert: this.db.prepare(
          `INSERT INTO decisions (decision_id, case_id, decision, reason, normalized_reason, actor, normalized_actor,
             initial_value, estimated_corrected_value, delta, proof_hash, idempotency_key, request_hash, created_at, review_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ),
        listAll: this.db.prepare(`SELECT * FROM decisions ${ORDER}`),
        listByCase: this.db.prepare(`SELECT * FROM decisions WHERE case_id = ? ${ORDER}`),
        listByReview: this.db.prepare(`SELECT * FROM decisions WHERE review_id = ? ${ORDER}`),
        listByCaseReview: this.db.prepare(`SELECT * FROM decisions WHERE case_id = ? AND review_id = ? ${ORDER}`),
        count: this.db.prepare("SELECT COUNT(*) AS total FROM decisions WHERE case_id = ?"),
        countByReview: this.db.prepare("SELECT COUNT(*) AS total FROM decisions WHERE case_id = ? AND review_id = ?"),
        reviewById: this.db.prepare("SELECT * FROM reviews WHERE review_id = ? LIMIT 1"),
        latestReview: this.db.prepare(`SELECT * FROM reviews WHERE case_id = ? ${ORDER} LIMIT 1`),
        insertReview: this.db.prepare(
          "INSERT INTO reviews (review_id, case_id, rule_type, payload_json, proof_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        ),
      };
    } catch (err) {
      this.db.close();
      throw err;
    }
    this.closed = false;
  }

  /** @param {{ dataPath: string }} options */
  static async open({ dataPath }) {
    const { DatabaseSync } = await loadSqliteModule();
    return new SqliteStore({ dataPath, DatabaseSync });
  }

  #ensureOpen() {
    if (this.closed) throw storeClosedError("sqlite");
  }

  /**
   * Enregistre une décision (transaction BEGIN IMMEDIATE) avec idempotence et
   * déduplication de la dernière décision.
   * @returns {{ deduplicated: boolean, decision: object }}
   */
  recordDecision(entry) {
    this.#ensureOpen();
    assertDecisionEntry(entry);
    const next = toStoredEntry(entry);
    const s = this.statements;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let result;
      if (next.idempotencyKey !== null) {
        const row = s.byKey.get(next.caseId, next.idempotencyKey);
        if (row) {
          const existing = fromRow(row);
          if (existing.requestHash !== next.requestHash) throw idempotencyConflict(next.caseId, next.idempotencyKey);
          result = { deduplicated: true, decision: toPublicDecision(existing) };
        }
      }
      if (!result) {
        // Anti-doublon sans clé : dernière décision du même périmètre (cas + revue).
        const row = s.latestInScope.get(next.caseId, next.reviewId);
        if (row) {
          const latest = fromRow(row);
          if (isSamePayload(latest, next)) result = { deduplicated: true, decision: toPublicDecision(latest) };
        }
      }
      if (!result) {
        s.insert.run(
          next.decisionId,
          next.caseId,
          next.decision,
          next.reason,
          next.normalizedReason,
          next.actor,
          next.normalizedActor,
          next.initialValue,
          next.estimatedCorrectedValue,
          next.delta,
          next.proofHash,
          next.idempotencyKey,
          next.requestHash,
          next.createdAt,
          next.reviewId,
        );
        result = { deduplicated: false, decision: toPublicDecision(next) };
      }
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* transaction déjà annulée */
      }
      throw err;
    }
  }

  /** @param {{ caseId?: string, reviewId?: string }} [filter] */
  listDecisions({ caseId, reviewId } = {}) {
    this.#ensureOpen();
    const s = this.statements;
    const hasCase = caseId !== undefined && caseId !== null;
    const hasReview = reviewId !== undefined && reviewId !== null;
    const rows = hasCase
      ? hasReview
        ? s.listByCaseReview.all(caseId, reviewId)
        : s.listByCase.all(caseId)
      : hasReview
        ? s.listByReview.all(reviewId)
        : s.listAll.all();
    return rows.map((row) => toPublicDecision(fromRow(row)));
  }

  /** @param {string} caseId @param {{ reviewId?: string }} [filter] */
  getLatestDecision(caseId, { reviewId } = {}) {
    this.#ensureOpen();
    const row =
      reviewId === undefined || reviewId === null
        ? this.statements.latest.get(caseId)
        : this.statements.latestInScope.get(caseId, reviewId);
    return row ? toPublicDecision(fromRow(row)) : null;
  }

  getDecision(decisionId) {
    this.#ensureOpen();
    const row = this.statements.byId.get(decisionId);
    return row ? toPublicDecision(fromRow(row)) : null;
  }

  /** @param {string} caseId @param {{ reviewId?: string }} [filter] */
  countDecisions(caseId, { reviewId } = {}) {
    this.#ensureOpen();
    const row =
      reviewId === undefined || reviewId === null
        ? this.statements.count.get(caseId)
        : this.statements.countByReview.get(caseId, reviewId);
    return Number({ ...row }.total ?? 0);
  }

  /**
   * Enregistre une revue adressée par contenu. Si `reviewId` existe déjà,
   * la revue existante est renvoyée telle quelle (aucune réécriture).
   * @returns {{ deduplicated: boolean, review: object }}
   */
  recordReview(entry) {
    this.#ensureOpen();
    assertReviewEntry(entry);
    const next = toStoredReview(entry);
    const s = this.statements;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let result;
      const row = s.reviewById.get(next.reviewId);
      if (row) {
        result = { deduplicated: true, review: toPublicReview(fromReviewRow(row)) };
      } else {
        s.insertReview.run(next.reviewId, next.caseId, next.ruleType, JSON.stringify(next.snapshot), next.proofHash, next.createdAt);
        result = { deduplicated: false, review: toPublicReview(next) };
      }
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* transaction déjà annulée */
      }
      throw err;
    }
  }

  getReview(reviewId) {
    this.#ensureOpen();
    const row = this.statements.reviewById.get(reviewId);
    return row ? toPublicReview(fromReviewRow(row)) : null;
  }

  getLatestReview(caseId) {
    this.#ensureOpen();
    const row = this.statements.latestReview.get(caseId);
    return row ? toPublicReview(fromReviewRow(row)) : null;
  }

  getDriverName() {
    return "sqlite";
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
