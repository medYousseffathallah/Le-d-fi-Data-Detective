/**
 * Erreurs HTTP normalisées : `{ error: { code, message, details? } }`.
 */
import { EngineValidationError } from "../../engine/src/index.js";

export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {object} [details]
   * @param {Record<string, string>} [headers]
   */
  constructor(status, code, message, details, headers) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
    this.headers = headers ?? {};
  }
}

function isEngineValidationError(err) {
  return (
    err instanceof EngineValidationError ||
    (err !== null && typeof err === "object" && err.name === "EngineValidationError" && err.code === "VALIDATION_ERROR")
  );
}

/**
 * Traduit une erreur en réponse HTTP.
 * @returns {{ status: number, headers: Record<string, string>, body: { error: { code: string, message: string, details?: object } } }}
 */
export function toErrorResponse(err) {
  if (err instanceof HttpError) {
    const error = { code: err.code, message: err.message };
    if (err.details !== undefined) error.details = err.details;
    return { status: err.status, headers: { ...err.headers }, body: { error } };
  }
  if (isEngineValidationError(err)) {
    const error = { code: "VALIDATION_ERROR", message: err.message };
    if (err.details !== undefined && err.details !== null && Object.keys(err.details).length > 0) {
      error.details = { ...err.details };
    }
    return { status: 422, headers: {}, body: { error } };
  }
  return {
    status: 500,
    headers: {},
    body: { error: { code: "INTERNAL_ERROR", message: "Erreur interne du service." } },
  };
}
