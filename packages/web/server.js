/**
 * Serveur de l'application de démonstration « Musée des réussites de l'Humanité (2006–2046) ».
 *
 * - Sert les fichiers statiques de `public/` (protection anti path-traversal, types MIME explicites).
 * - Proxy transparent `/api/*` → `${SERVICE_URL}/api/*` (méthode, corps, en-têtes utiles).
 * - Zéro dépendance externe : `node:http`, `node:https`, `node:fs`, `node:path`.
 *
 * Variables d'environnement :
 *   APP_PORT    (défaut 3000)
 *   APP_HOST    (défaut 127.0.0.1)
 *   SERVICE_URL (défaut http://127.0.0.1:4000)
 */
import http from "node:http";
import https from "node:https";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
});

/** En-têtes de requête relayés vers le microservice. */
const FORWARDED_REQUEST_HEADERS = ["content-type", "content-length", "idempotency-key", "accept", "x-request-id"];
/** En-têtes de réponse du microservice relayés au navigateur. */
const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "location",
  "idempotent-replayed",
  "x-request-id",
  "allow",
  "cache-control",
];

const SECURITY_HEADERS = Object.freeze({
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
});

const UPSTREAM_TIMEOUT_MS = 15_000;

/** Lit la configuration depuis l'environnement. */
export function readConfig(env = process.env) {
  const port = Number.parseInt(env.APP_PORT ?? "3000", 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`APP_PORT invalide : « ${env.APP_PORT} »`);
  }
  const serviceUrl = new URL(env.SERVICE_URL || "http://127.0.0.1:4000");
  if (serviceUrl.protocol !== "http:" && serviceUrl.protocol !== "https:") {
    throw new Error(`SERVICE_URL doit utiliser http ou https : « ${env.SERVICE_URL} »`);
  }
  return {
    port,
    host: env.APP_HOST || "127.0.0.1",
    serviceUrl,
  };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, extraHeaders = {}) {
  const body = `${text}\n`;
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

/**
 * Résout un chemin d'URL vers un fichier de `public/` en refusant toute sortie du dossier.
 * Renvoie `null` si le chemin est invalide ou hors périmètre.
 */
export function resolveStaticPath(urlPathname, publicDir = PUBLIC_DIR) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const relative = decoded.endsWith("/") ? `${decoded}index.html` : decoded;
  const root = path.resolve(publicDir);
  const target = path.resolve(root, `.${path.posix.normalize(`/${relative}`)}`);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  // Aucun segment caché (ex. `.env`, `.git`).
  if (path.relative(root, target).split(path.sep).some((segment) => segment.startsWith("."))) return null;
  return target;
}

async function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "Méthode non autorisée.", { Allow: "GET, HEAD" });
    return;
  }
  const filePath = resolveStaticPath(pathname);
  if (!filePath) {
    sendText(res, 400, "Chemin invalide.");
    return;
  }
  const mime = MIME_TYPES[path.extname(filePath).toLowerCase()];
  let info;
  try {
    info = await stat(filePath);
  } catch {
    info = null;
  }
  if (!info || !info.isFile() || !mime) {
    sendText(res, 404, "Ressource introuvable.");
    return;
  }
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": mime,
    "Content-Length": info.size,
    "Cache-Control": "no-cache",
    "Last-Modified": info.mtime.toUTCString(),
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

function upstreamUnavailable(res, serviceUrl, cause) {
  sendJson(res, 502, {
    error: {
      code: "UPSTREAM_UNAVAILABLE",
      message: `Le microservice Data Detective est injoignable (${serviceUrl.origin}). Démarrez-le avec « npm run start:service ».`,
      details: { serviceUrl: serviceUrl.origin, cause: cause?.code || cause?.message || "unknown" },
    },
  });
}

function proxyApi(req, res, serviceUrl) {
  const incoming = new URL(req.url, "http://localhost");
  const basePath = serviceUrl.pathname.replace(/\/+$/, "");
  const target = new URL(serviceUrl.origin);
  target.pathname = `${basePath}${incoming.pathname}`;
  target.search = incoming.search;

  const headers = { host: target.host };
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = req.headers[name];
    if (value !== undefined) headers[name] = value;
  }
  if (req.headers["transfer-encoding"] && headers["content-length"] === undefined) {
    headers["transfer-encoding"] = "chunked";
  }

  const transport = target.protocol === "https:" ? https : http;
  const upstreamReq = transport.request(target, { method: req.method, headers, timeout: UPSTREAM_TIMEOUT_MS }, (upstreamRes) => {
    const responseHeaders = { ...SECURITY_HEADERS };
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = upstreamRes.headers[name];
      if (value !== undefined) responseHeaders[name] = value;
    }
    if (upstreamRes.headers["content-length"] !== undefined) {
      responseHeaders["content-length"] = upstreamRes.headers["content-length"];
    }
    if (!responseHeaders["cache-control"]) responseHeaders["cache-control"] = "no-store";
    res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
    upstreamRes.pipe(res);
    upstreamRes.on("error", () => res.destroy());
  });

  upstreamReq.on("timeout", () => upstreamReq.destroy(Object.assign(new Error("Upstream timeout"), { code: "ETIMEDOUT" })));
  upstreamReq.on("error", (error) => upstreamUnavailable(res, serviceUrl, error));
  req.on("aborted", () => upstreamReq.destroy());
  req.pipe(upstreamReq);
}

/** Crée le serveur HTTP de l'application (sans l'écouter). */
export function createWebServer({ serviceUrl }) {
  return http.createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      sendText(res, 400, "Requête invalide.");
      return;
    }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      proxyApi(req, res, serviceUrl);
      return;
    }
    serveStatic(req, res, pathname).catch(() => {
      if (!res.headersSent) sendText(res, 500, "Erreur interne.");
      else res.destroy();
    });
  });
}

function start() {
  const config = readConfig();
  const server = createWebServer(config);
  server.listen(config.port, config.host, () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : config.port;
    console.log(`[web] Musée des réussites de l'Humanité (2006–2046) — jeu de démonstration`);
    console.log(`[web] Application : http://${config.host}:${port}`);
    console.log(`[web] Proxy /api/* → ${config.serviceUrl.origin}${config.serviceUrl.pathname.replace(/\/+$/, "")}/api/*`);
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[web] ${signal} reçu : arrêt propre en cours…`);
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => {
      server.closeAllConnections();
      process.exit(0);
    }, 3000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) start();
