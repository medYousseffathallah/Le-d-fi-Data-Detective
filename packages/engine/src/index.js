/**
 * @data-detective/engine — moteur pur et déterministe.
 *
 * Ce point d'entrée n'importe JAMAIS le jeu de démonstration : celui-ci est
 * exposé séparément via « @data-detective/engine/adapters/museum-demo ».
 */
export { ENGINE_VERSION } from "./version.js";
export { EngineValidationError } from "./errors.js";
export { canonicalize, computeProofHash } from "./canonical.js";
export { assertDataSourceAdapter, deepFreeze } from "./adapter.js";
export { ANOMALY_TYPE_BY_RULE, DEFAULT_RULE_CONFIG, MAX_RECORDS, RULE_TYPES } from "./rules.js";
export { computeProof, replayCase, replayCustom } from "./replay.js";
export { replayRanking } from "./ranking.js";
