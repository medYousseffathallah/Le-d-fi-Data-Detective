import { checkSouls, snapshotHash, type SoulCheck, type SoulDuplicate, type SoulRecord } from './souls';

/**
 * Optional Data Detective check of a frozen soul snapshot. Call it only on an
 * explicit visitor action. Only the four pseudonymous record fields are sent;
 * when the service cannot answer, the check runs locally instead.
 */

const DEFAULT_TIMEOUT_MS = 4_000;
const REPLAY_PATH = 'api/v1/replay/custom';

export interface DetectiveOptions {
  /** Base URL of the Data Detective service. Without it nothing is sent. */
  readonly serviceUrl?: string;
  readonly timeoutMs?: number;
  readonly fetcher?: typeof fetch;
}

export interface SoulVerdict extends SoulCheck {
  readonly source: 'service' | 'local';
  /** The service proofHash, or the local snapshot hash. See `source`. */
  readonly proofHash: string;
  /** Service text, to be rendered as text only. */
  readonly summary?: string;
  readonly impactExplanation?: string;
  /** French, set when a configured service could not be used. */
  readonly fallbackReason?: string;
}

/** The service refused the snapshot; the message is French and safe to display. */
export class SoulCheckError extends Error {}

function replayUrl(serviceUrl: string): string {
  const base = new URL(serviceUrl.endsWith('/') ? serviceUrl : `${serviceUrl}/`);
  const local = base.hostname === 'localhost' || base.hostname === '127.0.0.1';
  if (base.username || base.password || !(base.protocol === 'https:' || (local && base.protocol === 'http:'))) {
    throw new SoulCheckError('Adresse du service de vérification invalide.');
  }
  return new URL(REPLAY_PATH, base).href;
}

function requestBody(records: readonly SoulRecord[]): string {
  return JSON.stringify({
    ruleType: 'sum_deduplicate',
    // Rebuilt field by field so that nothing else can leave the device.
    records: records.map(({ recordId, participantHash, value, gallery }) => ({
      recordId,
      participantHash,
      value,
      gallery,
    })),
    config: {
      valueField: 'value',
      recordIdField: 'recordId',
      uniqueKeyFields: ['participantHash'],
      galleryField: 'gallery',
      unit: 'âmes',
      entityLabelSingular: 'âme',
      entityLabelPlural: 'âmes',
    },
  });
}

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const optionalText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value.slice(0, 1_000) : undefined;

function parseVerdict(body: unknown): SoulVerdict | null {
  const root = asObject(body);
  const comparison = asObject(root.comparison);
  const anomaly = asObject(root.anomaly);
  const { proofHash } = asObject(root.reproducibility);
  const { initialValue, estimatedCorrectedValue, delta, deltaPercent } = comparison;
  if (
    root.sourceDataPreserved !== true ||
    typeof proofHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(proofHash) ||
    typeof initialValue !== 'number' ||
    typeof estimatedCorrectedValue !== 'number' ||
    typeof delta !== 'number' ||
    typeof deltaPercent !== 'number'
  ) {
    return null;
  }
  const faultyRecords: SoulDuplicate[] = [];
  for (const entry of Array.isArray(anomaly.faultyRecords) ? anomaly.faultyRecords : []) {
    const { recordId, duplicateOf } = asObject(entry);
    if (typeof recordId !== 'string' || typeof duplicateOf !== 'string') return null;
    faultyRecords.push({ recordId, issue: 'duplicate', duplicateOf, excludedValue: 1 });
  }
  return {
    source: 'service',
    sourceDataPreserved: true,
    proofHash,
    faultyRecords,
    comparison: {
      initialValue,
      estimatedCorrectedValue,
      delta,
      deltaPercent,
      percentBase: 'initial',
      unit: 'âmes',
    },
    summary: optionalText(anomaly.summary),
    impactExplanation: optionalText(comparison.impactExplanation),
  };
}

export async function verifySouls(
  records: readonly SoulRecord[],
  options: DetectiveOptions = {},
): Promise<SoulVerdict> {
  const local = async (fallbackReason?: string): Promise<SoulVerdict> => ({
    ...checkSouls(records),
    source: 'local',
    proofHash: await snapshotHash(records),
    ...(fallbackReason ? { fallbackReason } : {}),
  });
  if (!options.serviceUrl) return local();
  const url = replayUrl(options.serviceUrl);
  const fetcher = options.fetcher ?? fetch;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: requestBody(records),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: abort.signal,
    });
    if (response.status >= 400 && response.status < 500) {
      throw new SoulCheckError(`Le service a refusé la vérification (erreur ${response.status}).`);
    }
    const verdict = response.ok ? parseVerdict(await response.json()) : null;
    return verdict ?? (await local('Réponse du service inutilisable : vérification locale.'));
  } catch (error) {
    if (error instanceof SoulCheckError) throw error;
    return local('Service injoignable : vérification locale.');
  } finally {
    clearTimeout(timer);
  }
}
