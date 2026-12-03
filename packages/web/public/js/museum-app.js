/**
 * Application de démonstration « Musée des réussites de l'Humanité (2006–2046) ».
 * Les indicateurs, le catalogue et le journal d'audit sont lus depuis le microservice
 * Data Detective (via le proxy `/api/*` par défaut).
 */
import {
  createApiClient,
  decisionTimestamp,
  decisionValue,
  formatDateTime,
  formatPercent,
  formatSignedValue,
  formatValue,
} from "./api-client.js";
import { createDetectivePanel } from "./detective-panel.js";
import { decisionLabel, esc, replayEnterAnimation, statusLabel } from "./dom.js";

const CATALOGUE_CASE_ID = "case-dup-arnm";
const DUPLICATE_CASE_ID = "case-dup-arnm";
const MISSING_CASE_ID = "case-missing-geotherm";
const PERIOD_START = 2006;
const PERIOD_END = 2046;

/** Cartes KPI de la page, reliées aux cas du microservice. */
const KPI_CARDS = Object.freeze([
  { caseId: "case-dup-arnm", kpiId: "kpi-beneficiaries-total", prefix: "kpi-primary", openTestId: "open-detective-primary" },
  { caseId: "case-missing-geotherm", kpiId: "kpi-avg-impact-climat", prefix: "kpi-climate", openTestId: "open-detective-climate" },
]);

const api = createApiClient();
const state = {
  casesById: new Map(),
  sources: [],
  decisions: [],
  gallery: "",
  refreshToken: 0,
};

const $ = (selector, scope = document) => scope.querySelector(selector);
const byTestId = (id, scope = document) => scope.querySelector(`[data-testid="${id}"]`);

const panel = createDetectivePanel({
  api,
  onDecision: async () => {
    await refresh();
  },
});

/* ---------- Santé du microservice ---------- */

