import { canonicalize, computeProofHash } from "./canonical.js";
import { EngineValidationError } from "./errors.js";
import { RANKING_RULE_TYPE, replayRanking } from "./ranking.js";
import { assertRecordRuleType, assertRuleType, evaluateRule } from "./rules.js";
import { ENGINE_VERSION } from "./version.js";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalid(message, field) {
  throw new EngineValidationError(message, { field });
}

/** Empreinte stable des données sources (sert à prouver qu'elles n'ont pas été mutées). */
function fingerprint(records) {
  return canonicalize(records);
}

function resolveTimestamp(options) {
  const now = options?.now;
  if (now === undefined) return new Date().toISOString();
  if (typeof now !== "function") invalid("« options.now » doit être une fonction.", "options.now");
  const value = now();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) invalid("« options.now() » doit renvoyer une date valide.", "options.now");
  return date.toISOString();
}

function buildProofHash({ datasetId, sourceRevision, caseId, evaluation }) {
  return computeProofHash({
    engineVersion: ENGINE_VERSION,
    datasetId,
    sourceRevision,
    caseId,
    ruleType: evaluation.rule.ruleType,
    config: evaluation.config,
    records: evaluation.records,
    result: {
      initialValue: evaluation.comparison.initialValue,
      estimatedCorrectedValue: evaluation.comparison.estimatedCorrectedValue,
      faultyRecordIds: evaluation.faultyRecordIds,
    },
  });
}

/** Valide un snapshot de cas puis évalue sa règle sur une copie profonde. */
function evaluateSnapshot(caseSnapshot, datasetMeta) {
  if (!isObject(caseSnapshot)) invalid("Le snapshot de cas doit être un objet.", "caseSnapshot");
  if (!isObject(datasetMeta)) invalid("Les métadonnées du jeu de données doivent être un objet.", "datasetMeta");
  const snapshot = structuredClone(caseSnapshot);
  const dataset = structuredClone(datasetMeta);
  const { caseDef } = snapshot;
  if (!isObject(caseDef)) invalid("« caseSnapshot.caseDef » doit être un objet.", "caseSnapshot.caseDef");
  if (typeof caseDef.caseId !== "string" || caseDef.caseId.trim() === "") {
    invalid("« caseDef.caseId » doit être une chaîne non vide.", "caseSnapshot.caseDef.caseId");
  }
  assertRecordRuleType(caseDef.ruleType, "caseSnapshot.caseDef.ruleType");
  if (caseDef.config !== undefined && !isObject(caseDef.config)) {
    invalid("« caseDef.config » doit être un objet.", "caseSnapshot.caseDef.config");
  }

  const config = { ...(caseDef.config ?? {}) };
  if (config.unit === undefined && typeof caseDef.unit === "string") config.unit = caseDef.unit;

  const evaluation = evaluateRule(caseDef.ruleType, snapshot.records, config, {
    recordsField: "caseSnapshot.records",
    configField: "caseSnapshot.caseDef.config",
  });
  const sourceRevision =
    typeof snapshot.sourceRevision === "string"
      ? snapshot.sourceRevision
      : typeof dataset.sourceRevision === "string"
        ? dataset.sourceRevision
        : null;
  const proofHash = buildProofHash({
    datasetId: typeof dataset.datasetId === "string" ? dataset.datasetId : null,
    sourceRevision,
    caseId: caseDef.caseId,
    evaluation,
  });
  return { caseDef, dataset, evaluation, sourceRevision, proofHash };
}

/**
 * Preuve de calcul initiale d'un cas : ventilation par salle, étapes, notes de
 * transparence et `proofHash` déterministe (sans horodatage). Ne mute jamais les sources.
 * @returns {{ dataset, case, rule, calculation, sources, proofHash }}
 */
