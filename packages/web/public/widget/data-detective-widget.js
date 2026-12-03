/*!
 * Data Detective — widget embarquable autonome (zéro dépendance, Shadow DOM isolé).
 *
 * Utilisation déclarative :
 *   <script src="https://musee.example/widget/data-detective-widget.js"></script>
 *   <data-detective-badge service-url="http://127.0.0.1:4000" case-id="case-dup-arnm"></data-detective-badge>
 *
 * Utilisation programmatique :
 *   const handle = window.DataDetectiveWidget.mount(element, {
 *     serviceUrl: "http://127.0.0.1:4000",
 *     caseId: "case-dup-arnm",
 *     onDecision: ({ caseId, deduplicated, record, summary }) => { ... },
 *   });
 *   handle.refresh(); handle.destroy();
 *
 * Événement émis (bubbles + composed) : `data-detective:decision` avec le même `detail`.
 * Script classique (pas d'import/export) : fonctionne aussi bien via <script> que via import dynamique.
 */
(() => {
  "use strict";

  const TAG = "data-detective-badge";
  const DEFAULT_ACTOR = "Jury BGH";
  const STATUS_LABELS = { unreviewed: "En attente de contrôle", accepted: "Correction validée", flagged: "Anomalie à vérifier" };
  const DECISION_LABELS = { accepted: "Correction acceptée", flagged: "Anomalie laissée à vérifier" };

  /* ---------- Utilitaires ---------- */

  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

  const normalizeText = (value) => String(value ?? "").normalize("NFC").replace(/\s+/gu, " ").trim();
  /** Normalisation de comparaison identique à celle du microservice (déduplication). */
  const normalizeForKey = (value) => normalizeText(value).toLowerCase();
  const charLength = (value) => [...String(value ?? "")].length;

  function formatNumber(value, minDecimals = 0) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
    const rounded = Math.round(Number(value) * 100) / 100;
    const negative = rounded < 0;
    const [intPart, decPart] = Math.abs(rounded).toFixed(2).split(".");
    let decimals = decPart.replace(/0+$/, "");
    while (decimals.length < minDecimals) decimals += "0";
    return `${negative ? "-" : ""}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, " ")}${decimals ? `,${decimals}` : ""}`;
  }
  const formatValue = (value, unit = "M") => (value === null || value === undefined ? "—" : `${formatNumber(value)} ${unit}`);
  const formatSigned = (value, unit = "M") => (value === null || value === undefined ? "—" : `${value > 0 ? "+" : ""}${formatValue(value, unit)}`);
  const formatPercent = (value) => (value === null || value === undefined ? "non calculable" : `${value > 0 ? "+" : ""}${formatNumber(value, 1)} %`);
  const formatDate = (iso) => {
    const date = new Date(iso);
    return iso && !Number.isNaN(date.getTime())
      ? new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "medium" }).format(date)
      : "date inconnue";
  };
  const decisionOf = (record) => (typeof record?.decision === "string" ? record.decision : record?.decision?.decision ?? null);
  const timestampOf = (record) => record?.createdAt ?? record?.recordedAt ?? record?.decidedAt ?? record?.timestamp ?? null;

  /** SHA-256 pur JS (identique à l'application musée) pour une clé d'idempotence déterministe. */
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  function sha256Hex(text) {
    const bytes = new TextEncoder().encode(text);
    const len = Math.ceil((bytes.length + 9) / 64) * 64;
    const data = new Uint8Array(len);
    data.set(bytes);
    data[bytes.length] = 0x80;
    const view = new DataView(data.buffer);
    view.setUint32(len - 8, Math.floor((bytes.length * 8) / 0x100000000));
    view.setUint32(len - 4, (bytes.length * 8) >>> 0);
    const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const r = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < len; o += 64) {
      for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(o + i * 4);
      for (let i = 16; i < 64; i += 1) {
        w[i] = (w[i - 16] + (r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 7] + (r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10))) >>> 0;
      }
      let [a, b, c, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i += 1) {
        const t1 = (hh + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
        const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }
    return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
  }
  const idempotencyKey = (caseId, baseDecisionId, decision, reason, actor) =>
    `dd-${sha256Hex(JSON.stringify([String(caseId), String(baseDecisionId || "initial"), String(decision), normalizeForKey(reason), normalizeForKey(actor)])).slice(0, 40)}`;

  /* ---------- Client HTTP minimal ---------- */

  function createClient(serviceUrl) {
    const base = String(serviceUrl ?? "").replace(/\/+$/, "");
    async function call(path, { method = "GET", body, headers = {} } = {}) {
      let response;
      try {
        response = await fetch(`${base}${path}`, {
          method,
          headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch {
        throw Object.assign(new Error("Microservice Data Detective injoignable."), { code: "NETWORK_ERROR", status: 0 });
      }
      const text = await response.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        const error = payload?.error ?? {};
        throw Object.assign(new Error(error.message ?? `HTTP ${response.status}`), { code: error.code, status: response.status, details: error.details });
      }
      return { status: response.status, body: payload, replayed: response.headers.get("Idempotent-Replayed") === "true" };
    }
    const enc = encodeURIComponent;
    return {
      cases: async () => (await call("/api/v1/cases")).body,
      proof: async (id) => (await call(`/api/v1/cases/${enc(id)}/proof`)).body,
      replay: async (id) => (await call(`/api/v1/cases/${enc(id)}/replay`, { method: "POST", body: {} })).body,
      history: async (id) => (await call(`/api/v1/cases/${enc(id)}/decisions`)).body,
      decide: (id, payload, key) => call(`/api/v1/cases/${enc(id)}/decisions`, { method: "POST", body: payload, headers: { "Idempotency-Key": key } }),
    };
  }

  /* ---------- Styles isolés ---------- */

  const STYLES = `
    :host { display: block; --ink:#121826; --muted:#475569; --line:#DCE2EA; --bg:#F6F7F9; --panel:#FFFFFF; --blue:#1D4ED8; --green:#0F766E; --amber:#B45309; --crimson:#B91C1C;
      color: var(--ink); font: 400 15px/1.5 "Plus Jakarta Sans", "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif; font-variant-numeric: tabular-nums; }
    * { box-sizing: border-box; }
    p, h2, h3, h4, ol, ul, dl { margin: 0; }
    .card { background: var(--panel); border: 1px solid var(--line); border-top: 4px solid var(--blue); border-radius: 12px; padding: 18px 20px; display: grid; gap: 10px; }
    .card[data-status="accepted"] { border-top-color: var(--green); }
    .card[data-status="flagged"] { border-top-color: var(--amber); }
    .top { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px 16px; align-items: flex-start; }
    h2 { font: 500 1.1rem/1.25 "IBM Plex Serif", Georgia, serif; }
    .scope, .muted { color: var(--muted); font-size: .88rem; }
    .value { font: 500 2.4rem/1 "IBM Plex Serif", Georgia, serif; letter-spacing: -.02em; white-space: nowrap; }
    .badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: .78rem; font-weight: 600; white-space: nowrap; background: #EEF3FE; color: var(--blue); border: 1px solid #CDD9FB; }
    .badge[data-status="accepted"] { background: #E7F4F2; color: var(--green); border-color: #BFE0DB; }
    .badge[data-status="flagged"] { background: #FDF3E6; color: var(--amber); border-color: #F1D4AE; }
    .badge[data-status="error"] { background: #FCECEC; color: var(--crimson); border-color: #EFC2C2; }
    button { font: 600 .92rem/1.2 inherit; font-family: inherit; min-height: 40px; padding: 9px 16px; border-radius: 6px; cursor: pointer; border: 1px solid var(--blue); background: var(--blue); color: #fff; }
    button.secondary { background: var(--panel); color: var(--blue); }
    button:disabled { opacity: .55; cursor: not-allowed; }
    button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 3px solid var(--blue); outline-offset: 2px; }
    @media (hover: hover) and (pointer: fine) { button:hover:not(:disabled) { filter: brightness(.92); } }
    .details { display: grid; gap: 14px; padding-top: 6px; border-top: 1px solid var(--line); }
    .details[hidden] { display: none; }
    h3 { font: 600 .95rem/1.3 inherit; font-family: inherit; }
    .box { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; display: grid; gap: 8px; font-size: .9rem; }
    ol.steps { padding-left: 1.2em; display: grid; gap: 4px; }
    code { font: .84em "JetBrains Mono", ui-monospace, Consolas, monospace; overflow-wrap: anywhere; }
    .ok { color: var(--green); font-weight: 600; }
    .faulty { border-left: 3px solid var(--crimson); padding-left: 10px; }
    .cmp { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .cmp strong { display: block; font: 500 1.5rem/1.2 "IBM Plex Serif", Georgia, serif; white-space: nowrap; }
    fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: 8px; }
    legend { font-weight: 600; margin-bottom: 6px; padding: 0; }
    label.choice { display: grid; grid-template-columns: auto 1fr; gap: 10px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; cursor: pointer; background: var(--panel); }
    label.choice input { margin-top: 3px; accent-color: var(--blue); }
    .field { display: grid; gap: 4px; }
    .field label { font-weight: 600; }
    input[type="text"], textarea { width: 100%; padding: 8px 10px; border: 1px solid #C3CCD8; border-radius: 6px; font: inherit; color: inherit; background: var(--panel); }
    textarea { min-height: 72px; resize: vertical; }
    .msg:empty { display: none; }
    .msg { padding: 8px 12px; border-radius: 6px; font-size: .88rem; background: #EEF3FE; color: #1E3A8A; }
    .msg[data-tone="success"] { background: #E7F4F2; color: #0B4F4A; }
    .msg[data-tone="error"] { background: #FCECEC; color: #7F1D1D; }
    ul.history { list-style: none; padding: 0; display: grid; gap: 6px; font-size: .86rem; }
    ul.history li { padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; }
    .demo { font-size: .78rem; color: var(--muted); }
    @media (max-width: 480px) { .cmp { grid-template-columns: 1fr; } }
    @media (prefers-reduced-motion: no-preference) { .details:not([hidden]) { animation: in 260ms cubic-bezier(0.16, 1, 0.3, 1); } }
    @keyframes in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  `;

  /* ---------- Custom Element ---------- */

  class DataDetectiveBadge extends HTMLElement {
    static get observedAttributes() {
      return ["service-url", "case-id"];
    }

    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._state = { summary: null, proof: null, replay: null, history: null, open: false, loadToken: 0, chain: Promise.resolve() };
    }

    get serviceUrl() {
      return this.getAttribute("service-url") ?? "";
    }

    get caseId() {
      return this.getAttribute("case-id") ?? "";
    }

    connectedCallback() {
      this._renderShell();
      this.refresh();
    }

    attributeChangedCallback(_name, oldValue, newValue) {
      if (oldValue !== newValue && this.isConnected && this.shadowRoot.childElementCount) {
        this._state = { ...this._state, summary: null, proof: null, replay: null, history: null };
        this._renderShell();
        this.refresh();
      }
    }

    _renderShell() {
      this.shadowRoot.innerHTML = `
        <style>${STYLES}</style>
        <article class="card" part="card" data-status="loading">
          <div class="top">
            <h2 data-ref="title">Data Detective</h2>
            <span class="badge" data-ref="status" data-status="loading">Chargement…</span>
          </div>
          <p class="scope" data-ref="scope"></p>
          <p class="value" data-ref="value" aria-live="polite">…</p>
          <p class="muted" data-ref="audit"></p>
          <div><button type="button" class="secondary" data-ref="toggle" aria-expanded="false">Vérifier la fiabilité</button></div>
          <div class="details" data-ref="details" hidden>
            <section aria-label="Origine et preuve" data-ref="proof"></section>
            <section aria-label="Rejouer l'anomalie et comparer">
              <h3>2. Rejouer l'anomalie et comparer</h3>
              <p style="margin:6px 0 8px"><button type="button" data-ref="replay-btn">Rejouer l'anomalie</button></p>
              <div data-ref="replay"></div>
            </section>
            <section aria-label="Décision et traçabilité">
              <h3>3. Décision et traçabilité</h3>
              <form data-ref="form" novalidate style="display:grid;gap:10px;margin-top:8px">
                <fieldset>
                  <legend>Que faire de ce résultat ?</legend>
                  <label class="choice"><input type="radio" name="decision" value="accepted" /><span><strong>Accepter la correction proposée</strong><br /><span class="muted" data-ref="eff-accepted"></span></span></label>
                  <label class="choice"><input type="radio" name="decision" value="flagged" /><span><strong>Laisser l'anomalie à vérifier</strong><br /><span class="muted" data-ref="eff-flagged"></span></span></label>
                </fieldset>
                <div class="field"><label for="dd-reason">Motif de la décision</label><textarea id="dd-reason" name="reason" required minlength="5" maxlength="1000"></textarea></div>
                <div class="field"><label for="dd-actor">Auteur / Jury</label><input id="dd-actor" name="actor" type="text" maxlength="120" value="${DEFAULT_ACTOR}" /></div>
                <div><button type="submit">Enregistrer la décision</button></div>
                <p class="msg" data-ref="msg" role="status" aria-live="polite"></p>
              </form>
              <h3 style="margin-top:12px">Historique du cas</h3>
              <div data-ref="history" style="margin-top:6px"></div>
            </section>
          </div>
          <p class="demo" data-ref="dataset"></p>
        </article>`;
      const root = this.shadowRoot;
      this._ref = (name) => root.querySelector(`[data-ref="${name}"]`);
      this._ref("toggle").addEventListener("click", () => this._toggle());
      this._ref("replay-btn").addEventListener("click", () => this._replay());
      this._ref("form").addEventListener("submit", (event) => this._submit(event));
    }

    _client() {
      return createClient(this.serviceUrl);
    }

    /** Recharge le résumé du cas (et la preuve / l'historique si le détail est ouvert). */
    async refresh() {
      if (!this.caseId || !this._ref) return;
      const token = ++this._state.loadToken;
      const client = this._client();
      try {
        const data = await client.cases();
        if (token !== this._state.loadToken) return;
        this._state.summary = (data?.cases ?? []).find((c) => c.caseId === this.caseId) ?? null;
        this._state.dataset = data?.dataset ?? null;
        if (!this._state.summary) throw Object.assign(new Error(`Cas inconnu : ${this.caseId}`), { code: "CASE_NOT_FOUND" });
        this._renderSummary();
        if (this._state.open) await this._loadDetails();
      } catch (error) {
        if (token !== this._state.loadToken) return;
        this._renderError(error);
      }
    }

    _renderError(error) {
      this._ref("status").dataset.status = "error";
      this._ref("status").textContent = "Indisponible";
      this._ref("value").textContent = "—";
      this._ref("audit").textContent = error.message;
      this.shadowRoot.querySelector(".card").dataset.status = "error";
    }

    _renderSummary() {
      const s = this._state.summary;
      const unit = s.unit ?? "M";
      const status = s.effectiveStatus ?? "unreviewed";
      this.shadowRoot.querySelector(".card").dataset.status = status;
      this._ref("title").textContent = s.title;
      this._ref("scope").textContent = s.galleryScope ?? "";
      this._ref("value").textContent = formatValue(s.effectiveValue ?? s.initialValue, unit);
      this._ref("status").dataset.status = status;
      this._ref("status").textContent = STATUS_LABELS[status] ?? status;
      const latest = s.latestDecision;
      this._ref("audit").textContent = latest
        ? `Valeur initiale conservée : ${formatValue(s.initialValue, unit)} (écart ${formatSigned(s.delta, unit)}, ${formatPercent(s.deltaPercent)} par rapport au résultat initial) · « ${latest.reason} » — ${latest.actor || "auteur non renseigné"}, ${formatDate(timestampOf(latest))}`
        : "Aucune décision enregistrée pour ce résultat.";
      this._ref("eff-accepted").textContent = `Le résultat affiché passe de ${formatValue(s.initialValue, unit)} à ${formatValue(s.estimatedCorrectedValue, unit)} ; la valeur initiale reste conservée dans l'historique.`;
      this._ref("eff-flagged").textContent = `Le résultat affiché reste ${formatValue(s.initialValue, unit)} avec le statut « Anomalie à vérifier » ; la décision est tracée.`;
      const ds = this._state.dataset;
      this._ref("dataset").textContent = ds ? `${ds.label}${ds.isDemoDataset ? " (données fictives)" : ""}` : "";
    }

    async _toggle() {
      this._state.open = !this._state.open;
      this._ref("details").hidden = !this._state.open;
      this._ref("toggle").setAttribute("aria-expanded", String(this._state.open));
      this._ref("toggle").textContent = this._state.open ? "Masquer le contrôle" : "Vérifier la fiabilité";
      if (this._state.open) await this._loadDetails();
    }

    async _loadDetails() {
      const client = this._client();
      const proofSlot = this._ref("proof");
      proofSlot.innerHTML = '<p class="muted">Chargement de la preuve…</p>';
      const [proof, history] = await Promise.allSettled([client.proof(this.caseId), client.history(this.caseId)]);
      if (proof.status === "fulfilled") {
        this._state.proof = proof.value;
        const p = proof.value;
        proofSlot.innerHTML = `
          <h3>1. Origine et preuve</h3>
          <div class="box" style="margin-top:8px">
            <p><strong>${esc(p.rule?.label)}</strong><br />${esc(p.rule?.description)}</p>
            ${p.calculation?.transparencyNote ? `<p>${esc(p.calculation.transparencyNote)}</p>` : ""}
            <ol class="steps">${(p.calculation?.steps ?? []).map((st) => `<li><strong>${esc(st.label)}</strong> — ${esc(st.detail)}</li>`).join("")}</ol>
            <p class="muted">${esc(p.sources?.length ?? 0)} fiches sources · empreinte <code>${esc(p.proofHash)}</code></p>
          </div>`;
      } else {
        proofSlot.innerHTML = `<p class="msg" data-tone="error">Preuve indisponible : ${esc(proof.reason?.message)}</p>`;
      }
      this._renderHistory(history.status === "fulfilled" ? history.value : null);
    }

    _renderHistory(history) {
      const decisions = history?.decisions ?? [];
      this._ref("history").innerHTML = decisions.length
        ? `<ul class="history">${decisions
            .map(
              (d) => `<li><span class="badge" data-status="${esc(decisionOf(d))}">${esc(DECISION_LABELS[decisionOf(d)] ?? decisionOf(d))}</span> ${esc(formatDate(timestampOf(d)))}<br />« ${esc(d.reason)} » — ${esc(d.actor || "auteur non renseigné")}</li>`,
            )
            .join("")}</ul>`
        : '<p class="muted">Aucune décision enregistrée pour ce cas.</p>';
    }

    async _replay() {
      const btn = this._ref("replay-btn");
      const slot = this._ref("replay");
      btn.disabled = true;
      try {
        const r = await this._client().replay(this.caseId);
        this._state.replay = r;
        const c = r.comparison;
        slot.innerHTML = `
          <div class="box">
            <p class="ok">${r.sourceDataPreserved ? "Données sources préservées" : "Préservation des sources non confirmée"}</p>
            <p>${esc(r.anomaly?.summary)}</p>
            ${(r.anomaly?.faultyRecords ?? [])
              .map(
                (f) => `<p class="faulty"><code>${esc(f.recordId)}</code> — ${esc(f.reason)}${f.duplicateOf ? ` (doublon de <code>${esc(f.duplicateOf)}</code>)` : ""}<br /><span class="muted">Source <code>${esc(f.record?.sourceRef)}</code> · import <code>${esc(f.record?.importedFrom)}</code></span></p>`,
              )
              .join("")}
            <div class="cmp">
              <p>Résultat initial<strong>${esc(formatValue(c.initialValue, c.unit))}</strong></p>
              <p>Résultat estimé après correction<strong>${esc(formatValue(c.estimatedCorrectedValue, c.unit))}</strong></p>
            </div>
            <p>Écart <strong>${esc(formatSigned(c.delta, c.unit))}</strong>, <strong>${esc(formatPercent(c.deltaPercent))}</strong> par rapport au résultat initial.</p>
            ${c.distinctNumericNote ? `<p class="muted">${esc(c.distinctNumericNote)}</p>` : ""}
            ${c.impactExplanation ? `<p>${esc(c.impactExplanation)}</p>` : ""}
          </div>`;
      } catch (error) {
        slot.innerHTML = `<p class="msg" data-tone="error">Rejeu impossible : ${esc(error.message)}</p>`;
      } finally {
        btn.disabled = false;
      }
    }

    _submit(event) {
      event.preventDefault();
      const form = this._ref("form");
      const msg = this._ref("msg");
      const decision = form.querySelector('input[name="decision"]:checked')?.value;
      const reason = form.elements.reason.value.normalize("NFC").trim();
      const actor = normalizeText(form.elements.actor.value) || DEFAULT_ACTOR;
      if (!decision || charLength(reason) < 5 || charLength(reason) > 1000) {
        msg.dataset.tone = "error";
        msg.textContent = !decision
          ? "Choisissez une option avant d'enregistrer."
          : "Le motif est obligatoire et doit contenir entre 5 et 1000 caractères.";
        return;
      }
      const caseId = this.caseId;
      const baseDecisionId = this._state.summary?.latestDecision?.decisionId ?? "initial";
      const key = idempotencyKey(caseId, baseDecisionId, decision, reason, actor);
      this._state.chain = this._state.chain.then(async () => {
        try {
          const res = await this._client().decide(caseId, { decision, reason, actor }, key);
          const deduplicated = res.body?.deduplicated === true || res.replayed;
          msg.dataset.tone = deduplicated ? "info" : "success";
          msg.textContent = deduplicated ? "Décision déjà enregistrée — aucun doublon ajouté." : "Décision enregistrée.";
          await this.refresh();
          const record = res.body?.decision && typeof res.body.decision === "object" ? res.body.decision : res.body;
          const detail = { caseId, deduplicated, record, summary: this._state.summary };
          this.dispatchEvent(new CustomEvent("data-detective:decision", { detail, bubbles: true, composed: true }));
        } catch (error) {
          msg.dataset.tone = "error";
          msg.textContent = error.code === "IDEMPOTENCY_CONFLICT" ? "Clé d'idempotence déjà utilisée pour une décision différente." : `Enregistrement impossible : ${error.message}`;
        }
      });
    }
  }

  if (!customElements.get(TAG)) customElements.define(TAG, DataDetectiveBadge);

  /* ---------- API programmatique ---------- */

  function mount(target, { serviceUrl = "", caseId, onDecision } = {}) {
    const host = typeof target === "string" ? document.querySelector(target) : target;
    if (!(host instanceof Element)) throw new TypeError("DataDetectiveWidget.mount : élément cible introuvable.");
    if (!caseId) throw new TypeError("DataDetectiveWidget.mount : « caseId » est obligatoire.");
    const element = document.createElement(TAG);
    element.setAttribute("service-url", serviceUrl);
    element.setAttribute("case-id", caseId);
    const listener = (event) => onDecision?.(event.detail);
    if (typeof onDecision === "function") element.addEventListener("data-detective:decision", listener);
    host.append(element);
    return {
      element,
      refresh: () => element.refresh(),
      destroy: () => {
        element.removeEventListener("data-detective:decision", listener);
        element.remove();
      },
    };
  }

  window.DataDetectiveWidget = Object.freeze({ version: "1.0.0", tagName: TAG, mount });
})();
