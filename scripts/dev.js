/**
 * Démarre ensemble le microservice autonome Data Detective (port 4000 par défaut)
 * et l'application de démonstration « Musée des réussites de l'Humanité (2006–2046) »
 * (port 3000 par défaut).
 */
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serviceHost = process.env.HOST ?? "127.0.0.1";
const servicePort = process.env.PORT ?? "4000";
const appHost = process.env.APP_HOST ?? "127.0.0.1";
const appPort = process.env.APP_PORT ?? "3000";
const serviceUrl = process.env.SERVICE_URL ?? `http://${serviceHost}:${servicePort}`;

const serviceChild = spawn(
  process.execPath,
  ["--no-warnings=ExperimentalWarning", resolve(ROOT_DIR, "packages/service/src/server.js")],
  {
    cwd: ROOT_DIR,
    stdio: "inherit",
    env: { ...process.env, HOST: serviceHost, PORT: String(servicePort) },
  },
);

const webChild = spawn(
  process.execPath,
  [resolve(ROOT_DIR, "packages/web/server.js")],
  {
    cwd: ROOT_DIR,
    stdio: "inherit",
    env: { ...process.env, APP_HOST: appHost, APP_PORT: String(appPort), SERVICE_URL: serviceUrl },
  },
);

console.log(`[dev] Application Musée : http://${appHost}:${appPort}`);
console.log(`[dev] Microservice autonome : ${serviceUrl}`);

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of [webChild, serviceChild]) {
    if (!child.killed) {
      try {
        child.kill(signal);
      } catch {
        /* ignore */
      }
    }
  }
  setTimeout(() => process.exit(0), 500).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

for (const [name, child] of [
  ["service", serviceChild],
  ["web", webChild],
]) {
  child.on("exit", (code, signal) => {
    if (!shuttingDown) {
      console.error(`[dev] Le processus « ${name} » s'est arrêté (code=${code}, signal=${signal}).`);
      shutdown("SIGTERM");
      process.exitCode = code ?? 1;
    }
  });
}
