/**
 * @data-detective/service — handler HTTP réutilisable (`createService`).
 *
 * Utilisable seul (`http.createServer(service.handler)`) ou monté dans une autre
 * application Node. Zéro dépendance externe.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ENGINE_VERSION,
  EngineValidationError,
  RULE_TYPES,
  assertDataSourceAdapter,
  computeProof,
  computeProofHash,
  replayCase,
  replayCustom,
} from "../../engine/src/index.js";
import { HttpError, toErrorResponse } from "./errors.js";

export { HttpError, toErrorResponse } from "./errors.js";

export const SERVICE_NAME = "data-detective-service";
export const SERVICE_VERSION = "1.0.0";
export const DECISION_VALUES = Object.freeze(["accepted", "flagged"]);
export const DEFAULT_ACTOR = "Jury BGH";

const REASON_MIN = 5;
const REASON_MAX = 1000;
const ACTOR_MAX = 120;
const IDEMPOTENCY_KEY_MAX = 255;
const STORE_METHODS = ["recordDecision", "listDecisions", "getLatestDecision", "countDecisions", "getDriverName", "close"];
/** Méthodes requises uniquement par les routes /reviews* (vérifiées à l'appel, pas à la construction). */
const REVIEW_STORE_METHODS = ["recordReview", "getReview", "getLatestReview"];
/** Règle de classement : seule règle de revue qui porte en plus une liste `items`. */
const RANKING_RULE_TYPE = "rank_dedupe_votes";
const REVIEW_CASE_ID_MAX = 120;
const OPENAPI_URL = new URL("../openapi.json", import.meta.url);

/* ------------------------------------------------------------------ */
/* Utilitaires                                                         */
/* ------------------------------------------------------------------ */

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function charLength(text) {
  return Array.from(text).length;
}

/** Normalisation utilisée pour la déduplication (casse, espaces, Unicode). */
export function normalizeText(text) {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
}

function validationError(message, field) {
  return new HttpError(422, "VALIDATION_ERROR", message, { field });
}

function toIsoString(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("L'horloge du service a renvoyé une date invalide.");
  return date.toISOString();
}

function isJsonContentType(header) {
  if (typeof header !== "string") return false;
  const mediaType = header.split(";")[0].trim().toLowerCase();
  return mediaType === "application/json" || /^application\/[\w.+-]+\+json$/.test(mediaType);
}

function pickRequestId(header) {
  return typeof header === "string" && /^[\w.:-]{1,128}$/.test(header) ? header : randomUUID();
}

/* ------------------------------------------------------------------ */
/* Lecture du corps de requête                                          */
/* ------------------------------------------------------------------ */

/**
 * Consomme le corps restant pour pouvoir répondre proprement (4xx) sans
 * réinitialiser la connexion. Au-delà de `hardCap`, on cesse de lire et la
 * connexion sera fermée après la réponse.
 */
function drain(req, hardCap) {
  return new Promise((resolve) => {
    let received = 0;
    const done = (closeConnection) => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onEnd);
      resolve(closeConnection);
    };
    const onData = (chunk) => {
      received += chunk.length;
      if (received > hardCap) {
        req.pause();
        done(true);
      }
    };
    const onEnd = () => done(false);
    if (req.readableEnded) return resolve(false);
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onEnd);
    req.resume();
  });
}

function payloadTooLarge(limit, closeConnection) {
  return new HttpError(
    413,
    "PAYLOAD_TOO_LARGE",
    `Le corps de la requête dépasse la taille maximale autorisée (${limit} octets).`,
    { limitBytes: limit },
    closeConnection ? { Connection: "close" } : undefined,
  );
}

/**
 * Lit et analyse un corps JSON. Renvoie `undefined` si le corps est vide.
 * @throws {HttpError} 400 INVALID_JSON, 413 PAYLOAD_TOO_LARGE, 415 UNSUPPORTED_MEDIA_TYPE
 */
