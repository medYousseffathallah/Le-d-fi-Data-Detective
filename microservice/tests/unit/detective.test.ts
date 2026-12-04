import { describe, expect, it, vi } from 'vitest';
import {
  loadSoulDecision,
  saveSoulDecision,
  soulDecisionIdempotencyKey,
  submitSoulDecision,
} from '../../src/p2p/decision';
import {
  fetchLatestSoulReview,
  fetchSoulReview,
  loadLastSoulReviewId,
  SOUL_CASE_ID,
  SOUL_CONFIG,
  SoulCheckError,
  verifySouls,
  type SoulVerdict,
} from '../../src/p2p/detective';
import type { SoulRecord } from '../../src/p2p/souls';

const records: readonly SoulRecord[] = [
  { recordId: 'sess-a', participantHash: 'p1', value: 1, gallery: 'hall' },
  { recordId: 'sess-b', participantHash: 'p1', value: 1, gallery: 'hall' },
  { recordId: 'sess-c', participantHash: 'p2', value: 1, gallery: 'hall' },
];

const proofHash = 'a'.repeat(64);
const reviewId = `rev_${'a'.repeat(32)}`;
const serviceUrl = 'https://detective.example';

const remoteDecision = {
  decisionId: 'dec_1',
  caseId: SOUL_CASE_ID,
  decision: 'flagged',
  reason: 'deux onglets',
  actor: 'Ada',
  initialValue: 3,
  estimatedCorrectedValue: 2,
  delta: -1,
  proofHash,
  idempotencyKey: null,
  createdAt: '2026-12-04T10:00:00.000Z',
  reviewId,
};

const reviewResult = () => ({
  sourceDataPreserved: true,
  anomaly: {
    summary: '1 doublon',
    faultyRecords: [
      {
        recordId: 'sess-b',
        issue: 'duplicate',
        reason: 'Doublon exact de sess-a.',
        duplicateOf: 'sess-a',
        excludedValue: 1,
      },
    ],
  },
  comparison: {
    initialValue: 3,
    estimatedCorrectedValue: 2,
    delta: -1,
    deltaPercent: -33.33,
    impactExplanation: 'Une âme comptée deux fois.',
  },
  reproducibility: { proofHash },
});

const reviewMeta = () => ({
  reviewId,
  caseId: SOUL_CASE_ID,
  ruleType: 'sum_deduplicate',
  proofHash,
  createdAt: '2026-12-04T09:00:00.000Z',
});

const postBody = (latestDecision: unknown = null) => ({
  deduplicated: false,
  review: reviewMeta(),
  result: reviewResult(),
  latestDecision,
  decisions: latestDecision ? [latestDecision] : [],
});

const getBody = () => ({
  review: reviewMeta(),
  snapshot: { ruleType: 'sum_deduplicate', records, config: SOUL_CONFIG },
  result: reviewResult(),
  latestDecision: remoteDecision,
  decisions: [remoteDecision, { broken: true }],
});

const answering = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

const memoryStore = () => {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
};

