import { canonicalize } from "./canonical.js";
import { EngineValidationError } from "./errors.js";
import { cleanFloat, formatNumber, formatPercent, formatValue, plural, round2, sum } from "./format.js";

/** Types de règles supportés par le moteur. */
export const RULE_TYPES = Object.freeze(["sum_deduplicate", "avg_exclude_missing", "sum_filter_range", "rank_dedupe_votes"]);

/**
 * Règles évaluées sur des fiches `{ records, config }` (via `evaluateRule`).
 * `rank_dedupe_votes` a un contrat d'entrée propre (`{ items, records }`) et
 * s'exécute via `replayRanking` (ou `replayCustom`, qui y délègue).
 */
export const RECORD_RULE_TYPES = Object.freeze(["sum_deduplicate", "avg_exclude_missing", "sum_filter_range"]);

/** Type d'anomalie isolé par chaque règle. */
export const ANOMALY_TYPE_BY_RULE = Object.freeze({
  sum_deduplicate: "duplicate",
  avg_exclude_missing: "missing",
  sum_filter_range: "out_of_range",
  rank_dedupe_votes: "duplicate",
});

const RULE_LABELS = Object.freeze({
  sum_deduplicate: "Somme avec déduplication des doublons exacts",
  avg_exclude_missing: "Moyenne excluant les valeurs manquantes",
  sum_filter_range: "Somme filtrée sur la période de référence",
});

/** Configuration par défaut (commune aux trois règles). */
export const DEFAULT_RULE_CONFIG = Object.freeze({
  valueField: "beneficiariesM",
  recordIdField: "recordId",
  uniqueKeyFields: Object.freeze(["exhibitCode", "year"]),
  galleryField: "gallery",
  galleryFilter: null,
  yearField: "year",
  minYear: 2006,
  maxYear: 2046,
  unit: null,
  entityLabelSingular: "enregistrement",
  entityLabelPlural: "enregistrements",
});

/** Limite de sécurité sur le nombre de fiches traitées par appel. */
export const MAX_RECORDS = 10000;

const MAX_FORMULA_TERMS = 40;

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function invalid(message, field) {
  throw new EngineValidationError(message, { field });
}

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    invalid(`« ${field} » doit être une chaîne non vide.`, field);
  }
  return value;
}

/** Valide strictement le type de règle. */
export function assertRuleType(ruleType, field = "ruleType") {
  if (typeof ruleType !== "string" || !RULE_TYPES.includes(ruleType)) {
    invalid(`« ${field} » doit valoir l'une des règles : ${RULE_TYPES.join(", ")}.`, field);
  }
  return ruleType;
}

/** Valide qu'une règle s'évalue sur des fiches `{ records, config }` (exclut `rank_dedupe_votes`). */
export function assertRecordRuleType(ruleType, field = "ruleType") {
  assertRuleType(ruleType, field);
  if (!RECORD_RULE_TYPES.includes(ruleType)) {
    invalid(
      `« ${field} » : la règle « ${ruleType} » attend { items, records } et s'exécute via replayRanking ou replayCustom ; elle ne peut pas être utilisée ici.`,
      field,
    );
  }
  return ruleType;
}

/**
 * Fusionne et valide la configuration d'une règle.
 * @returns {object} configuration résolue (toutes les clés explicites, aucune `undefined`).
 */
