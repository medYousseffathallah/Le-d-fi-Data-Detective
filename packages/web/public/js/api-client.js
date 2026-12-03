/**
 * Client HTTP du microservice Data Detective (ES2022, zéro dépendance).
 *
 * Base API :
 *   1. `?serviceUrl=https://...` dans l'URL de la page,
 *   2. sinon `window.__DATA_DETECTIVE_SERVICE_URL__`,
 *   3. sinon même origine (`''`) via le proxy `/api/*` du serveur web.
 */

export class ApiError extends Error {
  constructor({ status, code, message, details, requestId }) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details ?? null;
    this.requestId = requestId ?? null;
  }
}

/** Détermine la base API à utiliser (sans barre oblique finale). */
export function resolveServiceBase(locationSearch = globalThis.location?.search ?? "") {
  const fromQuery = new URLSearchParams(locationSearch).get("serviceUrl");
  const fromGlobal = globalThis.__DATA_DETECTIVE_SERVICE_URL__;
  const candidate = (fromQuery || fromGlobal || "").trim();
  if (!candidate) return "";
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

/** Normalise un texte libre : NFC + espaces multiples réduits à un seul + trim. */
export function normalizeText(value) {
  return String(value ?? "").normalize("NFC").replace(/\s+/gu, " ").trim();
}

/**
 * Normalisation de comparaison, identique à celle du microservice pour la déduplication
 * (NFC, espaces réduits, trim, minuscules).
 */
export function normalizeForKey(value) {
  return normalizeText(value).toLowerCase();
}

/** Longueur en points de code (identique au contrôle du microservice). */
export function charLength(value) {
  return [...String(value ?? "")].length;
}

/* ---------- SHA-256 pur JS (déterministe, disponible même hors contexte sécurisé) ---------- */

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 hexadécimal d'une chaîne UTF-8. */
export function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
    h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

/**
 * Clé d'idempotence déterministe pour un formulaire de décision :
 * inclut la dernière décision connue (`baseDecisionId`) afin de dédupliquer
 * les doubles-clics tout en autorisant un retour arrière (`A -> B -> A`).
 */
export function computeIdempotencyKey({ caseId, baseDecisionId = "initial", decision, reason, actor }) {
  const canonical = JSON.stringify([
    String(caseId),
    String(baseDecisionId || "initial"),
    String(decision),
    normalizeForKey(reason),
    normalizeForKey(actor),
  ]);
  return `dd-${sha256Hex(canonical).slice(0, 40)}`;
}

/* ---------- Formatage français déterministe (aligné sur le moteur) ---------- */

/** « 3 400 », « 33,33 », « -850 » (espace simple comme séparateur de milliers). */
export function formatNumber(value, { minDecimals = 0 } = {}) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const rounded = Math.round(Number(value) * 100) / 100;
  const negative = rounded < 0 && !Object.is(rounded, -0);
  const [intPart, decPart] = Math.abs(rounded).toFixed(2).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  let decimals = decPart.replace(/0+$/, "");
  while (decimals.length < minDecimals) decimals += "0";
  return `${negative ? "-" : ""}${grouped}${decimals ? `,${decimals}` : ""}`;
}

/** « 3 400 M » */
export function formatValue(value, unit = "M") {
  const formatted = formatNumber(value);
  return unit && formatted !== "—" ? `${formatted} ${unit}` : formatted;
}

/** « -850 M », « +70 M » */
export function formatSignedValue(value, unit = "M") {
  if (value === null || value === undefined) return "—";
  return `${value > 0 ? "+" : ""}${formatValue(value, unit)}`;
}

/** « -25,0 % », « +33,33 % » (au moins une décimale). */
export function formatPercent(value) {
  if (value === null || value === undefined) return "non calculable";
  return `${value > 0 ? "+" : ""}${formatNumber(value, { minDecimals: 1 })} %`;
}

const DATE_FORMATTER = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "medium" });

/** « 3 décembre 2026 à 22:10:08 » */
export function formatDateTime(iso) {
  if (!iso) return "date inconnue";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : DATE_FORMATTER.format(date);
}

