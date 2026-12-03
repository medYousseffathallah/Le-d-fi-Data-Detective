/**
 * Persistance JSON atomique (fichier temporaire + renameSync, tentatives
 * répétées sous Windows en cas d'EPERM/EBUSY). Mêmes règles métier que SQLite.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import {
  assertDecisionEntry,
  idempotencyConflict,
  isSamePayload,
  storeClosedError,
  toPublicDecision,
  toStoredEntry,
} from "./shared.js";

const FILE_FORMAT = "data-detective-decisions";
const FILE_VERSION = 1;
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
    this.rows = this.#load();
    this.closed = false;
  }

  static async open({ dataPath }) {
    return new JsonStore({ dataPath });
  }

  #load() {
    if (!existsSync(this.dataPath)) return [];
    const text = readFileSync(this.dataPath, "utf8");
    if (text.trim() === "") return [];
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
    return decisions.map((entry) => {
      assertDecisionEntry(entry);
      return toStoredEntry(entry);
    });
  }

  #persist(rows) {
    const payload = JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION, decisions: rows }, null, 2);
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

  #latestRow(caseId) {
    return sortNewestFirst(this.rows.filter((row) => row.caseId === caseId))[0] ?? null;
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
    const latest = this.#latestRow(next.caseId);
    if (latest && isSamePayload(latest, next)) return { deduplicated: true, decision: toPublicDecision(latest) };
    if (this.rows.some((row) => row.decisionId === next.decisionId)) {
      throw new Error(`Identifiant de décision déjà présent : ${next.decisionId}.`);
    }
    const rows = [...this.rows, next];
    this.#persist(rows);
    this.rows = rows;
    return { deduplicated: false, decision: toPublicDecision(next) };
  }

  /** @param {{ caseId?: string }} [filter] */
  listDecisions({ caseId } = {}) {
    this.#ensureOpen();
    const rows = caseId === undefined || caseId === null ? this.rows : this.rows.filter((row) => row.caseId === caseId);
    return sortNewestFirst(rows).map(toPublicDecision);
  }

  getLatestDecision(caseId) {
    this.#ensureOpen();
    const row = this.#latestRow(caseId);
    return row ? toPublicDecision(row) : null;
  }

  getDecision(decisionId) {
    this.#ensureOpen();
    const row = this.rows.find((r) => r.decisionId === decisionId);
    return row ? toPublicDecision(row) : null;
  }

  countDecisions(caseId) {
    this.#ensureOpen();
    return this.rows.filter((row) => row.caseId === caseId).length;
  }

  getDriverName() {
    return "json";
  }

  close() {
    this.closed = true;
  }
}
