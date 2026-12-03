/**
 * Persistance SQLite via `node:sqlite` (journal WAL, busy_timeout 2000 ms).
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  assertDecisionEntry,
  idempotencyConflict,
  isSamePayload,
  storeClosedError,
  toPublicDecision,
  toStoredEntry,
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
`;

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
      this.statements = {
        byKey: this.db.prepare("SELECT * FROM decisions WHERE case_id = ? AND idempotency_key = ? LIMIT 1"),
        latest: this.db.prepare(
          "SELECT * FROM decisions WHERE case_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        ),
        byId: this.db.prepare("SELECT * FROM decisions WHERE decision_id = ? LIMIT 1"),
        insert: this.db.prepare(
          `INSERT INTO decisions (decision_id, case_id, decision, reason, normalized_reason, actor, normalized_actor,
             initial_value, estimated_corrected_value, delta, proof_hash, idempotency_key, request_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ),
        listAll: this.db.prepare("SELECT * FROM decisions ORDER BY created_at DESC, rowid DESC"),
        listByCase: this.db.prepare("SELECT * FROM decisions WHERE case_id = ? ORDER BY created_at DESC, rowid DESC"),
        count: this.db.prepare("SELECT COUNT(*) AS total FROM decisions WHERE case_id = ?"),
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
        const row = s.latest.get(next.caseId);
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

  /** @param {{ caseId?: string }} [filter] */
  listDecisions({ caseId } = {}) {
    this.#ensureOpen();
    const rows = caseId === undefined || caseId === null ? this.statements.listAll.all() : this.statements.listByCase.all(caseId);
    return rows.map((row) => toPublicDecision(fromRow(row)));
  }

  getLatestDecision(caseId) {
    this.#ensureOpen();
    const row = this.statements.latest.get(caseId);
    return row ? toPublicDecision(fromRow(row)) : null;
  }

  getDecision(decisionId) {
    this.#ensureOpen();
    const row = this.statements.byId.get(decisionId);
    return row ? toPublicDecision(fromRow(row)) : null;
  }

  countDecisions(caseId) {
    this.#ensureOpen();
    const row = this.statements.count.get(caseId);
    return Number({ ...row }.total ?? 0);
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