export function computeProof(caseSnapshot, datasetMeta) {
  const { caseDef, dataset, evaluation, proofHash } = evaluateSnapshot(caseSnapshot, datasetMeta);
  const { config: _config, ...caseInfo } = caseDef;
  return structuredClone({
    dataset,
    case: caseInfo,
    rule: evaluation.rule,
    calculation: evaluation.calculation,
    sources: evaluation.records,
    proofHash,
  });
}

/**
 * Rejoue un cas : isole l'anomalie et recalcule le résultat estimé corrigé sur
 * une copie profonde. `options.now` (fonction) permet d'injecter l'horloge.
 * @returns {{ caseId, replayedAt, sourceDataPreserved, rule, anomaly, comparison, reproducibility }}
 */
export function replayCase(caseSnapshot, datasetMeta, options = {}) {
  const before = isObject(caseSnapshot) && Array.isArray(caseSnapshot.records) ? fingerprint(caseSnapshot.records) : null;
  const { caseDef, evaluation, sourceRevision, proofHash } = evaluateSnapshot(caseSnapshot, datasetMeta);
  const replayedAt = resolveTimestamp(options);
  return structuredClone({
    caseId: caseDef.caseId,
    replayedAt,
    sourceDataPreserved: before !== null && before === fingerprint(caseSnapshot.records),
    rule: evaluation.rule,
    anomaly: evaluation.anomaly,
    comparison: evaluation.comparison,
    reproducibility: { proofHash, sourceRevision, engineVersion: ENGINE_VERSION },
  });
}

const CUSTOM_INPUT_KEYS = new Set(["ruleType", "records", "config"]);

/**
 * Rejeu générique sur des données externes `{ ruleType, records, config }`.
 * Validation stricte ; calcul sur copie ; aucune écriture.
 * `ruleType: "rank_dedupe_votes"` délègue à `replayRanking` (`{ ruleType, items, records, config? }`).
 * `options.sourceRevision` (chaîne) identifie la révision des données si connue.
 * `options.caseId` (chaîne, ou `null`/absent) rattache l'empreinte à un dossier
 * (ex. revue persistée). Par défaut `null` : les `proofHash` historiques restent identiques.
 * @returns {{ sourceDataPreserved, rule, anomaly, comparison, reproducibility }}
 */
export function replayCustom(input, options = {}) {
  if (!isObject(input)) invalid("Le corps doit être un objet { ruleType, records, config }.", "body");
  if (input.ruleType === RANKING_RULE_TYPE) return replayRanking(input, options);
  for (const key of Object.keys(input)) {
    if (!CUSTOM_INPUT_KEYS.has(key)) invalid(`Champ inconnu « ${key} ».`, key);
  }
  assertRuleType(input.ruleType);
  if (input.config !== undefined && !isObject(input.config)) invalid("« config » doit être un objet.", "config");
  if (options.sourceRevision !== undefined && (typeof options.sourceRevision !== "string" || options.sourceRevision === "")) {
    invalid("« options.sourceRevision » doit être une chaîne non vide.", "options.sourceRevision");
  }
  if (options.caseId !== undefined && options.caseId !== null && (typeof options.caseId !== "string" || options.caseId.trim() === "")) {
    invalid("« options.caseId » doit être une chaîne non vide.", "options.caseId");
  }

  const evaluation = evaluateRule(input.ruleType, input.records, input.config ?? {});
  const before = fingerprint(evaluation.records);
  const sourceRevision =
    options.sourceRevision ?? `custom-${computeProofHash(evaluation.records).slice(0, 16)}`;
  const proofHash = buildProofHash({ datasetId: null, sourceRevision, caseId: options.caseId ?? null, evaluation });

  return structuredClone({
    sourceDataPreserved: before === fingerprint(input.records),
    rule: evaluation.rule,
    anomaly: evaluation.anomaly,
    comparison: evaluation.comparison,
    reproducibility: { proofHash, sourceRevision, engineVersion: ENGINE_VERSION },
  });
}
