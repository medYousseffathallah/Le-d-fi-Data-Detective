import { EngineValidationError } from "./errors.js";

/**
 * Gèle récursivement un objet ou un tableau (et tout ce qu'il contient).
 * Les primitives sont renvoyées telles quelles. Tolère les références partagées.
 * @template T
 * @param {T} value
 * @returns {Readonly<T>}
 */
export function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze(value[key], seen);
  }
  return Object.freeze(value);
}

const REQUIRED_STRINGS = ["id", "version"];
const REQUIRED_METHODS = ["getDatasetMetadata", "listCases", "getCaseSnapshot"];

/**
 * Vérifie qu'un objet respecte l'interface `DataSourceAdapter` :
 * `id` et `version` (chaînes non vides), `getDatasetMetadata`, `listCases`,
 * `getCaseSnapshot` (fonctions). Renvoie l'adaptateur s'il est conforme.
 * @param {unknown} adapter
 * @returns {object}
 * @throws {EngineValidationError}
 */
export function assertDataSourceAdapter(adapter) {
  if (adapter === null || typeof adapter !== "object") {
    throw new EngineValidationError("L'adaptateur de données doit être un objet.", { field: "adapter" });
  }
  for (const field of REQUIRED_STRINGS) {
    if (typeof adapter[field] !== "string" || adapter[field].trim() === "") {
      throw new EngineValidationError(
        `L'adaptateur de données doit exposer « ${field} » (chaîne non vide).`,
        { field },
      );
    }
  }
  for (const method of REQUIRED_METHODS) {
    if (typeof adapter[method] !== "function") {
      throw new EngineValidationError(
        `L'adaptateur de données doit implémenter la méthode « ${method}() ».`,
        { field: method },
      );
    }
  }
  return adapter;
}
