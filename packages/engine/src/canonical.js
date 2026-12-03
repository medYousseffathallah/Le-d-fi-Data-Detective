import { createHash } from "node:crypto";
import { EngineValidationError } from "./errors.js";

function fail(message, path) {
  throw new EngineValidationError(message, { field: path, reason: "NON_CANONICAL_VALUE" });
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function serialize(value, path, stack) {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) {
        fail(`Valeur numérique non finie (${String(value)}) interdite en JSON canonique.`, path);
      }
      // Normalisation -0 -> 0 (JSON.stringify(-0) donne déjà "0", mais on l'explicite).
      return Object.is(value, -0) ? "0" : JSON.stringify(value);
    case "undefined":
      return fail("Valeur `undefined` interdite en JSON canonique.", path);
    case "function":
      return fail("Fonction interdite en JSON canonique.", path);
    case "symbol":
      return fail("Symbole interdit en JSON canonique.", path);
    case "bigint":
      return fail("BigInt interdit en JSON canonique.", path);
    default:
      break;
  }

  if (stack.has(value)) fail("Référence circulaire interdite en JSON canonique.", path);

  if (Array.isArray(value)) {
    stack.add(value);
    const parts = [];
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.hasOwn(value, i)) fail("Tableau à trous interdit en JSON canonique.", `${path}[${i}]`);
      parts.push(serialize(value[i], `${path}[${i}]`, stack));
    }
    stack.delete(value);
    return `[${parts.join(",")}]`;
  }

  if (!isPlainObject(value)) {
    fail("Seuls les objets simples, tableaux et primitives JSON sont acceptés.", path);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    fail("Clé symbole interdite en JSON canonique.", path);
  }

  stack.add(value);
  // Tri lexicographique (ordre des unités de code UTF-16), identique pour clés numériques et textuelles.
  const keys = Object.keys(value).sort();
  const parts = keys.map((key) => {
    const childPath = path ? `${path}.${key}` : key;
    return `${JSON.stringify(key)}:${serialize(value[key], childPath, stack)}`;
  });
  stack.delete(value);
  return `{${parts.join(",")}}`;
}

/**
 * Sérialisation JSON canonique déterministe.
 * - tri récursif lexicographique de toutes les clés d'objets ;
 * - normalisation de -0 en 0 ;
 * - rejet explicite de NaN, ±Infinity, undefined, fonctions, symboles, BigInt,
 *   références circulaires et objets non simples (Date, Map, instances…).
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalize(value) {
  return serialize(value, "", new Set());
}

/**
 * Empreinte SHA-256 hexadécimale de `canonicalize(payload)`.
 * @param {unknown} payload
 * @returns {string}
 */
export function computeProofHash(payload) {
  return createHash("sha256").update(canonicalize(payload), "utf8").digest("hex");
}
