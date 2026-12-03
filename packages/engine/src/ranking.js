/**
 * Règle `rank_dedupe_votes` : classement de pièces par votes avec
 * déduplication des votes répétés d'un même visiteur sur une même pièce.
 *
 * Fonction pure et déterministe : calcul sur copie profonde, résultat et
 * `proofHash` indépendants de l'ordre d'arrivée des votes et des pièces.
 */
import { canonicalize, computeProofHash } from "./canonical.js";
import { EngineValidationError } from "./errors.js";
import { formatPercent, formatValue, plural, round2 } from "./format.js";
import { MAX_RECORDS, severityOf } from "./rules.js";
import { ENGINE_VERSION } from "./version.js";

export const RANKING_RULE_TYPE = "rank_dedupe_votes";

const RANKING_LABEL = "Classement par votes avec déduplication (peerId, exhibitId)";
const DEFAULT_UNIT = "votes";
const INPUT_KEYS = new Set(["ruleType", "items", "records", "config"]);
const CONFIG_KEYS = new Set(["unit"]);
const ITEM_KEYS = new Set(["id", "title"]);
const VOTE_KEYS = new Set(["voteId", "exhibitId", "peerId", "at"]);
const DETECTION_RULE =
  "Un même visiteur (peerId) ne compte qu'une fois par pièce (exhibitId) : le vote le plus ancien (at croissant, puis voteId) est conservé, les suivants sont exclus du classement corrigé. Les votes portant sur une pièce inconnue sont ignorés.";

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function invalid(message, field) {
  throw new EngineValidationError(message, { field });
}

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || value.trim() === "") invalid(`« ${field} » doit être une chaîne non vide.`, field);
  return value;
}

function rejectUnknownKeys(object, allowed, prefix) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) invalid(`Champ inconnu « ${key} ».`, prefix ? `${prefix}.${key}` : key);
  }
}

/** Comparaison de chaînes par points de code Unicode (indépendante de la locale). */
export function compareCodePoints(a, b) {
  if (a === b) return 0;
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const ca = ia.next();
    const cb = ib.next();
    if (ca.done) return cb.done ? 0 : -1;
    if (cb.done) return 1;
    const diff = ca.value.codePointAt(0) - cb.value.codePointAt(0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
}

/** Ordre canonique des votes : `at` croissant, puis `voteId` par points de code. */
function compareVotes(a, b) {
  return a.at - b.at || compareCodePoints(a.voteId, b.voteId);
}

function resolveRankingConfig(raw) {
  if (raw === undefined || raw === null) raw = {};
  if (!isPlainObject(raw)) invalid("« config » doit être un objet.", "config");
  rejectUnknownKeys(raw, CONFIG_KEYS, "config");
  const unit = raw.unit === undefined ? DEFAULT_UNIT : raw.unit;
  requireNonEmptyString(unit, "config.unit");
  return { unit };
}

function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_RECORDS) {
    invalid(`« items » doit être un tableau de 1 à ${MAX_RECORDS} pièces { id, title }.`, "items");
  }
  const seen = new Set();
  items.forEach((item, i) => {
    const field = `items[${i}]`;
    if (!isPlainObject(item)) invalid(`« ${field} » doit être un objet { id, title }.`, field);
    rejectUnknownKeys(item, ITEM_KEYS, field);
    requireNonEmptyString(item.id, `${field}.id`);
    requireNonEmptyString(item.title, `${field}.title`);
    if (seen.has(item.id)) invalid(`Identifiant de pièce en double « ${item.id} ».`, `${field}.id`);
    seen.add(item.id);
  });
}

function validateVotes(records) {
  if (!Array.isArray(records) || records.length > MAX_RECORDS) {
    invalid(`« records » doit être un tableau de 0 à ${MAX_RECORDS} votes { voteId, exhibitId, peerId, at }.`, "records");
  }
  const seen = new Set();
  records.forEach((vote, i) => {
    const field = `records[${i}]`;
    if (!isPlainObject(vote)) invalid(`« ${field} » doit être un objet { voteId, exhibitId, peerId, at }.`, field);
    rejectUnknownKeys(vote, VOTE_KEYS, field);
    requireNonEmptyString(vote.voteId, `${field}.voteId`);
    requireNonEmptyString(vote.exhibitId, `${field}.exhibitId`);
    requireNonEmptyString(vote.peerId, `${field}.peerId`);
    if (!Number.isInteger(vote.at) || vote.at < 0) invalid(`« ${field}.at » doit être un entier positif ou nul.`, `${field}.at`);
    if (seen.has(vote.voteId)) invalid(`Identifiant de vote en double « ${vote.voteId} ».`, `${field}.voteId`);
    seen.add(vote.voteId);
  });
}

