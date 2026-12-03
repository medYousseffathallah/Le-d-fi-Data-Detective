/** Petits utilitaires DOM partagés (échappement HTML, libellés de statut). */

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Échappe une valeur pour insertion dans un gabarit HTML. */
export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

export const STATUS_LABELS = Object.freeze({
  unreviewed: "En attente de contrôle",
  accepted: "Correction validée",
  flagged: "Anomalie à vérifier",
});

export const DECISION_LABELS = Object.freeze({
  accepted: "Correction acceptée",
  flagged: "Anomalie laissée à vérifier",
});

/** Statut de décision → statut d'affichage (`accepted` | `flagged`). */
export function statusLabel(status) {
  return STATUS_LABELS[status] ?? "Statut inconnu";
}

export function decisionLabel(decision) {
  return DECISION_LABELS[decision] ?? String(decision ?? "Décision");
}

/** Relance une animation CSS d'entrée sur un élément. */
export function replayEnterAnimation(element, className) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
}
