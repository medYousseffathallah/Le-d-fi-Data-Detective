import { describe, expect, it, vi } from 'vitest';
import { loadSoulDecision, saveSoulDecision } from '../../src/p2p/decision';
import { SoulCheckError, verifySouls } from '../../src/p2p/detective';
import type { SoulRecord } from '../../src/p2p/souls';

const records: readonly SoulRecord[] = [
  { recordId: 'sess-a', participantHash: 'p1', value: 1, gallery: 'hall' },
  { recordId: 'sess-b', participantHash: 'p1', value: 1, gallery: 'hall' },
  { recordId: 'sess-c', participantHash: 'p2', value: 1, gallery: 'hall' },
];

const proofHash = 'a'.repeat(64);
const serviceBody = {
  sourceDataPreserved: true,
  anomaly: {
    summary: '1 doublon',
    faultyRecords: [{ recordId: 'sess-b', issue: 'duplicate', duplicateOf: 'sess-a' }],
  },
  comparison: { initialValue: 3, estimatedCorrectedValue: 2, delta: -1, deltaPercent: -33.33 },
  reproducibility: { proofHash },
};
const serviceUrl = 'https://detective.example';
const answering = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

describe('verifySouls', () => {
  it('sends only the whitelisted fields and returns the service proof', async () => {
    const fetcher = answering(serviceBody);
    const leaky = records.map((record) => ({ ...record, sessionId: 'secret-transport-id' }));
    const verdict = await verifySouls(leaky, { serviceUrl, fetcher });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://detective.example/api/v1/replay/custom');
    const sent = JSON.parse(init!.body as string) as { ruleType: string; records: unknown[] };
    expect(sent.ruleType).toBe('sum_deduplicate');
    expect(sent.records).toEqual(records);
    expect(init!.body).not.toContain('secret');
    expect(verdict).toMatchObject({ source: 'service', proofHash, summary: '1 doublon' });
    expect(verdict.comparison.estimatedCorrectedValue).toBe(2);
  });

  it('sends nothing without a service URL', async () => {
    const fetcher = answering(serviceBody);
    const verdict = await verifySouls(records, { fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    expect(verdict.source).toBe('local');
    expect(verdict.faultyRecords).toHaveLength(1);
  });

  it.each([
    ['a server error', answering({}, 500)],
    ['an unusable answer', answering({ sourceDataPreserved: true })],
    ['a network failure', vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('down')))],
  ])('falls back to the local check on %s', async (_name, fetcher) => {
    const verdict = await verifySouls(records, { serviceUrl, fetcher });
    expect(verdict.source).toBe('local');
    expect(verdict.fallbackReason).toBeTruthy();
    expect(verdict.comparison.estimatedCorrectedValue).toBe(2);
  });

  it('falls back when the service is too slow', async () => {
    const fetcher = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const verdict = await verifySouls(records, { serviceUrl, fetcher, timeoutMs: 10 });
    expect(verdict.source).toBe('local');
  });

  it('surfaces a 422 and rejects a plain-http remote service', async () => {
    await expect(
      verifySouls(records, { serviceUrl, fetcher: answering({}, 422) }),
    ).rejects.toThrow('422');
    await expect(verifySouls(records, { serviceUrl: 'http://detective.example' })).rejects.toThrow(
      SoulCheckError,
    );
  });
});

describe('soul decision', () => {
  const memoryStore = () => {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
  };

  it('requires a reason to flag and survives a reload', async () => {
    const store = memoryStore();
    const verdict = await verifySouls(records);
    expect(() => saveSoulDecision(verdict, { choice: 'flagged', author: 'moi' }, store)).toThrow(
      SoulCheckError,
    );
    expect(loadSoulDecision(store)).toBeNull();
    saveSoulDecision(
      verdict,
      { choice: 'flagged', reason: 'deux personnes', author: 'moi' },
      store,
      42,
    );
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
});
