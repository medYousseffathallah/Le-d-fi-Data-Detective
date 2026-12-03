/**
 * Fabrique de stockage : SQLite (`node:sqlite`, défaut) avec repli JSON
 * atomique si le module `node:sqlite` ne peut pas être chargé.
 */
import { JsonStore } from "./json-store.js";
import { SqliteStore, loadSqliteModule } from "./sqlite-store.js";

export { JsonStore, SqliteStore };

function jsonFallbackPath(dataPath) {
  return /\.(sqlite3?|db)$/i.test(dataPath) ? dataPath.replace(/\.(sqlite3?|db)$/i, ".json") : `${dataPath}.json`;
}

/**
 * @param {{ driver?: "sqlite" | "json", dataPath: string, importSqlite?: () => Promise<{ DatabaseSync: Function }>, onWarning?: (message: string) => void }} options
 *   `importSqlite` et `onWarning` sont des points d'injection (tests, journalisation).
 */
export async function createStore({
  driver = "sqlite",
  dataPath,
  importSqlite = loadSqliteModule,
  onWarning = (message) => console.warn(message),
} = {}) {
  if (typeof dataPath !== "string" || dataPath.trim() === "") {
    throw new TypeError("createStore : « dataPath » est requis.");
  }
  if (driver === "json") return new JsonStore({ dataPath });
  if (driver !== "sqlite") throw new TypeError(`createStore : pilote inconnu « ${driver} » (attendu « sqlite » ou « json »).`);

  let DatabaseSync;
  try {
    ({ DatabaseSync } = await importSqlite());
    if (typeof DatabaseSync !== "function") throw new Error("DatabaseSync indisponible dans node:sqlite.");
  } catch (err) {
    const fallbackPath = jsonFallbackPath(dataPath);
    onWarning(
      `[data-detective] node:sqlite indisponible (${err?.message ?? err}) : repli sur le stockage JSON atomique (${fallbackPath}).`,
    );
    return new JsonStore({ dataPath: fallbackPath });
  }
  return new SqliteStore({ dataPath, DatabaseSync });
}