describe('verifySouls with /api/v1/reviews', () => {
  it('posts a soul review with only the whitelisted fields and safe fetch options', async () => {
    const fetcher = answering(postBody(), 201);
    const store = memoryStore();
    const leaky = records.map((record) => ({ ...record, sessionId: 'secret-transport-id' }));
    const verdict = await verifySouls(leaky, { serviceUrl, fetcher, store });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://detective.example/api/v1/reviews');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
    });
    const sent = JSON.parse(init!.body as string) as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(['caseId', 'config', 'records', 'ruleType']);
    expect(sent).toEqual({
      caseId: 'case-soul-counter',
      ruleType: 'sum_deduplicate',
      records,
      config: SOUL_CONFIG,
    });
    expect(init!.body).not.toContain('secret');
    expect(verdict).toMatchObject({
      source: 'service',
      proofHash,
      reviewId,
      deduplicated: false,
      latestDecision: null,
      summary: '1 doublon',
      impactExplanation: 'Une âme comptée deux fois.',
    });
    expect(verdict.faultyRecords).toEqual([
      {
        recordId: 'sess-b',
        issue: 'duplicate',
        duplicateOf: 'sess-a',
        excludedValue: 1,
        reason: 'Doublon exact de sess-a.',
      },
    ]);
    expect(verdict.comparison).toMatchObject({ estimatedCorrectedValue: 2, deltaPercent: -33.33 });
    expect(loadLastSoulReviewId(store)).toBe(reviewId);
  });

  it('reads a replayed review (200) and its latest decision', async () => {
    const verdict = await verifySouls(records, {
      serviceUrl,
      fetcher: answering({ ...postBody(remoteDecision), deduplicated: true }),
      store: memoryStore(),
    });
    expect(verdict.deduplicated).toBe(true);
    expect(verdict.latestDecision).toMatchObject({ decisionId: 'dec_1', decision: 'flagged' });
  });

  it('sends nothing without a service URL', async () => {
    const fetcher = answering(postBody());
    const verdict = await verifySouls(records, { fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(verdict.source).toBe('local');
    expect(verdict.faultyRecords).toHaveLength(1);
  });

  it('short-circuits an empty hall without calling the service', async () => {
    const fetcher = answering({}, 422);
    const verdict = await verifySouls([], { serviceUrl, fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(verdict).toMatchObject({ source: 'local', comparison: { initialValue: 0, deltaPercent: null } });
    expect(verdict.fallbackReason).toBeUndefined();
  });

  it.each([
    ['a raw key hash', { participantHash: 'f'.repeat(64) }],
    ['a transport id', { recordId: 'tab-1' }],
    ['a value other than 1', { value: 2 }],
    ['another gallery', { gallery: 'sante' }],
    ['a p0 pseudonym', { participantHash: 'p0' }],
  ])('refuses %s before any remote call', async (_name, patch) => {
    const fetcher = answering(postBody());
    const bad = [{ ...records[0]!, ...patch } as unknown as SoulRecord];
    await expect(verifySouls(bad, { serviceUrl, fetcher })).rejects.toBeInstanceOf(SoulCheckError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([404, 405, 501])('falls back locally when the service has no reviews (%i)', async (status) => {
    const verdict = await verifySouls(records, { serviceUrl, fetcher: answering({}, status) });
    expect(verdict.source).toBe('local');
    expect(verdict.fallbackReason).toBe('Service sans revues : vérification locale.');
    expect(verdict.comparison.estimatedCorrectedValue).toBe(2);
  });

  it.each([
    ['a server error', answering({}, 500)],
    ['a network failure', vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('down')))],
  ])('falls back to the local check on %s', async (_name, fetcher) => {
    const verdict = await verifySouls(records, { serviceUrl, fetcher });
    expect(verdict.source).toBe('local');
    expect(verdict.fallbackReason).toBe('Service injoignable : vérification locale.');
    expect(verdict.comparison.estimatedCorrectedValue).toBe(2);
  });

  const tampered: Array<[string, (body: ReturnType<typeof postBody>) => void]> = [
    ['a reviewId not derived from the proof', (body) => (body.review.reviewId = `rev_${'b'.repeat(32)}`)],
    ['a review proofHash mismatch', (body) => (body.review.proofHash = 'c'.repeat(64))],
    ['another case', (body) => (body.review.caseId = 'case-dup-arnm')],
    ['another rule', (body) => (body.review.ruleType = 'avg_exclude_missing')],
    ['mutated source data', (body) => (body.result.sourceDataPreserved = false)],
    ['a wrong initial value', (body) => (body.result.comparison.initialValue = 4)],
    ['a wrong corrected value', (body) => (body.result.comparison.estimatedCorrectedValue = 3)],
    ['a different duplicate', (body) => (body.result.anomaly.faultyRecords[0]!.duplicateOf = 'sess-c')],
    ['a malformed proofHash', (body) => (body.result.reproducibility.proofHash = 'nope')],
  ];
  it.each(tampered)('rejects a response with %s', async (_name, mutate) => {
    const body = postBody();
    mutate(body);
    const store = memoryStore();
    const verdict = await verifySouls(records, { serviceUrl, fetcher: answering(body, 201), store });
    expect(verdict.source).toBe('local');
    expect(verdict.fallbackReason).toBe('Réponse du service inutilisable.');
    expect(loadLastSoulReviewId(store)).toBeNull();
  });

  it('rejects a non-JSON success body', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('<html>', { status: 200 }));
    const verdict = await verifySouls(records, { serviceUrl, fetcher });
    expect(verdict.fallbackReason).toBe('Réponse du service inutilisable.');
  });

  it('falls back when the service is too slow to answer', async () => {
    const fetcher = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const verdict = await verifySouls(records, { serviceUrl, fetcher, timeoutMs: 10 });
    expect(verdict.source).toBe('local');
  });

  it('applies the same timeout to a body that never ends', async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(new ReadableStream({ start: () => undefined }), { status: 201 }),
    );
    const verdict = await verifySouls(records, { serviceUrl, fetcher, timeoutMs: 20 });
    expect(verdict.source).toBe('local');
    expect(verdict.fallbackReason).toBe('Service injoignable : vérification locale.');
  });

  it.each([400, 413, 415, 422])('surfaces a %i as a SoulCheckError', async (status) => {
    await expect(verifySouls(records, { serviceUrl, fetcher: answering({}, status) })).rejects.toThrow(
      SoulCheckError,
    );
  });

  it.each(['http://detective.example', 'https://user:pw@detective.example', 'not a url'])(
    'rejects the unsafe service address %s',
    async (url) => {
      const fetcher = answering(postBody());
      await expect(verifySouls(records, { serviceUrl: url, fetcher })).rejects.toThrow(SoulCheckError);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it('allows plain http on the local machine', async () => {
    const fetcher = answering(postBody(), 201);
    await verifySouls(records, { serviceUrl: 'http://127.0.0.1:4000', fetcher, store: memoryStore() });
    expect(fetcher.mock.calls[0]![0]).toBe('http://127.0.0.1:4000/api/v1/reviews');
  });
});

describe('fetchSoulReview / fetchLatestSoulReview', () => {
  it('reads a review by id, re-checks it, and lists its valid decisions', async () => {
    const fetcher = answering(getBody());
    const response = await fetchSoulReview(reviewId, { serviceUrl, fetcher });
    expect(fetcher.mock.calls[0]![0]).toBe(`https://detective.example/api/v1/reviews/${reviewId}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error' });
    expect(response.ok && response.found).toBe(true);
    if (!response.ok || !response.found) return;
    expect(response.verdict).toMatchObject({ source: 'service', reviewId, proofHash });
    expect(response.verdict.latestDecision?.decisionId).toBe('dec_1');
    expect(response.decisions).toHaveLength(1);
  });

  it('reads the latest review of the soul case', async () => {
    const fetcher = answering(getBody());
    const response = await fetchLatestSoulReview({ serviceUrl, fetcher });
    expect(fetcher.mock.calls[0]![0]).toBe(
      'https://detective.example/api/v1/cases/case-soul-counter/reviews/latest',
    );
    expect(response).toMatchObject({ ok: true, found: true });
  });

  it('tells "no review yet" apart from "no reviews route"', async () => {
    const notFound = { error: { code: 'REVIEW_NOT_FOUND', message: 'Revue introuvable.' } };
    const noRoute = { error: { code: 'ROUTE_NOT_FOUND', message: 'Route introuvable.' } };
    expect(await fetchLatestSoulReview({ serviceUrl, fetcher: answering(notFound, 404) })).toEqual({
      ok: true,
      found: false,
    });
    expect(await fetchLatestSoulReview({ serviceUrl, fetcher: answering(noRoute, 404) })).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await fetchSoulReview(reviewId, { serviceUrl, fetcher: answering({}, 501) })).toMatchObject({
      ok: false,
      status: 501,
    });
  });

  it('refuses a stored snapshot that does not match its result', async () => {
    const body = getBody();
    body.snapshot.records = [records[0]!, records[2]!];
    const response = await fetchSoulReview(reviewId, { serviceUrl, fetcher: answering(body) });
    expect(response).toMatchObject({ ok: false, reason: 'Réponse du service inutilisable.' });
  });

  it('never calls the service for an invalid id, a missing URL or when unreachable', async () => {
    const fetcher = answering(getBody());
    expect(await fetchSoulReview('../../cases', { serviceUrl, fetcher })).toMatchObject({ ok: false });
    expect(await fetchLatestSoulReview({ fetcher })).toMatchObject({ ok: false });
    expect(fetcher).not.toHaveBeenCalled();
    const down = vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('down')));
    expect(await fetchLatestSoulReview({ serviceUrl, fetcher: down })).toMatchObject({ ok: false });
  });
});

describe('soul decision on the device', () => {
  it('requires a reason to flag and survives a reload', async () => {
    const store = memoryStore();
    const verdict = await verifySouls(records);
    expect(() => saveSoulDecision(verdict, { choice: 'flagged', author: 'moi' }, store)).toThrow(
      SoulCheckError,
    );
    expect(loadSoulDecision(store)).toBeNull();
    saveSoulDecision(verdict, { choice: 'flagged', reason: 'deux personnes', author: 'moi' }, store, 42);
    expect(loadSoulDecision(store)).toMatchObject({
      choice: 'flagged',
      reason: 'deux personnes',
      decidedAt: 42,
      proofHash: verdict.proofHash,
    });
  });

  it('accepts without a reason and ignores corrupted storage', async () => {
    const store = memoryStore();
    saveSoulDecision(await verifySouls(records), { choice: 'accepted', author: 'moi' }, store);
    expect(loadSoulDecision(store)?.choice).toBe('accepted');
    store.setItem('musee-2046-soul-decision', '{oops');
    expect(loadSoulDecision(store)).toBeNull();
  });

  it('loads a decision written by the previous version and drops malformed new fields', () => {
    const store = memoryStore();
    const legacy = {
      choice: 'accepted',
      reason: '',
      author: 'moi',
      decidedAt: 7,
      comparison: { initialValue: 3, estimatedCorrectedValue: 2, delta: -1, deltaPercent: -33.33 },
      proofHash: 'f'.repeat(64),
      source: 'local',
    };
    store.setItem('musee-2046-soul-decision', JSON.stringify(legacy));
    expect(loadSoulDecision(store)).toEqual(legacy);
    store.setItem(
      'musee-2046-soul-decision',
      JSON.stringify({ ...legacy, reviewId: 42, decisionId: 'dec_9', persisted: 'cloud' }),
    );
    expect(loadSoulDecision(store)).toEqual({ ...legacy, decisionId: 'dec_9' });
  });
});

describe('soulDecisionIdempotencyKey', () => {
  it('is deterministic, normalized, and tied to the base decision', () => {
    const key = soulDecisionIdempotencyKey(reviewId, { choice: 'flagged', reason: 'Deux  onglets ', author: 'Ada' });
    expect(key).toMatch(/^souls-[0-9a-f]{16}-[0-9a-f]{16}$/);
    expect(soulDecisionIdempotencyKey(reviewId, { choice: 'flagged', reason: 'deux onglets', author: ' ada' })).toBe(
      key,
    );
    expect(
      soulDecisionIdempotencyKey(reviewId, {
        choice: 'flagged',
        reason: 'deux onglets',
        author: 'Ada',
        baseDecisionId: 'dec_1',
      }),
    ).not.toBe(key);
    expect(soulDecisionIdempotencyKey(reviewId, { choice: 'accepted', reason: 'deux onglets', author: 'Ada' })).not.toBe(
      key,
    );
  });
});

describe('submitSoulDecision', () => {
  const serviceVerdict = async (): Promise<SoulVerdict> =>
    verifySouls(records, { serviceUrl, fetcher: answering(postBody(), 201), store: memoryStore() });

  it('records the decision on the review (201) and mirrors it on the device', async () => {
    const verdict = await serviceVerdict();
    const store = memoryStore();
    const fetcher = answering({ deduplicated: false, decision: remoteDecision, decisions: [remoteDecision] }, 201);
    const decision = await submitSoulDecision(
      verdict,
      { choice: 'flagged', reason: '  deux onglets ', author: ' Ada ', baseDecisionId: 'dec_0' },
      { serviceUrl, fetcher, store, now: 99 },
    );
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`https://detective.example/api/v1/reviews/${reviewId}/decisions`);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error' });
    const headers = init!.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Idempotency-Key']).toBe(
      soulDecisionIdempotencyKey(reviewId, {
        choice: 'flagged',
        reason: 'deux onglets',
        author: 'Ada',
        baseDecisionId: 'dec_0',
      }),
    );
    expect(JSON.parse(init!.body as string)).toEqual({ decision: 'flagged', reason: 'deux onglets', actor: 'Ada' });
    expect(decision).toMatchObject({
      choice: 'flagged',
      reason: 'deux onglets',
      author: 'Ada',
      decidedAt: 99,
      reviewId,
      decisionId: 'dec_1',
      persisted: 'service',
    });
    expect(decision).not.toHaveProperty('fallbackReason');
    expect(loadSoulDecision(store)).toMatchObject({ decisionId: 'dec_1', persisted: 'service', reviewId });
  });

  it('substitutes a default reason for an empty accept, on the request only', async () => {
    const fetcher = answering({ decision: { ...remoteDecision, decision: 'accepted' } }, 201);
    const decision = await submitSoulDecision(
      await serviceVerdict(),
      { choice: 'accepted' },
      { serviceUrl, fetcher, store: memoryStore() },
    );
    expect(JSON.parse(fetcher.mock.calls[0]![1]!.body as string)).toEqual({
      decision: 'accepted',
      reason: 'Contrôle accepté.',
      actor: 'Visiteur',
    });
    expect(decision).toMatchObject({ reason: '', author: 'Visiteur', persisted: 'service' });
  });

  it.each([409, 422])('throws on a %i and stores nothing', async (status) => {
    const store = memoryStore();
    await expect(
      submitSoulDecision(
        await serviceVerdict(),
        { choice: 'flagged', reason: 'deux onglets' },
        { serviceUrl, fetcher: answering({}, status), store },
      ),
    ).rejects.toBeInstanceOf(SoulCheckError);
    expect(loadSoulDecision(store)).toBeNull();
  });

  it.each([
    ['a missing review (404)', answering({ error: { code: 'REVIEW_NOT_FOUND' } }, 404)],
    ['a server error', answering({}, 503)],
    ['a network failure', vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('down')))],
  ])('keeps the decision locally on %s', async (_name, fetcher) => {
    const store = memoryStore();
    const decision = await submitSoulDecision(
      await serviceVerdict(),
      { choice: 'flagged', reason: 'deux onglets' },
      { serviceUrl, fetcher, store },
    );
    expect(decision.persisted).toBe('local');
    expect(decision.fallbackReason).toBeTruthy();
    expect(loadSoulDecision(store)).toMatchObject({ persisted: 'local', reviewId });
  });

  it('keeps the decision locally when the verdict is local, without any request', async () => {
    const fetcher = answering({}, 201);
    const store = memoryStore();
    const decision = await submitSoulDecision(
      await verifySouls(records),
      { choice: 'flagged', reason: 'deux onglets', author: 'Ada' },
      { serviceUrl, fetcher, store },
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(decision).toMatchObject({ persisted: 'local', source: 'local' });
    expect(decision.fallbackReason).toBeUndefined();
  });

  it('validates the reason and the author before sending', async () => {
    const fetcher = answering({}, 201);
    const verdict = await serviceVerdict();
    const options = { serviceUrl, fetcher, store: memoryStore() };
    await expect(submitSoulDecision(verdict, { choice: 'flagged', reason: 'non' }, options)).rejects.toThrow(
      SoulCheckError,
    );
    await expect(
      submitSoulDecision(verdict, { choice: 'flagged', reason: 'x'.repeat(1_001) }, options),
    ).rejects.toThrow(SoulCheckError);
    await expect(
      submitSoulDecision(verdict, { choice: 'flagged', reason: 'deux onglets', author: 'a'.repeat(121) }, options),
    ).rejects.toThrow(SoulCheckError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