async function loadHealth() {
  const status = byTestId("service-status");
  const label = byTestId("service-status-label");
  const meta = byTestId("service-status-driver");
  try {
    const health = await api.health();
    status.dataset.state = "online";
    status.dataset.driver = health.storageDriver ?? "";
    label.textContent = "Microservice autonome : connecté";
    meta.textContent = [
      health.storageDriver ? `pilote ${health.storageDriver}` : null,
      health.version ? `service ${health.version}` : null,
      health.engineVersion ? `moteur ${health.engineVersion}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const dataset = health.dataset;
    if (dataset) {
      byTestId("dataset-meta").textContent = `${dataset.datasetId} · révision ${dataset.sourceRevision} · période ${dataset.period}${dataset.isDemoDataset ? " · jeu de démonstration" : ""}`;
    }
    return true;
  } catch (error) {
    status.dataset.state = "offline";
    status.dataset.driver = "";
    label.textContent = "Microservice autonome : injoignable";
    meta.textContent = error.code ?? "";
    return false;
  }
}

/* ---------- Cartes KPI ---------- */

function latestDecisionFor(caseId, summary) {
  return state.decisions.find((record) => record.caseId === caseId) ?? summary?.latestDecision ?? null;
}

function renderAuditSummary(container, summary, prefix) {
  const latest = latestDecisionFor(summary.caseId, summary);
  if (!latest) {
    container.dataset.hasDecision = "false";
    container.dataset.status = "unreviewed";
    container.innerHTML = '<p class="audit-summary__empty">Aucune décision enregistrée pour ce résultat. La valeur affichée est le résultat initial.</p>';
    return;
  }
  const unit = summary.unit ?? "M";
  const decision = decisionValue(latest);
  const status = summary.effectiveStatus ?? decision;
  const initial = latest.initialValue ?? summary.initialValue;
  const corrected = latest.estimatedCorrectedValue ?? summary.estimatedCorrectedValue;
  const delta = latest.delta ?? summary.delta;
  const deltaPercent = latest.deltaPercent ?? summary.deltaPercent;
  const ts = decisionTimestamp(latest);
  const count = summary.decisionCount ?? state.decisions.filter((record) => record.caseId === summary.caseId).length;

  container.dataset.hasDecision = "true";
  container.dataset.status = status;
  container.innerHTML = `
    <p class="audit-summary__heading">Contrôle Data Detective : ${esc(decisionLabel(decision))}</p>
    <p class="audit-summary__proof" data-testid="${prefix}-audit-proof">
      Valeur initiale conservée : ${esc(formatValue(initial, unit))} (écart ${esc(formatSignedValue(delta, unit))}, ${esc(formatPercent(deltaPercent))} par rapport au résultat initial)
      ${status === "flagged" ? `<br />Correction proposée non appliquée : ${esc(formatValue(corrected, unit))}. Le résultat initial reste affiché.` : ""}
    </p>
    <dl>
      <dt>Motif</dt><dd data-testid="${prefix}-audit-reason">${esc(latest.reason)}</dd>
      <dt>Auteur</dt><dd data-testid="${prefix}-audit-actor">${esc(latest.actor || "non renseigné")}</dd>
      <dt>Horodatage</dt><dd><time data-testid="${prefix}-audit-time" datetime="${esc(ts)}">${esc(formatDateTime(ts))}</time></dd>
      <dt>Historique</dt><dd>${esc(count)} décision${count > 1 ? "s" : ""} enregistrée${count > 1 ? "s" : ""}</dd>
    </dl>
  `;
}

function renderKpiCards() {
  for (const card of KPI_CARDS) {
    const summary = state.casesById.get(card.caseId);
    const article = byTestId(card.prefix);
    const valueEl = byTestId(`${card.prefix}-value`);
    const statusEl = byTestId(`${card.prefix}-status`);
    const auditEl = byTestId(`${card.prefix}-audit-summary`);
    if (!summary) {
      article.dataset.status = "error";
      statusEl.dataset.status = "error";
      statusEl.textContent = "Résultat indisponible";
      valueEl.textContent = "—";
      continue;
    }
    const status = summary.effectiveStatus ?? "unreviewed";
    const effective =
      summary.effectiveValue ?? (status === "accepted" ? summary.estimatedCorrectedValue : summary.initialValue);
    const nextValue = formatValue(effective, summary.unit ?? "M");
    if (valueEl.textContent !== nextValue) {
      valueEl.textContent = nextValue;
      replayEnterAnimation(valueEl, "is-updated");
    }
    valueEl.dataset.value = String(effective);
    article.dataset.status = status;
    statusEl.dataset.status = status;
    statusEl.textContent = statusLabel(status);
    byTestId(`${card.prefix}-title`).textContent = summary.title;
    byTestId(`${card.prefix}-scope`).textContent = summary.galleryScope;
    if (summary.unitLabel) byTestId(`${card.prefix}-unit`).textContent = summary.unitLabel;
    renderAuditSummary(auditEl, summary, card.prefix);
  }
}

/* ---------- Catalogue ---------- */

function duplicateIds(records) {
  const seen = new Map();
  const duplicates = new Set();
  for (const record of records) {
    const key = `${record.exhibitCode}|${record.year}`;
    if (seen.has(key)) duplicates.add(record.recordId);
    else seen.set(key, record.recordId);
  }
  return duplicates;
}

function controlNotesFor(record, duplicates) {
  const notes = [];
  const dupStatus = state.casesById.get(DUPLICATE_CASE_ID)?.effectiveStatus;
  const missingCase = state.casesById.get(MISSING_CASE_ID);
  const missingStatus = missingCase?.effectiveStatus;
  let excluded = false;

  if (duplicates.has(record.recordId)) {
    if (dupStatus === "accepted") {
      excluded = true;
      notes.push(`<span class="control-badge control-badge--excluded" data-testid="record-${esc(record.recordId)}-control-badge">Doublon écarté par contrôle Data Detective</span>`);
    } else if (dupStatus === "flagged") {
      notes.push(`<span class="control-badge control-badge--flagged" data-testid="record-${esc(record.recordId)}-control-badge">Doublon signalé, à vérifier</span>`);
    }
  }
  if (record.beneficiariesM === null || record.beneficiariesM === undefined) {
    const inScope = !missingCase || missingCase.galleryScope === record.gallery;
    if (inScope && missingStatus === "accepted") {
      notes.push(`<span class="control-badge control-badge--missing" data-testid="record-${esc(record.recordId)}-control-badge">Exclue de la moyenne corrigée par contrôle Data Detective</span>`);
    } else if (inScope && missingStatus === "flagged") {
      notes.push(`<span class="control-badge control-badge--flagged" data-testid="record-${esc(record.recordId)}-control-badge">Valeur manquante signalée, à vérifier</span>`);
    }
  }
  return { notes, excluded };
}

function renderTimeline(records) {
  const marks = $(".timeline__marks");
  const duplicates = duplicateIds(records);
  marks.innerHTML = records
    .map((record) => {
      const position = ((record.year - PERIOD_START) / (PERIOD_END - PERIOD_START)) * 100;
      const kind = duplicates.has(record.recordId)
        ? "duplicate"
        : record.beneficiariesM === null || record.beneficiariesM === undefined
          ? "missing"
          : "record";
      const dimmed = state.gallery && record.gallery !== state.gallery;
      return `<span class="timeline__mark" data-kind="${kind}" data-dimmed="${Boolean(dimmed)}" style="left:${position.toFixed(2)}%" title="${esc(record.year)} · ${esc(record.title)}"></span>`;
    })
    .join("");
}

function renderCatalogue() {
  const list = byTestId("catalogue-list");
  const records = [...state.sources].sort((a, b) => a.year - b.year || a.recordId.localeCompare(b.recordId));
  if (!records.length) {
    list.innerHTML = '<li class="catalogue__placeholder">Fiches sources indisponibles : le microservice ne répond pas.</li>';
    byTestId("catalogue-count").textContent = "";
    $(".timeline__marks").innerHTML = "";
    return;
  }
  const duplicates = duplicateIds(records);
  list.innerHTML = records
    .map((record) => {
      const { notes, excluded } = controlNotesFor(record, duplicates);
      const missing = record.beneficiariesM === null || record.beneficiariesM === undefined;
      const hidden = state.gallery && record.gallery !== state.gallery;
      return `
      <li class="cartel" data-testid="record-${esc(record.recordId)}" data-record-id="${esc(record.recordId)}" data-gallery="${esc(record.gallery)}" data-excluded="${excluded}"${hidden ? " hidden" : ""}>
        <span class="cartel__year">${esc(record.year)}</span>
        <h3 class="cartel__title">${esc(record.title)}</h3>
        <p class="cartel__meta">
          <span><code>${esc(record.recordId)}</code></span>
          <span><code>${esc(record.exhibitCode)}</code></span>
          <span>${esc(record.gallery)}</span>
        </p>
        <p class="cartel__meta"><span>Source : <code data-testid="record-${esc(record.recordId)}-source">${esc(record.sourceRef)}</code></span></p>
        <p class="cartel__value${missing ? " cartel__value--missing" : ""}">
          <span class="cartel__value-number" data-testid="record-${esc(record.recordId)}-value">${missing ? "Valeur manquante" : esc(formatValue(record.beneficiariesM, "M"))}</span>
          <span class="cartel__value-label">bénéficiaires estimés</span>
        </p>
        ${notes.length ? `<div class="cartel__notes">${notes.join("")}</div>` : ""}
      </li>`;
    })
    .join("");
  const visible = records.filter((record) => !state.gallery || record.gallery === state.gallery).length;
  byTestId("catalogue-count").textContent = `${visible} fiche${visible > 1 ? "s" : ""} affichée${visible > 1 ? "s" : ""} sur ${records.length}${state.gallery ? ` · salle ${state.gallery}` : " · toutes les salles"}`;
  renderTimeline(records);
}

function setGallery(gallery) {
  state.gallery = gallery;
  for (const chip of document.querySelectorAll("[data-gallery]")) {
    if (chip.classList.contains("chip")) chip.setAttribute("aria-pressed", String(chip.dataset.gallery === gallery));
  }
  renderCatalogue();
}

/* ---------- Journal d'audit ---------- */

function renderAuditLog() {
  const container = byTestId("global-audit-log");
  const decisions = state.decisions;
  container.dataset.count = String(decisions.length);
  if (!decisions.length) {
    container.innerHTML = '<p class="audit-log__empty">Aucune décision enregistrée pour le moment. Ouvrez un contrôle Data Detective pour en créer une.</p>';
    return;
  }
  const perCase = new Map();
  for (const record of decisions) perCase.set(record.caseId, (perCase.get(record.caseId) ?? 0) + 1);
  const breakdown = [...perCase.entries()]
    .map(([caseId, count]) => `${state.casesById.get(caseId)?.title ?? caseId} : ${count}`)
    .join(" · ");
  container.innerHTML = `
    <p class="audit-log__summary">${decisions.length} décision${decisions.length > 1 ? "s" : ""} enregistrée${decisions.length > 1 ? "s" : ""} — ${esc(breakdown)}</p>
    <ol class="audit-log__list">
      ${decisions
        .map((record) => {
          const summary = state.casesById.get(record.caseId);
          const unit = summary?.unit ?? "M";
          const value = decisionValue(record);
          const ts = decisionTimestamp(record);
          const initial = record.initialValue ?? summary?.initialValue;
          const corrected = record.estimatedCorrectedValue ?? summary?.estimatedCorrectedValue;
          return `
          <li class="audit-entry" data-testid="audit-entry" data-case-id="${esc(record.caseId)}" data-decision="${esc(value)}">
            <div class="audit-entry__when"><time datetime="${esc(ts)}">${esc(formatDateTime(ts))}</time></div>
            <div>
              <div class="audit-entry__head">
                <span class="audit-entry__case">${esc(summary?.title ?? record.caseId)}</span>
                <span class="status-badge" data-status="${esc(value)}">${esc(decisionLabel(value))}</span>
              </div>
              <p class="audit-entry__reason">« ${esc(record.reason)} »</p>
              <p class="audit-entry__meta">
                <span>Par ${esc(record.actor || "auteur non renseigné")}</span>
                <span>Initial ${esc(formatValue(initial, unit))} · estimé ${esc(formatValue(corrected, unit))}</span>
                <span><code>${esc(record.caseId)}</code></span>
                ${record.decisionId ? `<span><code>${esc(record.decisionId)}</code></span>` : ""}
              </p>
            </div>
          </li>`;
        })
        .join("")}
    </ol>
  `;
}

/* ---------- Chargement ---------- */

function showAlert(message) {
  const alert = byTestId("app-alert");
  if (!message) {
    alert.hidden = true;
    alert.innerHTML = "";
    return;
  }
  alert.hidden = false;
  alert.innerHTML = `<p>${esc(message)}</p><button type="button" class="btn btn--ghost" data-action="retry">Réessayer</button>`;
}

async function refresh() {
  const token = ++state.refreshToken;
  const [healthOk, casesResult, proofResult, decisionsResult] = await Promise.allSettled([
    loadHealth(),
    api.cases(),
    api.proof(CATALOGUE_CASE_ID),
    api.allDecisions(),
  ]);
  if (token !== state.refreshToken) return;

  const errors = [];
  if (casesResult.status === "fulfilled") {
    state.casesById = new Map((casesResult.value?.cases ?? []).map((summary) => [summary.caseId, summary]));
  } else {
    errors.push(casesResult.reason);
  }
  if (proofResult.status === "fulfilled") {
    state.sources = proofResult.value?.sources ?? [];
  } else {
    errors.push(proofResult.reason);
  }
  if (decisionsResult.status === "fulfilled") {
    state.decisions = decisionsResult.value?.decisions ?? [];
  } else {
    errors.push(decisionsResult.reason);
  }

  renderKpiCards();
  renderCatalogue();
  if (decisionsResult.status === "fulfilled") renderAuditLog();
  else byTestId("global-audit-log").innerHTML = '<p class="audit-log__empty">Journal d\'audit indisponible : le microservice ne répond pas.</p>';

  const offline = healthOk.status === "fulfilled" && healthOk.value === false;
  if (errors.length || offline) {
    const first = errors[0];
    showAlert(
      offline || first?.status === 502 || first?.status === 0
        ? "Le microservice Data Detective est injoignable. Démarrez-le (npm run start:service) puis réessayez."
        : `Chargement partiel : ${first?.message ?? "erreur inconnue"}`,
    );
  } else {
    showAlert(null);
  }

  if (panel.caseId) panel.updateSummary(state.casesById.get(panel.caseId));
  document.documentElement.dataset.appReady = "true";
}

/* ---------- Événements ---------- */

for (const card of KPI_CARDS) {
  byTestId(card.openTestId).addEventListener("click", (event) => {
    panel.open(card.caseId, { trigger: event.currentTarget, summary: state.casesById.get(card.caseId) ?? null });
  });
}

byTestId("gallery-filters").addEventListener("click", (event) => {
  const chip = event.target.closest("button[data-gallery]");
  if (chip) setGallery(chip.dataset.gallery);
});

byTestId("refresh-app").addEventListener("click", () => refresh());
byTestId("app-alert").addEventListener("click", (event) => {
  if (event.target.closest('[data-action="retry"]')) refresh();
});

window.DataDetectiveMuseum = Object.freeze({ refresh, openDetective: (caseId) => panel.open(caseId, { summary: state.casesById.get(caseId) ?? null }) });

refresh();