export function resolveConfig(ruleType, rawConfig, fieldPrefix = "config") {
  assertRecordRuleType(ruleType);
  if (rawConfig === undefined || rawConfig === null) rawConfig = {};
  if (!isPlainObject(rawConfig)) invalid(`« ${fieldPrefix} » doit être un objet.`, fieldPrefix);

  const known = new Set(Object.keys(DEFAULT_RULE_CONFIG));
  for (const key of Object.keys(rawConfig)) {
    if (!known.has(key)) invalid(`Option de configuration inconnue « ${key} ».`, `${fieldPrefix}.${key}`);
  }

  const pick = (key) => (rawConfig[key] === undefined ? DEFAULT_RULE_CONFIG[key] : rawConfig[key]);
  const f = (key) => `${fieldPrefix}.${key}`;

  const config = {
    valueField: requireNonEmptyString(pick("valueField"), f("valueField")),
    recordIdField: requireNonEmptyString(pick("recordIdField"), f("recordIdField")),
    uniqueKeyFields: pick("uniqueKeyFields"),
    galleryField: requireNonEmptyString(pick("galleryField"), f("galleryField")),
    galleryFilter: pick("galleryFilter"),
    yearField: requireNonEmptyString(pick("yearField"), f("yearField")),
    minYear: pick("minYear"),
    maxYear: pick("maxYear"),
    unit: pick("unit"),
    entityLabelSingular: requireNonEmptyString(pick("entityLabelSingular"), f("entityLabelSingular")),
    entityLabelPlural: requireNonEmptyString(pick("entityLabelPlural"), f("entityLabelPlural")),
  };

  if (
    !Array.isArray(config.uniqueKeyFields) ||
    config.uniqueKeyFields.length === 0 ||
    config.uniqueKeyFields.some((k) => typeof k !== "string" || k.trim() === "")
  ) {
    invalid("« uniqueKeyFields » doit être un tableau non vide de noms de champs.", f("uniqueKeyFields"));
  }
  if (new Set(config.uniqueKeyFields).size !== config.uniqueKeyFields.length) {
    invalid("« uniqueKeyFields » ne doit pas contenir de doublons.", f("uniqueKeyFields"));
  }
  config.uniqueKeyFields = [...config.uniqueKeyFields];

  if (config.galleryFilter !== null && (typeof config.galleryFilter !== "string" || config.galleryFilter.trim() === "")) {
    invalid("« galleryFilter » doit être une chaîne non vide ou null.", f("galleryFilter"));
  }
  for (const key of ["minYear", "maxYear"]) {
    if (!Number.isInteger(config[key])) invalid(`« ${key} » doit être un entier.`, f(key));
  }
  if (config.minYear > config.maxYear) {
    invalid("« minYear » doit être inférieur ou égal à « maxYear ».", f("minYear"));
  }
  if (config.unit !== null && typeof config.unit !== "string") {
    invalid("« unit » doit être une chaîne ou null.", f("unit"));
  }
  return config;
}

/**
 * Valide les fiches et produit des lignes de travail (sur une copie profonde).
 * Chaque ligne : { index, id, record, value, gallery }.
 */
function prepareRows(records, config, ruleType, field = "records") {
  if (!Array.isArray(records) || records.length === 0) {
    invalid("« records » doit être un tableau non vide de fiches.", field);
  }
  if (records.length > MAX_RECORDS) {
    invalid(`« records » ne doit pas dépasser ${MAX_RECORDS} fiches.`, field);
  }
  const copy = structuredClone(records);
  return copy.map((record, index) => {
    const at = `${field}[${index}]`;
    if (!isPlainObject(record)) invalid("Chaque fiche doit être un objet JSON.", at);
    try {
      canonicalize(record);
    } catch (error) {
      if (!(error instanceof EngineValidationError)) throw error;
      const sub = error.details?.field;
      throw new EngineValidationError(`Fiche invalide : ${error.message}`, { field: sub ? `${at}.${sub}` : at });
    }

    const rawValue = record[config.valueField];
    let value = null;
    if (rawValue !== undefined && rawValue !== null) {
      if (typeof rawValue !== "number") {
        invalid(`« ${config.valueField} » doit être un nombre fini ou null.`, `${at}.${config.valueField}`);
      }
      value = rawValue;
    }

    const rawId = record[config.recordIdField];
    const id =
      (typeof rawId === "string" && rawId.trim() !== "") || typeof rawId === "number"
        ? String(rawId)
        : `ligne-${index + 1}`;

    const rawGallery = record[config.galleryField];
    const gallery = typeof rawGallery === "string" && rawGallery !== "" ? rawGallery : null;

    if (ruleType === "sum_deduplicate") {
      const missingKey = config.uniqueKeyFields.find((k) => record[k] === undefined);
      if (missingKey !== undefined) {
        invalid(`Champ de la clé d'unicité « ${missingKey} » absent pour la règle sum_deduplicate.`, `${at}.${missingKey}`);
      }
    }
    if (ruleType === "sum_filter_range" && typeof record[config.yearField] !== "number") {
      invalid(`« ${config.yearField} » doit être un nombre pour la règle sum_filter_range.`, `${at}.${config.yearField}`);
    }
    return { index, id, record, value, gallery };
  });
}

function keyOf(row, fields) {
  return canonicalize(fields.map((k) => (row.record[k] === undefined ? null : row.record[k])));
}

function describeKey(row, fields) {
  return `(${fields.map((k) => `${k} = ${JSON.stringify(row.record[k] ?? null)}`).join(", ")})`;
}