async function readJsonBody(req, limit) {
  const hardCap = Math.max(limit * 16, 1024 * 1024);
  const lengthHeader = req.headers["content-length"];
  const declared = lengthHeader === undefined ? undefined : Number(lengthHeader);
  const hasBody = (declared !== undefined && declared > 0) || req.headers["transfer-encoding"] !== undefined;
  if (!hasBody) {
    await drain(req, hardCap);
    return undefined;
  }
  if (!isJsonContentType(req.headers["content-type"])) {
    const closeConnection = await drain(req, hardCap);
    throw new HttpError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Le corps de la requête doit être envoyé en JSON (Content-Type: application/json).",
      { contentType: req.headers["content-type"] ?? null },
      closeConnection ? { Connection: "close" } : undefined,
    );
  }
  if (declared !== undefined && Number.isFinite(declared) && declared > limit) {
    throw payloadTooLarge(limit, await drain(req, hardCap));
  }

  const text = await new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    let overflow = false;
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
    };
    const onData = (chunk) => {
      received += chunk.length;
      if (received > hardCap) {
        cleanup();
        req.pause();
        reject(payloadTooLarge(limit, true));
        return;
      }
      if (received > limit) overflow = true;
      else chunks.push(chunk);
    };
    const onEnd = () => {
      cleanup();
      if (overflow) reject(payloadTooLarge(limit, false));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onAborted = () => onError(new Error("Requête interrompue par le client."));
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
  });

  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new HttpError(400, "INVALID_JSON", "Le corps de la requête n'est pas un JSON valide.", {
      reason: err.message,
    });
  }
}

/* ------------------------------------------------------------------ */
/* Service                                                              */
/* ------------------------------------------------------------------ */

function assertStorage(storage) {
  if (storage === null || typeof storage !== "object") throw new TypeError("createService : « storage » est requis.");
  for (const method of STORE_METHODS) {
    if (typeof storage[method] !== "function") {
      throw new TypeError(`createService : le stockage doit implémenter « ${method}() ».`);
    }
  }
}

function assertPositiveInt(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`createService : « ${name} » doit être un entier positif.`);
}

function buildCorsResolver(corsOrigin) {
  const raw = typeof corsOrigin === "string" && corsOrigin.trim() !== "" ? corsOrigin.trim() : "*";
  if (raw === "*") return () => ({ "Access-Control-Allow-Origin": "*" });
  const allowed = raw.split(",").map((o) => o.trim()).filter(Boolean);
  return (requestOrigin) => {
    const headers = { Vary: "Origin" };
    if (allowed.length === 1) headers["Access-Control-Allow-Origin"] = allowed[0];
    else if (typeof requestOrigin === "string" && allowed.includes(requestOrigin)) {
      headers["Access-Control-Allow-Origin"] = requestOrigin;
    }
    return headers;
  };
}

/**
 * Crée le service HTTP.
 * @param {object} options
 * @param {object} options.adapter DataSourceAdapter
 * @param {object} options.storage Stockage (SqliteStore | JsonStore | compatible)
 * @param {() => Date} [options.clock]
 * @param {string} [options.corsOrigin]
 * @param {number} [options.maxBodyBytes]
 * @param {number} [options.maxCustomReplayBytes]
 * @param {(err: unknown, context: object) => void} [options.onError] Journalisation des erreurs 500.
 * @returns {{ handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => Promise<void>, close: () => Promise<void> }}
 */
