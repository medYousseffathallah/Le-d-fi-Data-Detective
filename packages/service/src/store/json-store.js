/**
 * Persistance JSON atomique (fichier temporaire + renameSync, tentatives
 * répétées sous Windows en cas d'EPERM/EBUSY). Mêmes règles métier que SQLite.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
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

const FILE_FORMAT = "data-detective-decisions";
/** v2 ajoute `reviews` et `decisions[].reviewId` ; les fichiers v1 (ou tableau nu) restent lisibles. */
const FILE_VERSION = 2;
const RENAME_ATTEMPTS = 5;
const RENAME_DELAY_MS = 20;
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_ATTEMPTS || !RETRYABLE_RENAME_CODES.has(err?.code)) throw err;
      sleepSync(RENAME_DELAY_MS);
    }
  }
}

/** Ordre « du plus récent au plus ancien » : createdAt DESC puis ordre d'insertion DESC. */
function sortNewestFirst(rows) {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.createdAt < b.row.createdAt ? 1 : a.row.createdAt > b.row.createdAt ? -1 : b.index - a.index))
    .map(({ row }) => row);
}

export class JsonStore {
  /** @param {{ dataPath: string }} options */
  constructor({ dataPath }) {
    if (typeof dataPath !== "string" || dataPath === "") throw new TypeError("JsonStore : « dataPath » est requis.");
    mkdirSync(dirname(dataPath), { recursive: true });
    this.dataPath = dataPath;
    const { decisions, reviews } = this.#load();
    this.rows = decisions;
    this.reviews = reviews;
    this.closed = false;
  }

  static async open({ dataPath }) {
    return new JsonStore({ dataPath });
  }

  #load() {
    const empty = { decisions: [], reviews: [] };
    if (!existsSync(this.dataPath)) return empty;
    const text = readFileSync(this.dataPath, "utf8");
    if (text.trim() === "") return empty;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`Fichier de décisions JSON illisible (${this.dataPath}) : ${err.message}`);
    }
    const decisions = Array.isArray(parsed) ? parsed : parsed?.decisions;
    if (!Array.isArray(decisions)) {
      throw new Error(`Fichier de décisions JSON invalide (${this.dataPath}) : tableau « decisions » attendu.`);
    }
    const rawReviews = Array.isArray(parsed) ? [] : (parsed?.reviews ?? []);
    if (!Array.isArray(rawReviews)) {
      throw new Error(`Fichier de décisions JSON invalide (${this.dataPath}) : « reviews » doit être un tableau.`);
    }
    return {
      decisions: decisions.map((entry) => {
        assertDecisionEntry(entry);
        return toStoredEntry(entry);
      }),
      reviews: rawReviews.map((entry) => {
        assertReviewEntry(entry);
        return toStoredReview(entry);
      }),
    };
  }

  #persist(rows, reviews = this.reviews) {
    const payload = JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION, decisions: rows, reviews }, null, 2);
    const tmpPath = `${this.dataPath}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
    writeFileSync(tmpPath, `${payload}\n`, "utf8");
    try {
      renameWithRetry(tmpPath, this.dataPath);
    } catch (err) {
      rmSync(tmpPath, { force: true });
      throw err;
    }
  }

  #ensureOpen() {
    if (this.closed) throw storeClosedError("json");
  }

  /** Dernière décision du cas ; si `reviewId` est fourni (y compris null), bornée à ce périmètre. */
  #latestRow(caseId, reviewId) {
    const rows = this.rows.filter(
      (row) => row.caseId === caseId && (reviewId === undefined || (row.reviewId ?? null) === reviewId),
    );
    return sortNewestFirst(rows)[0] ?? null;
  }

  /** @returns {{ deduplicated: boolean, decision: object }} */
  recordDecision(entry) {
    this.#ensureOpen();
    assertDecisionEntry(entry);
    const next = toStoredEntry(entry);
    if (next.idempotencyKey !== null) {
      const existing = this.rows.find((row) => row.caseId === next.caseId && row.idempotencyKey === next.idempotencyKey);
      if (existing) {
        if (existing.requestHash !== next.requestHash) throw idempotencyConflict(next.caseId, next.idempotencyKey);
        return { deduplicated: true, decision: toPublicDecision(existing) };
      }
    }
    // Anti-doublon sans clé : dernière décision du même périmètre (cas + revue).
    const latest = this.#latestRow(next.caseId, next.reviewId);
    if (latest && isSamePayload(latest, next)) return { deduplicated: true, decision: toPublicDecision(latest) };
    if (this.rows.some((row) => row.decisionId === next.decisionId)) {
      throw new Error(`Identifiant de décision déjà présent : ${next.decisionId}.`);
    }
    const rows = [...this.rows, next];
    this.#persist(rows);
    this.rows = rows;
    return { deduplicated: false, decision: toPublicDecision(next) };
  }

  /** @param {{ caseId?: string, reviewId?: string }} [filter] */
  listDecisions({ caseId, reviewId } = {}) {
    this.#ensureOpen();
    const rows = this.rows.filter(
      (row) =>
        (caseId === undefined || caseId === null || row.caseId === caseId) &&
        (reviewId === undefined || reviewId === null || row.reviewId === reviewId),
    );
    return sortNewestFirst(rows).map(toPublicDecision);
  }

  /** @param {string} caseId @param {{ reviewId?: string }} [filter] */
  getLatestDecision(caseId, { reviewId } = {}) {
    this.#ensureOpen();
    const row = this.#latestRow(caseId, reviewId === null ? undefined : reviewId);
    return row ? toPublicDecision(row) : null;
  }

  getDecision(decisionId) {
    this.#ensureOpen();
    const row = this.rows.find((r) => r.decisionId === decisionId);
    return row ? toPublicDecision(row) : null;
  }

  /** @param {string} caseId @param {{ reviewId?: string }} [filter] */
  countDecisions(caseId, { reviewId } = {}) {
    this.#ensureOpen();
    return this.rows.filter(
      (row) => row.caseId === caseId && (reviewId === undefined || reviewId === null || row.reviewId === reviewId),
    ).length;
  }

  /**
   * Enregistre une revue adressée par contenu ; renvoie l'existante si `reviewId` est déjà connu.
   * @returns {{ deduplicated: boolean, review: object }}
   */
  recordReview(entry) {
    this.#ensureOpen();
    assertReviewEntry(entry);
    const next = toStoredReview(entry);
    const existing = this.reviews.find((review) => review.reviewId === next.reviewId);
    if (existing) return { deduplicated: true, review: toPublicReview(existing) };
    const reviews = [...this.reviews, next];
    this.#persist(this.rows, reviews);
    this.reviews = reviews;
    return { deduplicated: false, review: toPublicReview(next) };
  }

  getReview(reviewId) {
    this.#ensureOpen();
    const review = this.reviews.find((r) => r.reviewId === reviewId);
    return review ? toPublicReview(review) : null;
  }

  getLatestReview(caseId) {
    this.#ensureOpen();
    const review = sortNewestFirst(this.reviews.filter((r) => r.caseId === caseId))[0];
    return review ? toPublicReview(review) : null;
  }

  getDriverName() {
    return "json";
  }

  close() {
    this.closed = true;
  }
}