function listIds(rows) {
  return rows.map((r) => r.id).join(", ");
}

function formula(terms, operator = " + ") {
  if (terms.length === 0) return "0";
  const shown = terms.slice(0, MAX_FORMULA_TERMS).map((t) => String(t));
  const rest = terms.length - shown.length;
  return `${shown.join(operator)}${rest > 0 ? `${operator}… (${rest} termes supplémentaires)` : ""}`;
}

function faultyEntry(row, issue, reason, extra = {}) {
  return { recordId: row.id, issue, reason, ...extra, excludedValue: row.value, record: row.record };
}

function referenceEntry(row, role, note) {
  return { recordId: row.id, role, note, value: row.value, record: row.record };
}

function countDistinct(rows, fields) {
  return new Set(rows.map((r) => keyOf(r, fields))).size;
}

function entity(count, config) {
  return plural(count, config.entityLabelSingular, config.entityLabelPlural);
}

function buildDistinctNumericNote(correctedCount, distinctCount, nullRows, ruleType, config) {
  const base = `${correctedCount} ${plural(correctedCount, "fiche chiffrée", "fiches chiffrées")} sur ${distinctCount} ${entity(distinctCount, config)} ${plural(distinctCount, "unique", "uniques")}`;
  if (nullRows.length === 0) return `${base}.`;
  const ids = listIds(nullRows);
  const many = nullRows.length > 1;
  if (ruleType === "avg_exclude_missing") {
    return `${base} ; ${ids} sans valeur ${many ? "exclues" : "exclue"} de la moyenne corrigée (${many ? "comptées" : "comptée"} 0 dans la moyenne initiale).`;
  }
  return `${base} ; ${ids} sans valeur non ${many ? "comptées" : "comptée"}, ${many ? "mentionnées" : "mentionnée"} par transparence.`;
}

function buildTransparencyNote(nullRows, ruleType, config) {
  if (nullRows.length === 0) {
    return `Toutes les fiches du périmètre ont une valeur « ${config.valueField} » renseignée.`;
  }
  const ids = listIds(nullRows);
  const many = nullRows.length > 1;
  if (ruleType === "avg_exclude_missing") {
    return `${ids} ${many ? "n'ont" : "n'a"} pas de valeur « ${config.valueField} » : ${many ? "comptées" : "comptée"} 0 dans la moyenne naïve initiale, ${many ? "exclues" : "exclue"} de la moyenne corrigée.`;
  }
  return `${ids} ${many ? "n'ont" : "n'a"} pas de valeur « ${config.valueField} » : non ${many ? "additionnées" : "additionnée"} au résultat initial ni au résultat corrigé, ${many ? "mentionnées" : "mentionnée"} explicitement par transparence.`;
}

function buildBreakdown(rows, scopeSet, excludedSet) {
  const groups = new Map();
  for (const row of rows) {
    const name = row.gallery ?? "(salle non renseignée)";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  }
  return [...groups].map(([gallery, list]) => {
    const inScope = list.some((r) => scopeSet.has(r.index));
    const numeric = list.filter((r) => r.value !== null);
    const retained = numeric.filter((r) => scopeSet.has(r.index) && !excludedSet.has(r.index));
    return {
      gallery,
      inScope,
      recordsCount: list.length,
      numericRecordsCount: numeric.length,
      nullValueRecordsCount: list.length - numeric.length,
      rawSum: sum(numeric.map((r) => r.value)),
      correctedSum: inScope ? sum(retained.map((r) => r.value)) : null,
      excludedRecordIds: list.filter((r) => excludedSet.has(r.index)).map((r) => r.id),
      recordIds: list.map((r) => r.id),
    };
  });
}

export function severityOf(faultyCount, deltaPercent) {
  if (faultyCount === 0) return "none";
  if (deltaPercent === null) return "high";
  const magnitude = Math.abs(deltaPercent);
  if (magnitude >= 20) return "high";
  if (magnitude >= 5) return "medium";
  return "low";
}