export function createService({
  adapter,
  storage,
  clock = () => new Date(),
  corsOrigin = "*",
  maxBodyBytes = 65536,
  maxCustomReplayBytes = 524288,
  onError = (err, context) => console.error(`[data-detective] ${context.method} ${context.path} (${context.requestId})`, err),
} = {}) {
  assertDataSourceAdapter(adapter);
  assertStorage(storage);
  if (typeof clock !== "function") throw new TypeError("createService : « clock » doit être une fonction.");
  assertPositiveInt(maxBodyBytes, "maxBodyBytes");
  assertPositiveInt(maxCustomReplayBytes, "maxCustomReplayBytes");

  const openapi = JSON.parse(readFileSync(OPENAPI_URL, "utf8"));
  const resolveCors = buildCorsResolver(corsOrigin);
  let closed = false;

  /* ---------------------------- Domaine ---------------------------- */

  async function getCaseSnapshot(caseId) {
    const snapshot = await adapter.getCaseSnapshot(caseId);
    if (!snapshot) {
      throw new HttpError(404, "CASE_NOT_FOUND", `Cas introuvable : « ${caseId} ».`, { caseId });
    }
    return snapshot;
  }

  /** Exécute le moteur sur des données d'adaptateur : une erreur ici est une erreur serveur. */
  function runOnAdapterData(caseId, fn) {
    try {
      return fn();
    } catch (err) {
      if (err instanceof EngineValidationError) {
        throw new HttpError(500, "INTERNAL_ERROR", `Les données fournies par l'adaptateur pour le cas « ${caseId} » sont invalides : ${err.message}`, {
          caseId,
          ...(err.details ?? {}),
        });
      }
      throw err;
    }
  }

  async function buildCaseContext(caseId) {
    const [dataset, snapshot] = await Promise.all([adapter.getDatasetMetadata(), getCaseSnapshot(caseId)]);
    const replay = runOnAdapterData(caseId, () => replayCase(snapshot, dataset, { now: clock }));
    return { dataset, snapshot, replay };
  }

  async function buildSummary(snapshot, replay) {
    const caseDef = snapshot.caseDef;
    const [latestDecision, decisionCount] = await Promise.all([
      storage.getLatestDecision(caseDef.caseId),
      storage.countDecisions(caseDef.caseId),
    ]);
    const c = replay.comparison;
    const effectiveStatus = latestDecision ? latestDecision.decision : "unreviewed";
    return {
      caseId: caseDef.caseId,
      kpiId: caseDef.kpiId ?? null,
      title: caseDef.title ?? caseDef.caseId,
      galleryScope: caseDef.galleryScope ?? null,
      unit: caseDef.unit ?? c.unit ?? null,
      unitLabel: caseDef.unitLabel ?? null,
      ruleType: caseDef.ruleType,
      anomalyType: caseDef.anomalyType ?? replay.anomaly?.type ?? null,
      anomalyLabel: caseDef.anomalyLabel ?? null,
      initialValue: c.initialValue,
      estimatedCorrectedValue: c.estimatedCorrectedValue,
      delta: c.delta,
      deltaPercent: c.deltaPercent,
      percentBase: c.percentBase,
      effectiveValue: effectiveStatus === "accepted" ? c.estimatedCorrectedValue : c.initialValue,
      effectiveStatus,
      latestDecision: latestDecision ?? null,
      decisionCount,
      proofHash: replay.reproducibility.proofHash,
    };
  }

  /* ---------------------------- Routes ----------------------------- */

  async function health() {
    const dataset = await adapter.getDatasetMetadata();
    return {
      body: {
        status: "ok",
        service: SERVICE_NAME,
        version: SERVICE_VERSION,
        engineVersion: ENGINE_VERSION,
        storageDriver: storage.getDriverName(),
        adapter: { id: adapter.id, version: adapter.version },
        dataset,
        timestamp: toIsoString(clock()),
      },
    };
  }

  async function listCases() {
    const [dataset, caseDefs] = await Promise.all([adapter.getDatasetMetadata(), adapter.listCases()]);
    const cases = [];
    for (const caseDef of caseDefs) {
      const snapshot = await adapter.getCaseSnapshot(caseDef.caseId);
      if (!snapshot) continue;
      const replay = runOnAdapterData(caseDef.caseId, () => replayCase(snapshot, dataset, { now: clock }));
      cases.push(await buildSummary(snapshot, replay));
    }
    return { body: { dataset, cases } };
  }

  async function getProof({ params }) {
    const { dataset, snapshot, replay } = await buildCaseContext(params.caseId);
    const proof = runOnAdapterData(params.caseId, () => computeProof(snapshot, dataset));
    const summary = await buildSummary(snapshot, replay);
    proof.case = {
      ...proof.case,
      initialValue: summary.initialValue,
      estimatedCorrectedValue: summary.estimatedCorrectedValue,
      delta: summary.delta,
      deltaPercent: summary.deltaPercent,
      percentBase: summary.percentBase,
      effectiveValue: summary.effectiveValue,
      effectiveStatus: summary.effectiveStatus,
      latestDecision: summary.latestDecision,
      decisionCount: summary.decisionCount,
      proofHash: summary.proofHash,
    };
    return { body: proof };
  }

  async function replay({ req, params }) {
    const body = await readJsonBody(req, maxBodyBytes);
    if (body !== undefined && !isPlainObject(body)) {
      throw validationError("Le corps du rejeu doit être vide ou un objet JSON.", "body");
    }
    const { replay: result } = await buildCaseContext(params.caseId);
    return { body: result };
  }

  async function customReplay({ req }) {
    const body = await readJsonBody(req, maxCustomReplayBytes);
    return { body: replayCustom(body) };
  }

  function parseDecisionInput(body, headerKey) {
    const input = body === undefined ? {} : body;
    if (!isPlainObject(input)) throw validationError("Le corps doit être un objet JSON { decision, reason, actor? }.", "body");

    if (!DECISION_VALUES.includes(input.decision)) {
      throw validationError("La décision doit valoir « accepted » ou « flagged ».", "decision");
    }
    if (typeof input.reason !== "string") {
      throw validationError(`Le motif est obligatoire et doit contenir entre ${REASON_MIN} et ${REASON_MAX} caractères.`, "reason");
    }
    const reason = input.reason.normalize("NFC").trim();
    const reasonLength = charLength(reason);
    if (reasonLength < REASON_MIN || reasonLength > REASON_MAX) {
      throw validationError(`Le motif est obligatoire et doit contenir entre ${REASON_MIN} et ${REASON_MAX} caractères.`, "reason");
    }

    let actor = DEFAULT_ACTOR;
    if (input.actor !== undefined && input.actor !== null) {
      if (typeof input.actor !== "string") throw validationError("L'auteur doit être une chaîne de caractères.", "actor");
      const trimmed = input.actor.normalize("NFC").trim();
      if (charLength(trimmed) > ACTOR_MAX) {
        throw validationError(`L'auteur ne doit pas dépasser ${ACTOR_MAX} caractères.`, "actor");
      }
      if (trimmed !== "") actor = trimmed;
    }

    let idempotencyKey = null;
    let keyField = "idempotencyKey";
    let rawKey = input.idempotencyKey;
    if (headerKey !== undefined) {
      rawKey = headerKey;
      keyField = "Idempotency-Key";
    }
    if (rawKey !== undefined && rawKey !== null) {
      if (typeof rawKey !== "string") throw validationError("La clé d'idempotence doit être une chaîne.", keyField);
      const key = rawKey.trim();
      if (key === "" || key.length > IDEMPOTENCY_KEY_MAX || !/^[\x20-\x7E]+$/.test(key)) {
        throw validationError(
          `La clé d'idempotence doit contenir entre 1 et ${IDEMPOTENCY_KEY_MAX} caractères ASCII imprimables.`,
          keyField,
        );
      }
      idempotencyKey = key;
    }
    return { decision: input.decision, reason, actor, idempotencyKey };
  }

  async function createDecision({ req, params }) {
    const body = await readJsonBody(req, maxBodyBytes);
    const headerKey = req.headers["idempotency-key"];
    const input = parseDecisionInput(body, headerKey);
    const { snapshot, replay: replayed } = await buildCaseContext(params.caseId);
    const caseId = snapshot.caseDef.caseId;
    const normalizedReason = normalizeText(input.reason);
    const normalizedActor = normalizeText(input.actor);
    const requestHash = computeProofHash({ caseId, decision: input.decision, normalizedReason, normalizedActor });

    const { deduplicated, decision } = await storage.recordDecision({
      decisionId: `dec_${randomUUID()}`,
      caseId,
      decision: input.decision,
      reason: input.reason,
      normalizedReason,
      actor: input.actor,
      normalizedActor,
      initialValue: replayed.comparison.initialValue,
      estimatedCorrectedValue: replayed.comparison.estimatedCorrectedValue,
      delta: replayed.comparison.delta,
      proofHash: replayed.reproducibility.proofHash,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      createdAt: toIsoString(clock()),
    });
    const summary = await buildSummary(snapshot, replayed);
    const location = `/api/v1/decisions/${encodeURIComponent(decision.decisionId)}`;
    if (deduplicated) {
      return {
        status: 200,
        headers: { "Idempotent-Replayed": "true", "Content-Location": location },
        body: { deduplicated: true, decision, case: summary },
      };
    }
    return { status: 201, headers: { Location: location }, body: { deduplicated: false, decision, case: summary } };
  }

  /** Vrai si le cas (hors adaptateur) possède des revues ou des décisions en stockage. */
  async function hasStoredCaseData(caseId) {
    if (REVIEW_STORE_METHODS.every((method) => typeof storage[method] === "function") && (await storage.getLatestReview(caseId))) {
      return true;
    }
    return (await storage.countDecisions(caseId)) > 0;
  }

  async function listCaseDecisions({ params }) {
    const snapshot = await adapter.getCaseSnapshot(params.caseId);
    if (!snapshot && !(await hasStoredCaseData(params.caseId))) await getCaseSnapshot(params.caseId);
    const caseId = snapshot ? snapshot.caseDef.caseId : params.caseId;
    const decisions = await storage.listDecisions({ caseId });
    return { body: { caseId, total: decisions.length, latestDecision: decisions[0] ?? null, decisions } };
  }

  async function listAllDecisions({ url }) {
    const caseId = url.searchParams.get("caseId");
    const reviewId = url.searchParams.get("reviewId");
    const filter = {};
    if (caseId !== null && caseId !== "") filter.caseId = caseId;
    if (reviewId !== null && reviewId !== "") filter.reviewId = reviewId;
    const decisions = await storage.listDecisions(filter);
    return { body: { total: decisions.length, decisions } };
  }

  async function getDecision({ params }) {
    const decision =
      typeof storage.getDecision === "function"
        ? await storage.getDecision(params.decisionId)
        : ((await storage.listDecisions({})).find((d) => d.decisionId === params.decisionId) ?? null);
    if (!decision) {
      throw new HttpError(404, "DECISION_NOT_FOUND", `Décision introuvable : « ${params.decisionId} ».`, {
        decisionId: params.decisionId,
      });
    }
    return { body: { decision } };
  }

  /* ---------------------------- Revues ----------------------------- */

  function assertReviewStorage() {
    const missing = REVIEW_STORE_METHODS.filter((method) => typeof storage[method] !== "function");
    if (missing.length > 0) {
      throw new HttpError(
        501,
        "NOT_IMPLEMENTED",
        `Le stockage configuré ne prend pas en charge les revues (méthodes manquantes : ${missing.join(", ")}).`,
        { missing },
      );
    }
  }

  function reviewNotFound(details) {
    return new HttpError(404, "REVIEW_NOT_FOUND", "Revue introuvable.", details);
  }

  function reviewLocation(reviewId) {
    return `/api/v1/reviews/${encodeURIComponent(reviewId)}`;
  }

  function toReviewMeta(stored) {
    return {
      reviewId: stored.reviewId,
      caseId: stored.caseId,
      ruleType: stored.ruleType,
      proofHash: stored.proofHash,
      createdAt: stored.createdAt,
    };
  }

  async function parseReviewCaseId(value) {
    if (
      typeof value !== "string" ||
      value.trim() === "" ||
      value.length > REVIEW_CASE_ID_MAX ||
      !/^[\x20-\x7E]+$/.test(value) ||
      value.includes("/")
    ) {
      throw validationError(
        `« caseId » doit contenir entre 1 et ${REVIEW_CASE_ID_MAX} caractères ASCII imprimables, sans « / ».`,
        "caseId",
      );
    }
    if (await adapter.getCaseSnapshot(value)) {
      throw validationError(
        `« caseId » « ${value} » est déjà un cas de l'adaptateur : utilisez /api/v1/cases/{caseId}/decisions ou un autre identifiant.`,
        "caseId",
      );
    }
    return value;
  }

  /**
   * Relit une revue et revérifie son `proofHash` par recalcul via `replayCustom`
   * (les 4 règles ; `caseId` inclus dans l'empreinte). Toute divergence est une erreur serveur.
   */
  function verifyReview(stored) {
    let result;
    try {
      result = replayCustom(stored.snapshot, { caseId: stored.caseId });
    } catch (err) {
      if (err instanceof EngineValidationError) {
        throw new HttpError(500, "INTERNAL_ERROR", `L'instantané stocké de la revue « ${stored.reviewId} » est invalide : ${err.message}`, {
          reviewId: stored.reviewId,
          ...(err.details ?? {}),
        });
      }
      throw err;
    }
    if (result.reproducibility.proofHash !== stored.proofHash) {
      throw new HttpError(500, "INTERNAL_ERROR", `Empreinte divergente pour la revue « ${stored.reviewId} » : l'instantané stocké ne reproduit pas son proofHash.`, {
        reviewId: stored.reviewId,
        storedProofHash: stored.proofHash,
        recomputedProofHash: result.reproducibility.proofHash,
      });
    }
    return result;
  }

  async function reviewDecisions(stored) {
    const [latestDecision, decisions] = await Promise.all([
      storage.getLatestDecision(stored.caseId, { reviewId: stored.reviewId }),
      storage.listDecisions({ caseId: stored.caseId, reviewId: stored.reviewId }),
    ]);
    return { latestDecision: latestDecision ?? null, decisions };
  }

  async function buildReviewPayload(stored) {
    const result = verifyReview(stored);
    const { latestDecision, decisions } = await reviewDecisions(stored);
    return { review: toReviewMeta(stored), snapshot: stored.snapshot, result, latestDecision, decisions };
  }

  async function loadReview(reviewId) {
    assertReviewStorage();
    const stored = await storage.getReview(reviewId);
    if (!stored) throw reviewNotFound({ reviewId });
    return stored;
  }

  async function createReview({ req }) {
    assertReviewStorage();
    const body = await readJsonBody(req, maxCustomReplayBytes);
    if (!isPlainObject(body)) {
      throw validationError(
        "Le corps doit être un objet JSON { caseId, ruleType, records, config? } (plus « items » pour rank_dedupe_votes).",
        "body",
      );
    }
    const { caseId: rawCaseId, ...input } = body;
    const { ruleType } = input;
    if (typeof ruleType !== "string" || !RULE_TYPES.includes(ruleType)) {
      throw validationError(`« ruleType » doit valoir l'une des règles : ${RULE_TYPES.join(", ")}.`, "ruleType");
    }
    const caseId = await parseReviewCaseId(rawCaseId);
    // Invariant : un dossier (caseId) ne porte qu'une seule règle, pour que « latest » reste comparable.
    const latest = await storage.getLatestReview(caseId);
    if (latest && latest.ruleType !== ruleType) {
      throw validationError(
        `Le dossier « ${caseId} » est déjà suivi avec la règle « ${latest.ruleType} » : impossible d'y enregistrer une revue « ${ruleType} ».`,
        "ruleType",
      );
    }
    // Validation stricte (champs inconnus, « items » hors classement, « records » vide…) par le moteur.
    const result = replayCustom(input, { caseId });
    const snapshot =
      ruleType === RANKING_RULE_TYPE
        ? { ruleType, items: input.items, records: input.records }
        : { ruleType, records: input.records };
    if (input.config !== undefined) snapshot.config = input.config;
    const proofHash = result.reproducibility.proofHash;
    const { deduplicated, review: stored } = await storage.recordReview({
      reviewId: `rev_${proofHash.slice(0, 32)}`,
      caseId,
      ruleType,
      proofHash,
      createdAt: toIsoString(clock()),
      snapshot,
    });
    if (stored.proofHash !== proofHash) {
      throw new HttpError(500, "INTERNAL_ERROR", `Collision d'identifiant de revue « ${stored.reviewId} ».`, { reviewId: stored.reviewId });
    }
    const { latestDecision, decisions } = await reviewDecisions(stored);
    const location = reviewLocation(stored.reviewId);
    const payload = { deduplicated, review: toReviewMeta(stored), result, latestDecision, decisions };
    if (deduplicated) {
      return { status: 200, headers: { "Idempotent-Replayed": "true", "Content-Location": location }, body: payload };
    }
    return { status: 201, headers: { Location: location }, body: payload };
  }

  async function getReview({ params }) {
    const stored = await loadReview(params.reviewId);
    return { body: await buildReviewPayload(stored) };
  }

  async function getLatestCaseReview({ params }) {
    assertReviewStorage();
    const stored = await storage.getLatestReview(params.caseId);
    if (!stored) throw reviewNotFound({ caseId: params.caseId });
    return { body: await buildReviewPayload(stored) };
  }

  async function createReviewDecision({ req, params }) {
    const body = await readJsonBody(req, maxBodyBytes);
    const stored = await loadReview(params.reviewId);
    const input = parseDecisionInput(body, req.headers["idempotency-key"]);
    const result = verifyReview(stored);
    const { caseId, reviewId } = stored;
    const normalizedReason = normalizeText(input.reason);
    const normalizedActor = normalizeText(input.actor);
    const requestHash = computeProofHash({ caseId, reviewId, decision: input.decision, normalizedReason, normalizedActor });

    const { deduplicated, decision } = await storage.recordDecision({
      decisionId: `dec_${randomUUID()}`,
      caseId,
      reviewId,
      decision: input.decision,
      reason: input.reason,
      normalizedReason,
      actor: input.actor,
      normalizedActor,
      initialValue: result.comparison.initialValue,
      estimatedCorrectedValue: result.comparison.estimatedCorrectedValue,
      delta: result.comparison.delta,
      proofHash: stored.proofHash,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      createdAt: toIsoString(clock()),
    });
    const decisions = await storage.listDecisions({ caseId, reviewId });
    const location = `/api/v1/decisions/${encodeURIComponent(decision.decisionId)}`;
    const payload = { deduplicated, decision, review: toReviewMeta(stored), decisions };
    if (deduplicated) {
      return { status: 200, headers: { "Idempotent-Replayed": "true", "Content-Location": location }, body: payload };
    }
    return { status: 201, headers: { Location: location }, body: payload };
  }

  async function getOpenapi() {
    return { body: openapi };
  }

  const ROUTES = [
    { pattern: /^\/api\/v1\/health$/, params: [], methods: { GET: health } },
    { pattern: /^\/api\/v1\/cases$/, params: [], methods: { GET: listCases } },
    { pattern: /^\/api\/v1\/cases\/([^/]+)\/proof$/, params: ["caseId"], methods: { GET: getProof } },
    { pattern: /^\/api\/v1\/cases\/([^/]+)\/replay$/, params: ["caseId"], methods: { POST: replay } },
    { pattern: /^\/api\/v1\/replay\/custom$/, params: [], methods: { POST: customReplay } },
    {
      pattern: /^\/api\/v1\/cases\/([^/]+)\/decisions$/,
      params: ["caseId"],
      methods: { GET: listCaseDecisions, POST: createDecision },
    },
    {
      pattern: /^\/api\/v1\/cases\/([^/]+)\/reviews\/latest$/,
      params: ["caseId"],
      methods: { GET: getLatestCaseReview },
    },
    { pattern: /^\/api\/v1\/reviews$/, params: [], methods: { POST: createReview } },
    { pattern: /^\/api\/v1\/reviews\/([^/]+)$/, params: ["reviewId"], methods: { GET: getReview } },
    {
      pattern: /^\/api\/v1\/reviews\/([^/]+)\/decisions$/,
      params: ["reviewId"],
      methods: { POST: createReviewDecision },
    },
    { pattern: /^\/api\/v1\/decisions$/, params: [], methods: { GET: listAllDecisions } },
    { pattern: /^\/api\/v1\/decisions\/([^/]+)$/, params: ["decisionId"], methods: { GET: getDecision } },
    { pattern: /^\/api\/v1\/openapi\.json$/, params: [], methods: { GET: getOpenapi } },
  ];

  function matchRoute(pathname) {
    for (const route of ROUTES) {
      const m = route.pattern.exec(pathname);
      if (!m) continue;
      const params = {};
      route.params.forEach((name, i) => {
        params[name] = decodeURIComponent(m[i + 1]);
      });
      return { route, params };
    }
    return null;
  }

  /* ---------------------------- Handler ---------------------------- */

  function send(res, status, baseHeaders, body, extraHeaders = {}) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const headers = { ...baseHeaders, ...extraHeaders };
    if (status === 204 || body === undefined) {
      res.writeHead(status, { ...headers, "Content-Length": "0" });
      res.end();
      return;
    }
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    res.writeHead(status, {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(payload.length),
    });
    res.end(payload);
  }

  async function handler(req, res) {
    const requestId = pickRequestId(req.headers["x-request-id"]);
    const baseHeaders = {
      ...resolveCors(req.headers.origin),
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key",
      "Access-Control-Expose-Headers": "Location, Content-Location, Idempotent-Replayed, X-Request-Id",
      "X-Request-Id": requestId,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    };
    const method = (req.method ?? "GET").toUpperCase();
    let pathname = "/";
    let url;
    try {
      if (method === "OPTIONS") {
        await drain(req, 64 * 1024);
        send(res, 204, { ...baseHeaders, "Access-Control-Max-Age": "600" });
        return;
      }
      try {
        const rawUrl = req.url ?? "/";
        url = new URL(`http://localhost${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`);
        pathname = url.pathname;
      } catch {
        throw new HttpError(404, "ROUTE_NOT_FOUND", "Route introuvable.");
      }
      if (pathname.length > 1 && pathname.endsWith("/")) pathname = pathname.replace(/\/+$/, "");

      let matched;
      try {
        matched = matchRoute(pathname);
      } catch {
        matched = null;
      }
      if (!matched) {
        throw new HttpError(404, "ROUTE_NOT_FOUND", `Route introuvable : ${method} ${pathname}.`, { method, path: pathname });
      }
      const routeHandler = matched.route.methods[method];
      if (!routeHandler) {
        const allow = [...Object.keys(matched.route.methods), "OPTIONS"].join(", ");
        throw new HttpError(
          405,
          "METHOD_NOT_ALLOWED",
          `Méthode ${method} non autorisée sur ${pathname}.`,
          { method, allow: allow.split(", ") },
          { Allow: allow },
        );
      }
      if (closed) throw new HttpError(503, "SERVICE_UNAVAILABLE", "Le service est en cours d'arrêt.");
      const result = await routeHandler({ req, res, params: matched.params, url, requestId });
      send(res, result.status ?? 200, baseHeaders, result.body, result.headers);
    } catch (err) {
      const response = toErrorResponse(err);
      if (response.status >= 500 && typeof onError === "function") {
        try {
          onError(err, { method, path: pathname, requestId });
        } catch {
          /* la journalisation ne doit jamais casser la réponse */
        }
      }
      send(res, response.status, baseHeaders, response.body, response.headers);
    }
  }

  async function close() {
    if (closed) return;
    closed = true;
    await storage.close();
  }

  return { handler, close };
}