/** Classement compétition (`1, 1, 3`) : `count` décroissant puis `exhibitId` par points de code. */
function rank(items, votes) {
  const counts = new Map(items.map((item) => [item.id, 0]));
  for (const v of votes) counts.set(v.exhibitId, counts.get(v.exhibitId) + 1);
  const rows = items
    .map((item) => ({ exhibitId: item.id, title: item.title, count: counts.get(item.id) }))
    .sort((a, b) => b.count - a.count || compareCodePoints(a.exhibitId, b.exhibitId));
  let previous = null;
  return rows.map((row, i) => {
    const r = previous !== null && previous.count === row.count ? previous.rank : i + 1;
    previous = { count: row.count, rank: r };
    return { ...row, rank: r };
  });
}

function rankingChanged(before, after) {
  const byId = new Map(before.map((row) => [row.exhibitId, row]));
  return after.some((row) => {
    const prev = byId.get(row.exhibitId);
    return !prev || prev.count !== row.count || prev.rank !== row.rank;
  });
}

function describeTop(ranking) {
  const top = ranking.filter((row) => row.rank === 1 && row.count > 0);
  if (top.length === 0) return "aucune pièce n'a de vote";
  return top.map((row) => `« ${row.title} » (${row.count} ${plural(row.count, "vote", "votes")})`).join(", ");
}

function buildImpactExplanation(faulty, comparison, ranking) {
  // Accord « 1 vote » / « 2 votes » pour l'unité par défaut ; unité personnalisée laissée telle quelle.
  const unitFor = (n) => (comparison.unit === DEFAULT_UNIT && Math.abs(n) <= 1 ? "vote" : comparison.unit);
  const init = formatValue(comparison.initialValue, unitFor(comparison.initialValue));
  const corr = formatValue(comparison.estimatedCorrectedValue, unitFor(comparison.estimatedCorrectedValue));
  if (faulty.length === 0) {
    return `Aucun vote en double détecté : le total estimé corrigé (${corr}) est identique au total initial (${init}) et le classement est inchangé.`;
  }
  const pairs = faulty.map((f) => `${f.recordId} → ${f.duplicateOf}`).join(", ");
  const rankingNote = ranking.changed
    ? `Le classement change : en tête avant correction ${describeTop(ranking.before)} ; après correction ${describeTop(ranking.after)}.`
    : "Le classement (rangs et compteurs par pièce) reste inchangé malgré la correction.";
  return `${plural(faulty.length, "Le vote répété", "Les votes répétés")} (${pairs}) ${plural(faulty.length, "est compté", "sont comptés")} en plus du premier vote du même visiteur : le total estimé corrigé est ${corr} au lieu de ${init} (écart ${formatValue(comparison.delta, unitFor(comparison.delta))}, ${formatPercent(comparison.deltaPercent)} par rapport au total initial). ${rankingNote}`;
}

function resolveOptions(options) {
  if (options === null || typeof options !== "object") invalid("« options » doit être un objet.", "options");
  for (const key of ["caseId", "sourceRevision"]) {
    const value = options[key];
    if (value !== undefined && value !== null && (typeof value !== "string" || value.trim() === "")) {
      invalid(`« options.${key} » doit être une chaîne non vide.`, `options.${key}`);
    }
  }
  return { caseId: options.caseId ?? null, sourceRevision: options.sourceRevision ?? null };
}

/**
 * Rejoue un classement par votes `{ ruleType: "rank_dedupe_votes", items, records, config? }`.
 * @param {object} input
 * @param {{ caseId?: string, sourceRevision?: string }} [options]
 * @returns {{ sourceDataPreserved, rule, anomaly, ignoredRecords, ranking, comparison, reproducibility }}
 */
