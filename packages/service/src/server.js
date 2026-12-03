/**
 * Point d'entrée autonome du microservice Data Detective.
 *   npm run start:service   (depuis la racine)
 *   npm start               (depuis packages/service)
 */
import { createServer } from "node:http";
import { createService } from "./app.js";
import { loadAdapter, loadConfig } from "./config.js";
import { createStore } from "./store/index.js";

const SHUTDOWN_TIMEOUT_MS = 5000;

async function main() {
  const config = loadConfig();
  const adapter = await loadAdapter(config);
  const storage = await createStore({ driver: config.storageDriver, dataPath: config.dataPath });
  const service = createService({ adapter, storage, corsOrigin: config.corsOrigin });
  const server = createServer(service.handler);

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[data-detective] ${signal} reçu : arrêt du service…`);
    const force = setTimeout(() => {
      console.error("[data-detective] arrêt forcé après délai dépassé.");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    server.close(async (err) => {
      try {
        await service.close();
      } catch (closeErr) {
        console.error("[data-detective] erreur à la fermeture du stockage :", closeErr);
        process.exitCode = 1;
      }
      if (err) {
        console.error("[data-detective] erreur à la fermeture du serveur :", err);
        process.exitCode = 1;
      }
      console.log("[data-detective] service arrêté proprement.");
      process.exit();
    });
    server.closeAllConnections();
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));

  server.on("error", async (err) => {
    console.error(`[data-detective] impossible d'écouter sur ${config.host}:${config.port} :`, err.message);
    await service.close().catch(() => {});
    process.exit(1);
  });

  server.listen(config.port, config.host, () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : config.port;
    const host = config.host.includes(":") ? `[${config.host}]` : config.host;
    console.log(
      `[data-detective] service à l'écoute sur http://${host}:${port}/api/v1 ` +
        `(stockage ${storage.getDriverName()} : ${storage.dataPath ?? config.dataPath}, adaptateur ${adapter.id}@${adapter.version})`,
    );
  });
}

main().catch((err) => {
  console.error("[data-detective] échec du démarrage :", err?.message ?? err);
  process.exit(1);
});
