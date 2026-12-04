import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { resetLoopback } from '../helpers/loopback';

const faults = vi.hoisted(() => ({ failUpdates: 0 }));

vi.mock('trystero', async () => {
  const loopback = await import('../helpers/loopback');
  type Send = (data: Uint8Array, target?: string) => Promise<unknown>;
  return {
    joinRoom: (config: unknown, roomId: string) => {
      const transport = loopback.joinRoom(config, roomId) as {
        makeAction(name: string): readonly [Send, unknown];
      };
      const make = transport.makeAction.bind(transport);
      transport.makeAction = (name) => {
        const [send, receive] = make(name);
        const faulty: Send = (data, target) => {
          if (faults.failUpdates > 0 && data[0] === 2) {
            faults.failUpdates -= 1;
            return Promise.reject(new Error('send failed'));
          }
          return send(data, target);
        };
        return [faulty, receive] as const;
      };
      return transport;
    },
  };
});

vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    whenSynced = Promise.resolve(true);
    destroy = vi.fn(async () => undefined);
  },
}));

async function peer(roomId: string) {
  vi.resetModules();
  const room = (await import('../../src/p2p/room')).joinSalle(roomId);
  await room.ready;
  return room;
}

describe('sync recovery', () => {
  beforeEach(() => {
    resetLoopback();
    faults.failUpdates = 0;
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('syncs a late joiner whose missing state is far above the live budget', async () => {
    const a = await peer('big-late-join');
    for (let index = 0; index < 900; index += 1) {
      a.getMap<string>('m').set(`k${index}`, 'x'.repeat(500));
    }
    expect(a.getSnapshot().docBytes).toBeGreaterThan(400 * 1024);
    const b = await peer('big-late-join');
    await vi.waitFor(() => expect(b.getMap('m').size).toBe(900));
    expect(b.getSnapshot().rejectedUpdates).toBe(0);
    await a.close();
    await b.close();
  });

  it('recovers updates dropped by the rate limit, and later ones', async () => {
    const a = await peer('burst');
    const b = await peer('burst');
    await vi.waitFor(() => expect(a.getSnapshot().peerIds).toHaveLength(1));
    for (let index = 0; index < 60; index += 1) a.getMap<number>('m').set(`k${index}`, index);
    await vi.waitFor(() => expect(b.getSnapshot().rejectedUpdates).toBeGreaterThan(0));

    await vi.advanceTimersByTimeAsync(11_000);
    await vi.waitFor(() => expect(b.getMap('m').size).toBe(60));
    a.getMap<number>('m').set('after', 1);
    await vi.waitFor(() => expect(b.getMap('m').has('after')).toBe(true));
    await a.close();
    await b.close();
  });

  it('delivers an update whose first send failed', async () => {
    const a = await peer('failed-send');
    const b = await peer('failed-send');
    await vi.waitFor(() => expect(a.getSnapshot().peerIds).toHaveLength(1));
    faults.failUpdates = 1;
    a.getMap<number>('m').set('lost', 1);
    await vi.waitFor(() => expect(a.getSnapshot().error).not.toBeNull());
    expect(b.getMap('m').has('lost')).toBe(false);

    await vi.advanceTimersByTimeAsync(6_000);
    await vi.waitFor(() => expect(b.getMap('m').has('lost')).toBe(true));
    await a.close();
    await b.close();
  });

  it('measures the real document size, so overwrites do not fill the room', async () => {
    const room = await peer('size');
    const map = room.getMap<string>('m');
    for (let index = 0; index < 3000; index += 1) map.set('same', 'x'.repeat(400));
    expect(room.getSnapshot().docBytes).toBeLessThan(2_000);
    await room.close();
  });

  it('accepts one reply per sync request and rejects a second, unsolicited one', async () => {
    const room = await peer('unsolicited');
    await vi.waitFor(() => expect(room.getSnapshot().state).not.toBe('connecting'));
    const replyWith = (key: string): Uint8Array => {
      const remote = new Y.Doc();
      remote.getMap('m').set(key, 1);
      const body = Y.encodeStateAsUpdate(remote);
      remote.destroy();
      const framed = new Uint8Array(body.byteLength + 1);
      framed[0] = 1;
      framed.set(body, 1);
      return framed;
    };
    const loopback = await import('../helpers/loopback');
    // Joining makes the room request one sync from this raw peer.
    const intruder = loopback.joinRoom({}, 'unsolicited') as {
      makeAction(name: string): readonly [(data: Uint8Array) => Promise<unknown>, unknown];
    };
    const [send] = intruder.makeAction('yjs-upd-v2');
    await vi.waitFor(() => expect(room.getSnapshot().peerIds).toHaveLength(1));

    await send(replyWith('asked'));
    await vi.waitFor(() => expect(room.getMap('m').has('asked')).toBe(true));
    await send(replyWith('unasked'));
    await vi.waitFor(() => expect(room.getSnapshot().rejectedUpdates).toBe(1));
    expect(room.getMap('m').has('unasked')).toBe(false);
    await room.close();
  });
});