function evaluateDeduplicate(rows, scope, config) {
  const numeric = scope.filter((r) => r.value !== null);
  const initialValue = sum(numeric.map((r) => r.value));

  const firstByKey = new Map();
  const faulty = [];
  const canonicalRows = [];
  for (const row of scope) {
    const key = keyOf(row, config.uniqueKeyFields);
    const canonical = firstByKey.get(key);
    if (!canonical) {
      firstByKey.set(key, row);
      continue;
    }
    if (!canonicalRows.includes(canonical)) canonicalRows.push(canonical);
    faulty.push({
      row,
      entry: faultyEntry(
        row,
        "duplicate",
        `Doublon exact de ${canonical.id} sur ${describeKey(row, config.uniqueKeyFields)} : la première fiche (${canonical.id}) est conservée, celle-ci est exclue du résultat corrigé.`,
        { duplicateOf: canonical.id },
      ),
    });
  }
  const excluded = new Set(faulty.map((f) => f.row.index));
  const retained = numeric.filter((r) => !excluded.has(r.index));
  const estimatedCorrectedValue = sum(retained.map((r) => r.value));
  const nullRows = scope.filter((r) => r.value === null);
  const distinctRecordsCount = firstByKey.size;

  const references = [
    ...canonicalRows.map((r) =>
      referenceEntry(r, "canonical", "Fiche canonique conservée (première occurrence de la clé d'unicité)."),
    ),
    ...nullRows.map((r) =>
      referenceEntry(r, "missing_value_transparency", "Fiche sans valeur : non comptée, mentionnée par transparence."),
    ),
  ];

  const keys = config.uniqueKeyFields.join(", ");
  const steps = [
    { label: "Fiches chiffrées", detail: `${numeric.length} ${plural(numeric.length, "fiche", "fiches")} avec une valeur « ${config.valueField} »${nullRows.length ? ` ; ${listIds(nullRows)} sans valeur, non ${plural(nullRows.length, "additionnée", "additionnées")}` : ""}.`, value: numeric.length },
    { label: "Somme initiale brute", detail: `${formula(numeric.map((r) => r.value))} = ${initialValue}`, value: initialValue },
    { label: "Contrôle d'unicité", detail: `${distinctRecordsCount} ${entity(distinctRecordsCount, config)} ${plural(distinctRecordsCount, "unique", "uniques")} sur (${keys}) ; ${faulty.length} ${plural(faulty.length, "doublon exact", "doublons exacts")}${faulty.length ? ` : ${faulty.map((f) => `${f.entry.recordId} = ${f.entry.duplicateOf}`).join(", ")}` : ""}.`, value: faulty.length },
    { label: "Somme estimée corrigée", detail: `${formula(retained.map((r) => r.value))} = ${estimatedCorrectedValue}`, value: estimatedCorrectedValue },
  ];

  return {
    initialValue,
    estimatedCorrectedValue,
    faulty,
    excluded,
    nullRows,
    references,
    distinctRecordsCount,
    contributingRecordsCount: numeric.length,
    initialRecordCount: numeric.length,
    correctedRecordCount: retained.length,
    steps,
    detectionRule: `Doublon exact sur (${keys}) : la première fiche rencontrée est conservée, les suivantes sont exclues du résultat corrigé.`,
    summary: faulty.length
      ? `${faulty.length} ${plural(faulty.length, "doublon exact détecté", "doublons exacts détectés")} : ${faulty.map((f) => `${f.entry.recordId} duplique ${f.entry.duplicateOf} ${describeKey(f.row, config.uniqueKeyFields)}`).join(" ; ")}.`
      : `Aucun doublon exact détecté sur (${keys}).`,
  };
}

