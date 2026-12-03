/**
 * Panneau Data Detective : tiroir latéral accessible (role="dialog") en trois étapes.
 *   1. Origine et preuve
 *   2. Rejouer l'anomalie et comparer
 *   3. Décision et traçabilité
 */
import {
  charLength,
  computeIdempotencyKey,
  decisionTimestamp,
  decisionValue,
  formatDateTime,
  formatNumber,
  formatPercent,
  formatSignedValue,
  formatValue,
  normalizeText,
} from "./api-client.js";
import { decisionLabel, esc, replayEnterAnimation, statusLabel } from "./dom.js";

const EXIT_MS = 260;
const REASON_MIN = 5;
const REASON_MAX = 1000;
const DEFAULT_ACTOR = "Jury BGH";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "textarea:not([disabled])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const PANEL_TEMPLATE = `
  <div class="detective-overlay" data-action="close"></div>
  <div class="detective-drawer" role="dialog" aria-modal="true" aria-labelledby="detective-title" aria-describedby="detective-summary" data-testid="detective-panel">
    <header class="detective-drawer__header">
      <div>
        <p class="detective-drawer__eyebrow">Data Detective · peut-on faire confiance à ce résultat ?</p>
        <h2 class="detective-drawer__title" id="detective-title" tabindex="-1" data-testid="detective-title">Contrôle du résultat</h2>
        <p class="detective-drawer__summary" id="detective-summary" data-testid="detective-summary"></p>
      </div>
      <button type="button" class="btn btn--ghost btn--icon" data-action="close" data-testid="close-detective" aria-label="Fermer le panneau Data Detective">
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path d="M3 3l12 12M15 3 3 15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      </button>
    </header>

    <div class="detective-drawer__body">
      <section class="step" data-testid="detective-step-proof" aria-labelledby="step-proof-title">
        <div class="step__head">
          <h3 class="step__title" id="step-proof-title"><span class="step__num">1.</span> Origine et preuve</h3>
        </div>
        <div data-slot="proof"><p class="loading">Chargement de la preuve de calcul…</p></div>
      </section>

      <section class="step" data-testid="detective-step-replay" aria-labelledby="step-replay-title">
        <div class="step__head">
          <h3 class="step__title" id="step-replay-title"><span class="step__num">2.</span> Rejouer l'anomalie et comparer</h3>
        </div>
        <p class="step__intro">
          Le rejeu isole l'anomalie et recalcule le résultat sur une copie des fiches. Les données sources ne sont jamais modifiées.
        </p>
        <button type="button" class="btn btn--primary" data-testid="btn-replay">Rejouer l'anomalie</button>
        <div class="message" data-slot="replay-message" role="status" aria-live="polite"></div>
        <div class="replay-result" data-slot="replay" data-testid="replay-result" hidden></div>
      </section>

      <section class="step" data-testid="detective-step-decision" aria-labelledby="step-decision-title">
        <div class="step__head">
          <h3 class="step__title" id="step-decision-title"><span class="step__num">3.</span> Décision et traçabilité</h3>
        </div>
        <p class="step__intro">
          La décision est enregistrée par le microservice avec son motif, son auteur et son horodatage. Le résultat initial reste conservé dans tous les cas.
        </p>
        <form class="decision-form" data-testid="decision-form" novalidate>
          <fieldset>
            <legend>Que faire de ce résultat ?</legend>
            <label class="choice">
              <input type="radio" name="decision" value="accepted" data-testid="radio-decision-accepted" />
              <span>
                <span class="choice__title">Accepter la correction proposée</span>
                <span class="choice__effect" data-slot="effect-accepted"></span>
              </span>
            </label>
            <label class="choice">
              <input type="radio" name="decision" value="flagged" data-testid="radio-decision-flagged" />
              <span>
                <span class="choice__title">Laisser l'anomalie à vérifier</span>
                <span class="choice__effect" data-slot="effect-flagged"></span>
              </span>
            </label>
            <p class="field__error" data-slot="error-decision" id="error-decision" hidden></p>
          </fieldset>

          <div class="field">
            <label for="detective-reason">Motif de la décision</label>
            <span class="field__hint" id="hint-reason">Obligatoire, entre ${REASON_MIN} et ${REASON_MAX} caractères. Il sera affiché tel quel dans le journal d'audit.</span>
            <textarea id="detective-reason" name="reason" required minlength="${REASON_MIN}" maxlength="${REASON_MAX}" aria-describedby="hint-reason error-reason" data-testid="input-reason"></textarea>
            <p class="field__error" data-slot="error-reason" id="error-reason" hidden></p>
          </div>

          <div class="field">
            <label for="detective-actor">Auteur / Jury</label>
            <input id="detective-actor" name="actor" type="text" autocomplete="name" maxlength="120" value="${DEFAULT_ACTOR}" data-testid="input-actor" aria-describedby="error-actor" />
            <p class="field__error" data-slot="error-actor" id="error-actor" hidden></p>
          </div>

          <div class="form-actions">
            <button type="submit" class="btn btn--primary" data-testid="btn-submit-decision">Enregistrer la décision</button>
            <span class="form-key mono" data-slot="idempotency-key" data-testid="decision-idempotency-key"></span>
          </div>
          <div class="message" data-slot="decision-message" data-testid="decision-message" role="status" aria-live="polite"></div>
        </form>

        <h4>Historique du cas</h4>
        <div data-slot="history" data-testid="case-decision-history" data-count="0"><p class="empty">Chargement de l'historique…</p></div>
      </section>
    </div>
  </div>
