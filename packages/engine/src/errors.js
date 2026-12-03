/**
 * Erreur de validation levée par le moteur.
 * `code` vaut toujours "VALIDATION_ERROR" afin que la couche HTTP puisse la
 * traduire directement en `422 VALIDATION_ERROR` ; `details.field` désigne
 * le champ fautif (ex. "records[3].beneficiariesM").
 */
export class EngineValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "EngineValidationError";
    this.code = "VALIDATION_ERROR";
    this.details = details;
  }
}
