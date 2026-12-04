import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLoopback } from '../helpers/loopback';

const tab = vi.hoisted(() => ({ id: 'tab-0' }));

vi.mock('trystero', async () => {
  const loopback = await import('../helpers/loopback');
  return {
    get selfId() {
      return tab.id;
    },
    joinRoom: (config: unknown, roomId: string) =>
      loopback.joinRoom(`${(config as { appId: string }).appId}`, roomId, tab.id),
  };
});

type Identity = import('../../src/p2p/identity').Identity;

/** A fresh module instance is a separate tab. */
async function openTab(id: string, identity?: Identity) {
  vi.resetModules();
  const presenceModule = await import('../../src/p2p/presence');
  const identityModule = await import('../../src/p2p/identity');
  const own = identity ?? (await identityModule.generateIdentity());
  tab.id = id;
  const presence = await presenceModule.openPresence({ identity: own });
  return { presence, identity: own };
}

const count = (handle: { getView(): { count: number } }) => handle.getView().count;

describe('presence', () => {
  beforeEach(() => {
    resetLoopback();
  });

  it('counts two browsers as two souls and drops one when it leaves', async () => {
    const { buildSoulSnapshot, checkSouls } = await import('../../src/p2p/souls');
    const a = await openTab('tab-a');
    const b = await openTab('tab-b');
    await vi.waitFor(() => expect([count(a.presence), count(b.presence)]).toEqual([2, 2]));
    const check = checkSouls(buildSoulSnapshot(a.presence.getView().sessions));
    expect(check.faultyRecords).toHaveLength(0);

    await b.presence.close();
    await vi.waitFor(() => expect(count(a.presence)).toBe(1));
    await a.presence.close();
  });

  it('counts two tabs of one browser as two sessions and one soul', async () => {
    const { buildSoulSnapshot, checkSouls } = await import('../../src/p2p/souls');
    const first = await openTab('tab-1');
    const second = await openTab('tab-2', first.identity);
    await vi.waitFor(() => expect(count(first.presence)).toBe(2));
    expect(checkSouls(buildSoulSnapshot(first.presence.getView().sessions)).comparison).toMatchObject({
      initialValue: 2,
      estimatedCorrectedValue: 1,
    });
    await first.presence.close();
    await second.presence.close();
  });

  it('ignores forged, replayed, and malformed announcements', async () => {
    const a = await openTab('tab-a');
    const b = await openTab('tab-b');
    await vi.waitFor(() => expect(count(a.presence)).toBe(2));

    const loopback = await import('../helpers/loopback');
    const intruder = loopback.joinRoom({}, 'hall', 'tab-evil') as {
      makeAction(name: string): readonly [(data: unknown) => Promise<unknown>, unknown];
    };
    // The helper keys rooms by room id, so this raw peer shares the hall.
    const [send] = intruder.makeAction('presence-v1');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await send({ publicKey: a.identity.publicKey, joinedAt: Date.now(), signature: 'A'.repeat(86) });
    await send({ nonsense: true });

    const { canonicalPresenceBytes } = await import('../../src/p2p/canonical');
    const { generateIdentity, signBytes } = await import('../../src/p2p/identity');
    const announce = async (identity: Identity, sessionId: string) => {
      const fields = {
        appId: 'ndi2026-musee-2046-presence',
        sessionId,
        publicKey: identity.publicKey,
        joinedAt: Date.now(),
      };
      await send({
        publicKey: fields.publicKey,
        joinedAt: fields.joinedAt,
        signature: await signBytes(identity, canonicalPresenceBytes(fields)),
      });
    };
    // A genuine signature made for another tab, replayed by the intruder.
    await announce(a.identity, 'tab-a');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(count(a.presence)).toBe(2);

    // Control: the same channel accepts a correctly signed announcement.
    await announce(await generateIdentity(), 'tab-evil');
    await vi.waitFor(() => expect(count(a.presence)).toBe(3));
    await a.presence.close();
    await b.presence.close();
  });

  it('keeps the session while another handle is open', async () => {
    vi.resetModules();
    const { openPresence } = await import('../../src/p2p/presence');
    const identity = await (await import('../../src/p2p/identity')).generateIdentity();
    tab.id = 'tab-shared';
    const first = await openPresence({ identity });
    const second = await openPresence({ identity });
    await first.close();
    expect(second.getView().state).not.toBe('closed');
    expect(count(second)).toBe(1);
    await second.close();
  });
});