/* ---------- Lecture défensive des enregistrements de décision ---------- */

/** Horodatage d'une décision, quel que soit le nom de champ retenu par le stockage. */
export function decisionTimestamp(record) {
  return record?.createdAt ?? record?.recordedAt ?? record?.decidedAt ?? record?.timestamp ?? null;
}

/** Valeur `"accepted" | "flagged"` d'une décision. */
export function decisionValue(record) {
  if (!record) return null;
  return typeof record.decision === "string" ? record.decision : record.decision?.decision ?? record.status ?? null;
}

/** Extrait l'enregistrement de décision d'une réponse POST. */
export function unwrapDecision(body) {
  if (!body || typeof body !== "object") return null;
  if (body.decision && typeof body.decision === "object") return body.decision;
  if (body.record && typeof body.record === "object") return body.record;
  return body;
}

/* ---------- Client ---------- */

export function createApiClient({ baseUrl = resolveServiceBase(), fetchImpl = globalThis.fetch.bind(globalThis) } = {}) {
  const base = String(baseUrl).replace(/\/+$/, "");

  async function request(path, { method = "GET", body, headers = {}, signal } = {}) {
    const init = { method, headers: { Accept: "application/json", ...headers }, signal };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, init);
    } catch (cause) {
      throw new ApiError({
        status: 0,
        code: "NETWORK_ERROR",
        message: "Impossible de joindre le microservice Data Detective.",
        details: { cause: cause?.message ?? String(cause) },
      });
    }
    const requestId = response.headers.get("X-Request-Id");
    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      const error = payload?.error ?? {};
      throw new ApiError({
        status: response.status,
        code: error.code ?? `HTTP_${response.status}`,
        message: error.message ?? `Réponse inattendue du microservice (HTTP ${response.status}).`,
        details: error.details,
        requestId,
      });
    }
    return {
      status: response.status,
      body: payload,
      requestId,
      location: response.headers.get("Location"),
      idempotentReplayed: response.headers.get("Idempotent-Replayed") === "true",
    };
  }

  const enc = encodeURIComponent;
  const getBody = async (path) => (await request(path)).body;

  return Object.freeze({
    baseUrl: base,
    request,
    health: () => getBody("/api/v1/health"),
    cases: () => getBody("/api/v1/cases"),
    proof: (caseId) => getBody(`/api/v1/cases/${enc(caseId)}/proof`),
    replay: async (caseId) => (await request(`/api/v1/cases/${enc(caseId)}/replay`, { method: "POST", body: {} })).body,
    caseDecisions: (caseId) => getBody(`/api/v1/cases/${enc(caseId)}/decisions`),
    allDecisions: ({ caseId } = {}) => getBody(`/api/v1/decisions${caseId ? `?caseId=${enc(caseId)}` : ""}`),
    /**
     * Enregistre une décision. Renvoie `{ status, created, deduplicated, record, body, location, requestId, idempotencyKey }`.
     */
    async submitDecision(caseId, { decision, reason, actor }, { idempotencyKey, baseDecisionId = "initial" } = {}) {
      // Le motif est envoyé tel que saisi (seulement rogné) : le journal conserve le motif exact.
      const payload = { decision, reason: String(reason ?? "").normalize("NFC").trim(), actor: normalizeText(actor) || undefined };
      const key =
        idempotencyKey ?? computeIdempotencyKey({ caseId, baseDecisionId, decision, reason: payload.reason, actor: payload.actor ?? "" });
      const result = await request(`/api/v1/cases/${enc(caseId)}/decisions`, {
        method: "POST",
        body: payload,
        headers: { "Idempotency-Key": key },
      });
      const deduplicated = result.body?.deduplicated === true || result.idempotentReplayed;
      return {
        ...result,
        created: result.status === 201 && !deduplicated,
        deduplicated,
        record: unwrapDecision(result.body),
        idempotencyKey: key,
      };
    },
  });
}
