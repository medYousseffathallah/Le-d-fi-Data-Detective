/**
 * Configuration du microservice autonome (variables d'environnement) et
 * chargement de l'adaptateur de données (`DataSourceAdapter`).
 */
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assertDataSourceAdapter } from "../../engine/src/index.js";
import { createMuseumDemoAdapter } from "../../engine/src/datasets/museum-demo-adapter.js";

export const STORAGE_DRIVERS = Object.freeze(["sqlite", "json"]);

const DEFAULT_DATA_PATHS = Object.freeze({
  sqlite: "./data/decisions.sqlite",
  json: "./data/decisions.json",
});

function readString(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === null) return fallback;
  const value = String(raw).trim();
  return value === "" ? fallback : value;
}

function parsePort(raw) {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Configuration invalide : PORT doit être un entier entre 0 et 65535 (reçu « ${raw} »).`);
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Configuration invalide : PORT doit être un entier entre 0 et 65535 (reçu « ${raw} »).`);
  }
  return port;
}

/**
 * Lit la configuration depuis l'environnement.
 * @param {Record<string, string | undefined>} [env=process.env]
 * @returns {{ port: number, host: string, storageDriver: "sqlite" | "json", dataPath: string, corsOrigin: string, adapterModule: string }}
 */
export function loadConfig(env = process.env) {
  const port = parsePort(readString(env, "PORT", "4000"));
  const host = readString(env, "HOST", "127.0.0.1");
  const storageDriver = readString(env, "STORAGE_DRIVER", "sqlite").toLowerCase();
  if (!STORAGE_DRIVERS.includes(storageDriver)) {
    throw new Error(
      `Configuration invalide : STORAGE_DRIVER doit valoir ${STORAGE_DRIVERS.map((d) => `« ${d} »`).join(" ou ")} (reçu « ${storageDriver} »).`,
    );
  }
  const dataPath = resolve(readString(env, "DATA_PATH", DEFAULT_DATA_PATHS[storageDriver]));
  const corsOrigin = readString(env, "CORS_ORIGIN", "*");
  const adapterModule = readString(env, "ADAPTER_MODULE", "");
  return Object.freeze({ port, host, storageDriver, dataPath, corsOrigin, adapterModule });
}

/**
 * Convertit un chemin (absolu ou relatif, y compris « C:\… » sous Windows) en
 * URL `file://` importable ; laisse intacts les spécificateurs de paquets.
 * @param {string} spec
 */
export function toImportSpecifier(spec) {
  return isAbsolute(spec) || spec.startsWith(".") ? pathToFileURL(resolve(spec)).href : spec;
}

/**
 * Charge l'adaptateur de données. Sans `ADAPTER_MODULE`, renvoie l'adaptateur
 * de démonstration Musée. Sinon importe le module, appelle `createAdapter(config)`
 * (ou utilise `default`, objet ou fabrique) puis valide l'interface.
 * @param {{ adapterModule?: string }} [config]
 */
export async function loadAdapter(config = {}) {
  const spec = typeof config.adapterModule === "string" ? config.adapterModule.trim() : "";
  if (spec === "") return assertDataSourceAdapter(createMuseumDemoAdapter());

  const mod = await import(toImportSpecifier(spec));
  let adapter;
  if (typeof mod.createAdapter === "function") {
    adapter = await mod.createAdapter(config);
  } else if (typeof mod.default === "function") {
    adapter = await mod.default(config);
  } else if (mod.default !== undefined) {
    adapter = mod.default;
  } else {
    throw new Error(
      `Le module d'adaptateur « ${spec} » doit exporter « createAdapter(config) » ou un export par défaut.`,
    );
  }
  return assertDataSourceAdapter(adapter);
}