function evaluateExcludeMissing(rows, scope, config) {
  const naiveValues = scope.map((r) => r.value ?? 0);
  const initialValue = round2(sum(naiveValues) / scope.length);
  const nullRows = scope.filter((r) => r.value === null);
  const retained = scope.filter((r) => r.value !== null);
  if (retained.length === 0) {
    invalid(`Aucune fiche du périmètre n'a de valeur « ${config.valueField} » : moyenne corrigée impossible.`, "records");
  }
  const estimatedCorrectedValue = round2(sum(retained.map((r) => r.value)) / retained.length);
  const faulty = nullRows.map((row) => ({
    row,
    entry: faultyEntry(
      row,
      "missing",
      `Valeur « ${config.valueField} » manquante (null) : comptée 0 dans la moyenne initiale, exclue de la moyenne corrigée.`,
    ),
  }));
  const excluded = new Set(nullRows.map((r) => r.index));

  const steps = [
    { label: "Moyenne initiale naïve", detail: `(${formula(naiveValues)}) / ${scope.length} = ${initialValue}`, value: initialValue },
    { label: "Valeurs manquantes", detail: nullRows.length ? `${listIds(nullRows)} sans valeur « ${config.valueField} » (${plural(nullRows.length, "comptée", "comptées")} 0 à tort).` : "Aucune valeur manquante.", value: nullRows.length },
    { label: "Moyenne estimée corrigée", detail: `(${formula(retained.map((r) => r.value))}) / ${retained.length} = ${estimatedCorrectedValue}`, value: estimatedCorrectedValue },
  ];

  return {
    initialValue,
    estimatedCorrectedValue,
    faulty,
    excluded,
    nullRows,
    references: retained.map((r) => referenceEntry(r, "retained", "Fiche renseignée conservée dans la moyenne corrigée.")),
    distinctRecordsCount: countDistinct(scope, config.uniqueKeyFields),
    contributingRecordsCount: scope.length,
    initialRecordCount: scope.length,
    correctedRecordCount: retained.length,
    steps,
    detectionRule: `Fiches dont « ${config.valueField} » est null ou absente : comptées 0 dans la moyenne naïve initiale, exclues de la moyenne corrigée.`,
    summary: nullRows.length
      ? `${nullRows.length} ${plural(nullRows.length, "fiche", "fiches")} sans valeur dans le périmètre : ${listIds(nullRows)}.`
      : "Aucune valeur manquante dans le périmètre.",
  };
}

function evaluateFilterRange(rows, scope, config) {
  const numeric = scope.filter((r) => r.value !== null);
  const initialValue = sum(numeric.map((r) => r.value));
  const range = `[${config.minYear}, ${config.maxYear}]`;
  const outside = scope.filter((r) => {
    const year = r.record[config.yearField];
    return year < config.minYear || year > config.maxYear;
  });
  const excluded = new Set(outside.map((r) => r.index));
  const retained = numeric.filter((r) => !excluded.has(r.index));
  const estimatedCorrectedValue = sum(retained.map((r) => r.value));
  const nullRows = scope.filter((r) => r.value === null);
  const faulty = outside.map((row) => ({
    row,
    entry: faultyEntry(
      row,
      "out_of_range",
      `${config.yearField} = ${row.record[config.yearField]} hors de la période ${range} : fiche exclue de la somme corrigée.`,
    ),
  }));

  const steps = [
    { label: "Somme initiale brute", detail: `${formula(numeric.map((r) => r.value))} = ${initialValue}`, value: initialValue },
    { label: "Contrôle de période", detail: outside.length ? `${listIds(outside)} hors de ${range}.` : `Toutes les fiches sont dans ${range}.`, value: outside.length },
    { label: "Somme estimée corrigée", detail: `${formula(retained.map((r) => r.value))} = ${estimatedCorrectedValue}`, value: estimatedCorrectedValue },
  ];

  return {
    initialValue,
    estimatedCorrectedValue,
    faulty,
    excluded,
    nullRows,
    references: [],
    distinctRecordsCount: countDistinct(scope, config.uniqueKeyFields),
    contributingRecordsCount: numeric.length,
    initialRecordCount: numeric.length,
    correctedRecordCount: retained.length,
    steps,
    detectionRule: `Fiches dont « ${config.yearField} » est hors de ${range} : exclues de la somme corrigée.`,
    summary: outside.length
      ? `${outside.length} ${plural(outside.length, "fiche", "fiches")} hors période ${range} : ${listIds(outside)}.`
      : `Aucune fiche hors période ${range}.`,
  };
}

const EVALUATORS = {
  sum_deduplicate: evaluateDeduplicate,
  avg_exclude_missing: evaluateExcludeMissing,
  sum_filter_range: evaluateFilterRange,
};