export function replayRanking(input, options = {}) {
  if (!isPlainObject(input)) invalid("Le corps doit être un objet { ruleType, items, records, config? }.", "body");
  rejectUnknownKeys(input, INPUT_KEYS, "");
  if (input.ruleType !== RANKING_RULE_TYPE) {
    invalid(`« ruleType » doit valoir « ${RANKING_RULE_TYPE} ».`, "ruleType");
  }
  const opts = resolveOptions(options);

  // Rejet de NaN, ±Infinity, undefined, objets non simples… avec chemin précis.
  const canonicalSource = { items: input.items, records: input.records };
  if (input.config !== undefined) canonicalSource.config = input.config;
  const fingerprintBefore = canonicalize(canonicalSource);

  const config = resolveRankingConfig(input.config);
  validateItems(input.items);
  validateVotes(input.records);

  const items = structuredClone(input.items);
  const votesSorted = structuredClone(input.records).sort(compareVotes);
  const itemsSortedById = [...items].sort((a, b) => compareCodePoints(a.id, b.id));
  const titleById = new Map(items.map((item) => [item.id, item.title]));

  // 1) Votes sur pièces inconnues : ignorés avant et après correction.
  const ignoredRecords = [];
  const valid = [];
  for (const v of votesSorted) {
    if (titleById.has(v.exhibitId)) {
      valid.push(v);
      continue;
    }
    ignoredRecords.push({
      recordId: v.voteId,
      issue: "unknown_item",
      reason: `Le vote ${v.voteId} porte sur la pièce « ${v.exhibitId} », absente de la liste des pièces : il est ignoré avant et après correction.`,
      record: v,
    });
  }

  // 2) Déduplication (peerId, exhibitId) : le premier vote dans l'ordre canonique est conservé.
  const canonicalByKey = new Map();
  const kept = [];
  const faultyRecords = [];
  const referenceIds = new Set();
  const affectedReferenceRecords = [];
  for (const v of valid) {
    const key = canonicalize([v.peerId, v.exhibitId]);
    const canonical = canonicalByKey.get(key);
    if (!canonical) {
      canonicalByKey.set(key, v);
      kept.push(v);
      continue;
    }
    const title = titleById.get(v.exhibitId);
    faultyRecords.push({
      recordId: v.voteId,
      issue: "duplicate",
      duplicateOf: canonical.voteId,
      reason: `Vote répété du visiteur ${v.peerId} pour « ${title} » : le premier vote (${canonical.voteId}) est conservé, celui-ci est exclu du classement corrigé.`,
      excludedValue: 1,
      record: v,
    });
    if (!referenceIds.has(canonical.voteId)) {
      referenceIds.add(canonical.voteId);
      affectedReferenceRecords.push({
        recordId: canonical.voteId,
        role: "canonical",
        note: `Vote canonique conservé (premier vote du visiteur ${canonical.peerId} pour « ${title} »).`,
        value: 1,
        record: canonical,
      });
    }
  }

  // 3) Classements avant (tous les votes valides) et après (sans doublons).
  const before = rank(items, valid);
  const after = rank(items, kept);
  const ranking = { before, after, changed: rankingChanged(before, after) };

  // 4) Comparaison chiffrée.
  const initialValue = valid.length;
  const estimatedCorrectedValue = kept.length;
  const comparison = {
    initialValue,
    estimatedCorrectedValue,
    delta: estimatedCorrectedValue - initialValue,
    deltaPercent: initialValue === 0 ? null : round2(((estimatedCorrectedValue - initialValue) / initialValue) * 100),
    percentBase: "initial",
    unit: config.unit,
    initialRecordCount: initialValue,
    correctedRecordCount: estimatedCorrectedValue,
    impactExplanation: "",
  };
  comparison.impactExplanation = buildImpactExplanation(faultyRecords, comparison, ranking);

  // 5) Empreinte déterministe (sans horodatage, indépendante de l'ordre d'entrée).
  const strip = (rows) => rows.map(({ exhibitId, count, rank: r }) => ({ exhibitId, count, rank: r }));
  const proofHash = computeProofHash({
    engineVersion: ENGINE_VERSION,
    ruleType: RANKING_RULE_TYPE,
    caseId: opts.caseId,
    config,
    items: itemsSortedById,
    records: votesSorted,
    result: {
      initialValue,
      estimatedCorrectedValue,
      faultyRecordIds: faultyRecords.map((f) => f.recordId).sort(compareCodePoints),
      before: strip(before),
      after: strip(after),
    },
  });

  const summary = faultyRecords.length
    ? `${faultyRecords.length} ${plural(faultyRecords.length, "vote en double détecté", "votes en double détectés")} : ${faultyRecords
        .map((f) => `${f.recordId} duplique ${f.duplicateOf} (visiteur ${f.record.peerId}, pièce ${f.record.exhibitId})`)
        .join(" ; ")}.`
    : "Aucun vote en double détecté sur (peerId, exhibitId).";

  return structuredClone({
    sourceDataPreserved: fingerprintBefore === canonicalize(canonicalSource),
    rule: { ruleType: RANKING_RULE_TYPE, label: RANKING_LABEL, description: DETECTION_RULE, config },
    anomaly: {
      type: "duplicate",
      severity: severityOf(faultyRecords.length, comparison.deltaPercent),
      summary,
      detectionRule: DETECTION_RULE,
      faultyRecords,
      affectedReferenceRecords,
    },
    ignoredRecords,
    ranking,
    comparison,
    reproducibility: {
      proofHash,
      sourceRevision: opts.sourceRevision ?? `votes-${proofHash.slice(0, 16)}`,
      engineVersion: ENGINE_VERSION,
    },
  });
}