`;

function setMessage(element, tone, text) {
  element.dataset.tone = tone ?? "";
  element.textContent = text ?? "";
}

function renderProof(proof) {
  const { rule, calculation: calc, sources, proofHash, dataset } = proof;
  const unit = calc.unit ?? proof.case?.unit ?? "M";
  const galleryFilter = rule?.config?.galleryFilter ?? null;
  const valueField = rule?.config?.valueField ?? "beneficiariesM";

  const steps = (calc.steps ?? [])
    .map(
      (step) => `
      <li>
        <span class="calc-steps__order">${esc(step.order)}.</span>
        <span>
          <span class="calc-steps__label">${esc(step.label)}</span><br />
          <span class="calc-steps__detail">${esc(step.detail)}</span>
        </span>
        <span class="calc-steps__value">${esc(formatNumber(step.value))}</span>
      </li>`,
    )
    .join("");

  const breakdown = (calc.breakdownByGallery ?? [])
    .map(
      (row) => `
      <tr data-out-of-scope="${row.inScope ? "false" : "true"}">
        <th scope="row">${esc(row.gallery)}</th>
        <td>${row.inScope ? "Oui" : "Hors périmètre"}</td>
        <td class="num">${esc(row.recordsCount)}</td>
        <td class="num">${esc(row.numericRecordsCount)}</td>
        <td class="num">${esc(row.nullValueRecordsCount)}</td>
        <td class="num">${esc(formatValue(row.rawSum, unit))}</td>
        <td class="num">${row.correctedSum === null || row.correctedSum === undefined ? "—" : esc(formatValue(row.correctedSum, unit))}</td>
        <td>${row.excludedRecordIds?.length ? `<code>${esc(row.excludedRecordIds.join(", "))}</code>` : "—"}</td>
      </tr>`,
    )
    .join("");

  const sourceRows = (sources ?? [])
    .map((record) => {
      const outOfScope = galleryFilter !== null && record.gallery !== galleryFilter;
      const value = record[valueField];
      return `
      <tr data-record-id="${esc(record.recordId)}" data-testid="source-row-${esc(record.recordId)}" data-out-of-scope="${outOfScope}">
        <th scope="row"><code>${esc(record.recordId)}</code><span data-slot="row-flag"></span></th>
        <td class="num">${esc(record.year)}</td>
        <td><code>${esc(record.exhibitCode)}</code></td>
        <td>${esc(record.title)}</td>
        <td>${esc(record.gallery)}</td>
        <td class="num">${value === null || value === undefined ? "<em>Valeur manquante</em>" : esc(formatValue(value, unit))}</td>
        <td><code>${esc(record.sourceRef)}</code></td>
        <td><code>${esc(record.importedFrom)}</code></td>
      </tr>`;
    })
    .join("");

  return `
    <div class="rule-box" data-testid="proof-rule">
      <p class="rule-box__label">${esc(rule?.label)}</p>
      <p class="rule-box__desc">${esc(rule?.description)}</p>
    </div>
    ${calc.transparencyNote ? `<p class="note" data-testid="proof-transparency-note">${esc(calc.transparencyNote)}</p>` : ""}
    ${calc.distinctNumericNote ? `<p class="note note--neutral" data-testid="proof-distinct-note">${esc(calc.distinctNumericNote)}</p>` : ""}

    <h4>Étapes du calcul</h4>
    <ol class="calc-steps" data-testid="proof-steps">${steps}</ol>

    <h4>Ventilation par salle</h4>
    <div class="table-wrap">
      <table class="data-table" data-testid="proof-breakdown">
        <thead>
          <tr>
            <th scope="col">Salle</th><th scope="col">Périmètre</th><th scope="col" class="num">Fiches</th>
            <th scope="col" class="num">Chiffrées</th><th scope="col" class="num">Sans valeur</th>
            <th scope="col" class="num">Somme brute</th><th scope="col" class="num">Somme corrigée</th><th scope="col">Écartées</th>
          </tr>
        </thead>
        <tbody>${breakdown}</tbody>
      </table>
    </div>

    <div class="hash" data-testid="proof-hash">
      <span>Empreinte de preuve (SHA-256)</span>
      <code data-testid="proof-hash-value">${esc(proofHash)}</code>
    </div>

    <h4>Fiches sources (${esc(sources?.length ?? 0)} sur ${esc(calc.totalSourceRecords ?? sources?.length ?? 0)})</h4>
    <div class="table-wrap">
      <table class="data-table" data-testid="proof-sources-table">
        <caption>${esc(dataset?.label ?? "")}${dataset?.sourceRevision ? ` · révision ${esc(dataset.sourceRevision)}` : ""}${galleryFilter ? ` · périmètre : ${esc(galleryFilter)}` : ""}</caption>
        <thead>
          <tr>
            <th scope="col">Fiche</th><th scope="col" class="num">Année</th><th scope="col">Code</th><th scope="col">Réussite</th>
            <th scope="col">Salle</th><th scope="col" class="num">Bénéficiaires</th><th scope="col">Source</th><th scope="col">Import</th>
          </tr>
        </thead>
        <tbody>${sourceRows}</tbody>
      </table>
    </div>
  `;
}

function renderReplay(replay, proofHash) {
  const { anomaly, comparison: cmp, reproducibility: repro } = replay;
  const unit = cmp.unit ?? "M";
  const faulty = (anomaly.faultyRecords ?? [])
    .map(
      (item) => `
      <li class="faulty-item" data-testid="faulty-record-${esc(item.recordId)}" data-record-id="${esc(item.recordId)}">
        <span class="faulty-item__id">${esc(item.recordId)}</span>
        <dl>
          <dt>Motif technique</dt><dd>${esc(item.reason)}</dd>
          ${item.duplicateOf ? `<dt>Doublon de</dt><dd><code>${esc(item.duplicateOf)}</code></dd>` : ""}
          <dt>Source</dt><dd><code>${esc(item.record?.sourceRef)}</code></dd>
          <dt>Importée depuis</dt><dd><code>${esc(item.record?.importedFrom)}</code></dd>
          <dt>Valeur écartée</dt><dd>${item.excludedValue === null || item.excludedValue === undefined ? "Valeur manquante" : esc(formatValue(item.excludedValue, unit))}</dd>
        </dl>
      </li>`,
    )
    .join("");

  const references = (anomaly.affectedReferenceRecords ?? [])
    .map((ref) => `<li><code>${esc(ref.recordId)}</code> — ${esc(ref.note)}</li>`)
    .join("");

  const sameHash = proofHash && repro?.proofHash === proofHash;

  return `
    <p><span class="preserved-badge" data-testid="source-preserved-badge">
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="M2.5 7.5 5.5 10.5 11.5 3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      ${replay.sourceDataPreserved ? "Données sources préservées" : "Attention : préservation des sources non confirmée"}
    </span></p>

    <div class="anomaly" data-testid="replay-anomaly" data-anomaly-type="${esc(anomaly.type)}">
      <p class="anomaly__summary">${esc(anomaly.summary)}</p>
      <p class="calc-steps__detail">Règle de détection : ${esc(anomaly.detectionRule)}</p>
      <ul class="faulty-list" data-testid="faulty-records">${faulty}</ul>
      ${references ? `<h4>Fiches de référence</h4><ul class="calc-steps__detail">${references}</ul>` : ""}
    </div>

    <div class="comparison" data-testid="replay-comparison">
      <div class="comparison__grid">
        <div class="comparison__cell">
          <p class="comparison__label">Résultat initial</p>
          <p class="comparison__value" data-testid="comparison-initial">${esc(formatValue(cmp.initialValue, unit))}</p>
          <p class="comparison__count">${esc(cmp.initialRecordCount)} fiches comptées</p>
        </div>
        <div class="comparison__cell">
          <p class="comparison__label">Résultat estimé après correction</p>
          <p class="comparison__value" data-testid="comparison-corrected">${esc(formatValue(cmp.estimatedCorrectedValue, unit))}</p>
          <p class="comparison__count">${esc(cmp.correctedRecordCount)} fiches comptées</p>
        </div>
      </div>
      <p class="comparison__delta" data-testid="comparison-delta">
        <span>Écart</span>
        <strong>${esc(formatSignedValue(cmp.delta, unit))}</strong>
        <strong>${esc(formatPercent(cmp.deltaPercent))}</strong>
        <span>${cmp.percentBase === "initial" ? "par rapport au résultat initial" : `base : ${esc(cmp.percentBase)}`}</span>
      </p>
      <div class="comparison__notes">
        ${cmp.distinctNumericNote ? `<p data-testid="comparison-distinct-note">${esc(cmp.distinctNumericNote)}</p>` : ""}
        ${cmp.impactExplanation ? `<p data-testid="comparison-impact">${esc(cmp.impactExplanation)}</p>` : ""}
      </div>
    </div>

    <div class="hash" data-testid="replay-reproducibility">
      <span>${sameHash ? "Empreinte identique à la preuve : calcul reproductible" : "Empreinte du rejeu"}</span>
      <code>${esc(repro?.proofHash)}</code>
      <span>Révision ${esc(repro?.sourceRevision)} · moteur ${esc(repro?.engineVersion)} · rejoué le ${esc(formatDateTime(replay.replayedAt))}</span>
    </div>
  `;
}

function renderHistory(history) {
  const decisions = history?.decisions ?? [];
  if (!decisions.length) return `<p class="empty">Aucune décision enregistrée pour ce cas.</p>`;
  return `<ol class="history">${decisions
    .map((record, index) => {
      const value = decisionValue(record);
      const ts = decisionTimestamp(record);
      return `
      <li class="history__item" data-testid="case-decision-entry" data-decision="${esc(value)}" data-latest="${index === 0}">
        <div class="history__head">
          <span class="status-badge" data-status="${esc(value)}">${esc(decisionLabel(value))}</span>
          <time datetime="${esc(ts)}">${esc(formatDateTime(ts))}</time>
          ${index === 0 ? "<span class=\"history__meta\">Décision en vigueur</span>" : ""}
        </div>
        <p>« ${esc(record.reason)} »</p>
        <p class="history__meta">Par ${esc(record.actor || "auteur non renseigné")}${record.decisionId ? ` · <code>${esc(record.decisionId)}</code>` : ""}</p>
      </li>`;
    })
    .join("")}</ol>`;
}

/**
 * Crée le panneau (monté une seule fois dans `document.body`).
 * @param {{ api: ReturnType<import('./api-client.js').createApiClient>, onDecision?: (info) => void | Promise<void> }} options
 */
export function createDetectivePanel({ api, onDecision }) {
  const root = document.createElement("div");
  root.className = "detective-root";
  root.hidden = true;
  root.innerHTML = PANEL_TEMPLATE;
  document.body.append(root);

  const $ = (selector) => root.querySelector(selector);
  const drawer = $(".detective-drawer");
  const title = $("#detective-title");
  const summaryEl = $("#detective-summary");
  const proofSlot = $('[data-slot="proof"]');
  const replayBtn = $('[data-testid="btn-replay"]');
  const replaySlot = $('[data-slot="replay"]');
  const replayMessage = $('[data-slot="replay-message"]');
  const form = $('[data-testid="decision-form"]');
  const reasonInput = $('[data-testid="input-reason"]');
  const actorInput = $('[data-testid="input-actor"]');
  const submitBtn = $('[data-testid="btn-submit-decision"]');
  const keySlot = $('[data-slot="idempotency-key"]');
  const decisionMessage = $('[data-slot="decision-message"]');
  const historySlot = $('[data-slot="history"]');

  const state = {
    caseId: null,
    summary: null,
    proof: null,
    latestDecisionId: "initial",
    trigger: null,
    loadToken: 0,
    closeTimer: null,
    submitChain: Promise.resolve(),
  };

  function selectedDecision() {
    return form.querySelector('input[name="decision"]:checked')?.value ?? null;
  }

  function currentBaseDecisionId() {
    return (
      state.latestDecisionId ||
      state.summary?.latestDecision?.decisionId ||
      state.proof?.case?.latestDecision?.decisionId ||
      "initial"
    );
  }

  function currentFormKey() {
    const decision = selectedDecision();
    if (!state.caseId || !decision) return null;
    return computeIdempotencyKey({
      caseId: state.caseId,
      baseDecisionId: currentBaseDecisionId(),
      decision,
      reason: reasonInput.value,
      actor: actorInput.value,
    });
  }

  function refreshKeyHint() {
    const key = currentFormKey();
    keySlot.textContent = key ? `Clé d'idempotence : ${key}` : "";
  }

  function fieldError(name, message) {
    const slot = $(`[data-slot="error-${name}"]`);
    slot.textContent = message ?? "";
    slot.hidden = !message;
    const input = name === "reason" ? reasonInput : name === "actor" ? actorInput : null;
    if (input) input.setAttribute("aria-invalid", message ? "true" : "false");
  }

  function clearErrors() {
    fieldError("decision", "");
    fieldError("reason", "");
    fieldError("actor", "");
  }

  function updateHeader() {
    const s = state.summary;
    const proofCase = state.proof?.case;
    const caseTitle = s?.title ?? proofCase?.title ?? "Contrôle du résultat";
    title.textContent = caseTitle;
    if (!s && !proofCase) {
      summaryEl.textContent = "";
      return;
    }
    const unit = s?.unit ?? proofCase?.unit ?? "M";
    const status = s?.effectiveStatus ?? proofCase?.effectiveStatus ?? "unreviewed";
    const effective = s?.effectiveValue ?? proofCase?.effectiveValue ?? s?.initialValue ?? proofCase?.initialValue;
    summaryEl.textContent = `${s?.galleryScope ?? proofCase?.galleryScope ?? ""} · résultat affiché : ${formatValue(effective, unit)} · ${statusLabel(status)}`;
  }

  function updateEffects() {
    const s = { ...(state.proof?.case ?? {}), ...(state.summary ?? {}) };
    const unit = s.unit ?? "M";
    const initial = s.initialValue ?? state.proof?.calculation?.initialValue;
    const corrected = s.estimatedCorrectedValue ?? state.proof?.calculation?.estimatedCorrectedValue;
    $('[data-slot="effect-accepted"]').textContent =
      `Le résultat affiché passe de ${formatValue(initial, unit)} à ${formatValue(corrected, unit)} avec le statut « Correction validée ». ` +
      "La valeur initiale, le motif, l'auteur et l'horodatage restent conservés dans le journal d'audit.";
    $('[data-slot="effect-flagged"]').textContent =
      `Le résultat affiché reste ${formatValue(initial, unit)} avec le statut « Anomalie à vérifier ». ` +
      `La correction proposée (${formatValue(corrected, unit)}) n'est pas appliquée ; la décision est tout de même tracée.`;
  }

  function highlightRows(replay) {
    for (const row of proofSlot.querySelectorAll("tr[data-record-id]")) {
      row.classList.remove("is-faulty", "is-reference");
      row.removeAttribute("data-faulty");
      const flag = row.querySelector('[data-slot="row-flag"]');
      if (flag) flag.textContent = "";
    }
    if (!replay) return;
    for (const item of replay.anomaly?.faultyRecords ?? []) {
      const row = proofSlot.querySelector(`tr[data-record-id="${CSS.escape(item.recordId)}"]`);
      if (!row) continue;
      row.classList.add("is-faulty");
      row.dataset.faulty = "true";
      const flag = row.querySelector('[data-slot="row-flag"]');
      if (flag) flag.innerHTML = ` <span class="control-badge control-badge--excluded">${item.issue === "duplicate" ? "Doublon" : "Anomalie"}</span>`;
    }
    for (const ref of replay.anomaly?.affectedReferenceRecords ?? []) {
      if (ref.role !== "canonical") continue;
      proofSlot.querySelector(`tr[data-record-id="${CSS.escape(ref.recordId)}"]`)?.classList.add("is-reference");
    }
  }

  async function loadHistory(token = state.loadToken) {
    try {
      const history = await api.caseDecisions(state.caseId);
      if (token !== state.loadToken) return;
      state.latestDecisionId = history?.latestDecision?.decisionId ?? history?.decisions?.[0]?.decisionId ?? "initial";
      historySlot.innerHTML = renderHistory(history);
      historySlot.dataset.count = String(history?.decisions?.length ?? 0);
      refreshKeyHint();
    } catch (error) {
      if (token !== state.loadToken) return;
      historySlot.innerHTML = `<p class="field__error">Historique indisponible : ${esc(error.message)}</p>`;
    }
  }

  async function loadCase() {
    const token = ++state.loadToken;
    proofSlot.innerHTML = '<p class="loading">Chargement de la preuve de calcul…</p>';
    historySlot.innerHTML = '<p class="empty">Chargement de l\'historique…</p>';
    historySlot.dataset.count = "0";
    replaySlot.hidden = true;
    replaySlot.innerHTML = "";
    setMessage(replayMessage, "", "");
    setMessage(decisionMessage, "", "");
    const historyPromise = loadHistory(token);
    try {
      const proof = await api.proof(state.caseId);
      if (token !== state.loadToken) return;
      state.proof = proof;
      proofSlot.innerHTML = renderProof(proof);
      updateHeader();
      updateEffects();
    } catch (error) {
      if (token !== state.loadToken) return;
      proofSlot.innerHTML = `<p class="message" data-tone="error">Preuve indisponible : ${esc(error.message)}</p>`;
    }
    await historyPromise;
  }

  async function runReplay() {
    if (!state.caseId) return;
    const token = state.loadToken;
    replayBtn.disabled = true;
    replayBtn.setAttribute("aria-busy", "true");
    setMessage(replayMessage, "info", "Rejeu en cours sur une copie des fiches…");
    try {
      const replay = await api.replay(state.caseId);
      if (token !== state.loadToken) return;
      replaySlot.innerHTML = renderReplay(replay, state.proof?.proofHash);
      replaySlot.hidden = false;
      replayEnterAnimation(replaySlot, "is-entering");
      highlightRows(replay);
      setMessage(replayMessage, "", "");
      replayBtn.textContent = "Rejouer à nouveau";
    } catch (error) {
      if (token !== state.loadToken) return;
      setMessage(replayMessage, "error", `Rejeu impossible : ${error.message}`);
    } finally {
      replayBtn.disabled = false;
      replayBtn.removeAttribute("aria-busy");
    }
  }

  function validate() {
    clearErrors();
    const decision = selectedDecision();
    const reason = reasonInput.value.normalize("NFC").trim();
    let firstInvalid = null;
    if (!decision) {
      fieldError("decision", "Choisissez une option : accepter la correction ou laisser l'anomalie à vérifier.");
      firstInvalid ??= form.querySelector('input[name="decision"]');
    }
    if (charLength(reason) < REASON_MIN || charLength(reason) > REASON_MAX) {
      fieldError("reason", `Le motif est obligatoire et doit contenir entre ${REASON_MIN} et ${REASON_MAX} caractères.`);
      firstInvalid ??= reasonInput;
    }
    firstInvalid?.focus();
    return firstInvalid ? null : { decision, reason, actor: normalizeText(actorInput.value) || DEFAULT_ACTOR };
  }

  async function submitOnce(payload) {
    const caseId = state.caseId;
    const baseDecisionId = currentBaseDecisionId();
    const idempotencyKey = computeIdempotencyKey({ caseId, baseDecisionId, ...payload });
    submitBtn.setAttribute("aria-busy", "true");
    try {
      const result = await api.submitDecision(caseId, payload, { idempotencyKey, baseDecisionId });
      if (result.deduplicated) {
        setMessage(decisionMessage, "info", "Décision déjà enregistrée — aucun doublon ajouté. La même décision, avec le même motif et le même auteur, figure déjà dans l'historique.");
      } else {
        setMessage(decisionMessage, "success", `Décision enregistrée : ${decisionLabel(payload.decision)}. L'application du musée a été mise à jour.`);
      }
      decisionMessage.dataset.deduplicated = String(result.deduplicated);
      await loadHistory();
      if (onDecision) await onDecision({ caseId, result });
    } catch (error) {
      decisionMessage.dataset.deduplicated = "false";
      if (error.code === "VALIDATION_ERROR") {
        const field = error.details?.field;
        if (field === "reason" || field === "actor" || field === "decision") fieldError(field, error.message);
        setMessage(decisionMessage, "error", error.message);
      } else if (error.code === "IDEMPOTENCY_CONFLICT") {
        setMessage(decisionMessage, "error", "Cette clé d'idempotence a déjà servi pour une décision différente. Modifiez le motif ou le choix avant de réessayer.");
      } else if (error.status === 0 || error.status === 502) {
        setMessage(decisionMessage, "error", "Le microservice est injoignable : la décision n'a pas été enregistrée. Réessayez une fois le service redémarré.");
      } else {
        setMessage(decisionMessage, "error", `Enregistrement impossible : ${error.message}`);
      }
    } finally {
      submitBtn.removeAttribute("aria-busy");
    }
  }

  function onSubmit(event) {
    event.preventDefault();
    const payload = validate();
    if (!payload) return;
    // Les soumissions sont sérialisées : un double-clic envoie la même clé
    // d'idempotence et reçoit `deduplicated: true` au lieu de créer un doublon.
    state.submitChain = state.submitChain.then(() => submitOnce(payload));
  }

  function trapFocus(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = [...drawer.querySelectorAll(FOCUSABLE)].filter((el) => !el.closest("[hidden]") && el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === title)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function resetForm() {
    form.reset();
    actorInput.value = actorInput.value || DEFAULT_ACTOR;
    clearErrors();
    replayBtn.textContent = "Rejouer l'anomalie";
    refreshKeyHint();
  }

  /** Ouvre le panneau pour un cas. */
  async function open(caseId, { trigger = document.activeElement, summary = null } = {}) {
    clearTimeout(state.closeTimer);
    const sameCase = state.caseId === caseId;
    state.caseId = caseId;
    state.summary = summary;
    state.latestDecisionId = summary?.latestDecision?.decisionId ?? "initial";
    state.trigger = trigger instanceof HTMLElement ? trigger : null;
    if (!sameCase) {
      state.proof = null;
      resetForm();
    }
    root.dataset.caseId = caseId;
    drawer.dataset.caseId = caseId;
    updateHeader();
    updateEffects();
    root.hidden = false;
    document.body.classList.add("is-drawer-open");
    void root.offsetWidth;
    root.classList.add("is-open");
    title.focus({ preventScroll: true });
    refreshKeyHint();
    await loadCase();
  }

  /** Ferme le panneau et rend le focus au déclencheur. */
  function close() {
    if (root.hidden) return;
    root.classList.remove("is-open");
    document.body.classList.remove("is-drawer-open");
    state.closeTimer = setTimeout(() => {
      root.hidden = true;
    }, EXIT_MS);
    state.trigger?.focus?.();
  }

  /** Met à jour le résumé du cas (après rafraîchissement de l'application). */
  function updateSummary(summary) {
    if (!summary || summary.caseId !== state.caseId) return;
    state.summary = summary;
    if (summary.latestDecision?.decisionId) state.latestDecisionId = summary.latestDecision.decisionId;
    updateHeader();
    updateEffects();
    refreshKeyHint();
  }

  root.addEventListener("click", (event) => {
    if (event.target.closest('[data-action="close"]')) close();
  });
  root.addEventListener("keydown", trapFocus);
  replayBtn.addEventListener("click", runReplay);
  form.addEventListener("submit", onSubmit);
  form.addEventListener("input", refreshKeyHint);
  form.addEventListener("change", () => {
    if (selectedDecision()) fieldError("decision", "");
    refreshKeyHint();
  });

  return Object.freeze({
    open,
    close,
    updateSummary,
    isOpen: () => !root.hidden && root.classList.contains("is-open"),
    get caseId() {
      return state.caseId;
    },
  });
}