function buildImpactExplanation(ruleType, result, comparison, config) {
  const unit = config.unit;
  const init = formatValue(comparison.initialValue, unit);
  const corr = formatValue(comparison.estimatedCorrectedValue, unit);
  const pct = formatPercent(comparison.deltaPercent);
  if (result.faulty.length === 0) {
    return `Aucune anomalie détectée : le résultat estimé corrigé (${corr}) est identique au résultat initial (${init}).`;
  }
  const ids = result.faulty.map((f) => f.entry.recordId).join(", ");
  const tail = `le résultat estimé corrigé est ${corr} au lieu de ${init} (écart ${comparison.delta > 0 ? "+" : ""}${formatNumber(comparison.delta)}${unit ? ` ${unit}` : ""}, ${pct} par rapport au résultat initial).`;
  switch (ruleType) {
    case "sum_deduplicate": {
      const pairs = result.faulty.map((f) => `${f.entry.recordId} → ${f.entry.duplicateOf}`).join(", ");
      return `Le doublon (${pairs}) est compté deux fois dans le total initial : ${tail}`;
    }
    case "avg_exclude_missing":
      return `${ids} sans valeur ${result.faulty.length > 1 ? "sont comptées" : "est comptée"} comme 0 et ${result.faulty.length > 1 ? "tirent" : "tire"} la moyenne vers le bas : ${tail}`;
    default:
      return `${ids} hors de la période [${config.minYear}, ${config.maxYear}] ${result.faulty.length > 1 ? "faussent" : "fausse"} la somme : ${tail}`;
  }
}

/**
 * Évalue une règle sur une copie profonde des fiches.
 * @returns {object} résultat interne complet (rule, anomaly, comparison, calculation).
 */
export function evaluateRule(ruleType, records, rawConfig, { recordsField = "records", configField = "config" } = {}) {
  assertRecordRuleType(ruleType);
  const config = resolveConfig(ruleType, rawConfig, configField);
  const rows = prepareRows(records, config, ruleType, recordsField);

  const scope = config.galleryFilter === null ? rows : rows.filter((r) => r.gallery === config.galleryFilter);
  if (scope.length === 0) {
    invalid(`Aucune fiche ne correspond au filtre « ${config.galleryFilter} ».`, `${configField}.galleryFilter`);
  }

  const result = EVALUATORS[ruleType](rows, scope, config);
  const delta = cleanFloat(round2(result.estimatedCorrectedValue - result.initialValue));
  const deltaPercent =
    result.initialValue === 0 ? null : round2(((result.estimatedCorrectedValue - result.initialValue) / result.initialValue) * 100);

  const comparison = {
    initialValue: result.initialValue,
    estimatedCorrectedValue: result.estimatedCorrectedValue,
    delta,
    deltaPercent,
    percentBase: "initial",
    unit: config.unit,
    initialRecordCount: result.initialRecordCount,
    correctedRecordCount: result.correctedRecordCount,
    distinctNumericNote: buildDistinctNumericNote(
      result.correctedRecordCount,
      result.distinctRecordsCount,
      result.nullRows,
      ruleType,
      config,
    ),
    impactExplanation: "",
  };
  comparison.impactExplanation = buildImpactExplanation(ruleType, result, comparison, config);

  const rule = {
    ruleType,
    label: RULE_LABELS[ruleType],
    description: result.detectionRule,
    config,
  };

  const anomaly = {
    type: ANOMALY_TYPE_BY_RULE[ruleType],
    severity: severityOf(result.faulty.length, deltaPercent),
    summary: result.summary,
    detectionRule: result.detectionRule,
    faultyRecords: result.faulty.map((f) => f.entry),
    affectedReferenceRecords: result.references,
  };

  const scopeSet = new Set(scope.map((r) => r.index));
  const scopeLabel = config.galleryFilter === null ? "toutes les fiches" : `filtre ${config.galleryField} = « ${config.galleryFilter} »`;
  const steps = [
    {
      label: "Périmètre",
      detail: `${scope.length} ${plural(scope.length, "fiche retenue", "fiches retenues")} sur ${rows.length} (${scopeLabel}).`,
      value: scope.length,
    },
    ...result.steps,
  ].map((step, i) => ({ order: i + 1, ...step }));

  const calculation = {
    initialValue: result.initialValue,
    estimatedCorrectedValue: result.estimatedCorrectedValue,
    unit: config.unit,
    totalSourceRecords: rows.length,
    scopeRecordsCount: scope.length,
    contributingRecordsCount: result.contributingRecordsCount,
    distinctRecordsCount: result.distinctRecordsCount,
    nullValueRecordsCount: result.nullRows.length,
    transparencyNote: buildTransparencyNote(result.nullRows, ruleType, config),
    distinctNumericNote: comparison.distinctNumericNote,
    breakdownByGallery: buildBreakdown(rows, scopeSet, result.excluded),
    steps,
  };

  return {
    config,
    records: rows.map((r) => r.record),
    rule,
    anomaly,
    comparison,
    calculation,
    faultyRecordIds: anomaly.faultyRecords.map((f) => f.recordId),
  };
}
