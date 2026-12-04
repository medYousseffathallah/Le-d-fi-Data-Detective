import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLoopback } from '../helpers/loopback';

vi.mock('trystero', async () => {
  const loopback = await import('../helpers/loopback');
  return { joinRoom: loopback.joinRoom };
});

vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    whenSynced = Promise.resolve(true);
    destroy = vi.fn(async () => undefined);
  },
}));

type RoomModule = typeof import('../../src/p2p/room');

/** A fresh module instance is a separate peer: its own rooms, documents, and sessions. */
async function peer(): Promise<RoomModule['joinSalle']> {
  vi.resetModules();
  return (await import('../../src/p2p/room')).joinSalle;
}

describe('two in-memory peers', () => {
  beforeEach(() => {
    resetLoopback();
  });

  it('syncs state written before a late join (state-vector exchange)', async () => {
    const joinA = await peer();
    const roomA = joinA('loop-late');
    await roomA.ready;
    roomA.getMap<{ text: string }>('memories').set('m-early', { text: 'Avant l’arrivée' });

    const joinB = await peer();
    const roomB = joinB('loop-late');
    await roomB.ready;

    await vi.waitFor(() =>
      expect(roomB.getMap<{ text: string }>('memories').get('m-early')).toEqual({
        text: 'Avant l’arrivée',
      }),
    );
    expect(roomB.getSnapshot().peerIds).toHaveLength(1);
    await roomA.close();
    await roomB.close();
  });

  it('converges when both peers edit concurrently', async () => {
    const joinA = await peer();
    const roomA = joinA('loop-concurrent');
    await roomA.ready;
    const joinB = await peer();
    const roomB = joinB('loop-concurrent');
    await roomB.ready;
    await vi.waitFor(() => expect(roomA.getSnapshot().peerIds).toHaveLength(1));

    roomA.getMap<string>('memories').set('a', 'from A');
    roomB.getMap<string>('memories').set('b', 'from B');

    await vi.waitFor(() => {
      for (const room of [roomA, roomB]) {
        expect(room.getMap<string>('memories').get('a')).toBe('from A');
        expect(room.getMap<string>('memories').get('b')).toBe('from B');
      }
    });
    await roomA.close();
    await roomB.close();
  });

  it('reports the peer leaving and recovers when it rejoins', async () => {
    const joinA = await peer();
    const roomA = joinA('loop-rejoin');
    await roomA.ready;
    const joinB = await peer();
    const roomB = joinB('loop-rejoin');
    await roomB.ready;
    await vi.waitFor(() => expect(roomA.getSnapshot().peerIds).toHaveLength(1));

    await roomB.close();
    await vi.waitFor(() => expect(roomA.getSnapshot().peerIds).toHaveLength(0));
    expect(roomA.getSnapshot().state).toBe('searching');

    const roomB2 = (await peer())('loop-rejoin');
    await roomB2.ready;
    roomB2.getMap<string>('memories').set('after', 'retour');
    await vi.waitFor(() => expect(roomA.getMap<string>('memories').get('after')).toBe('retour'));
    await roomA.close();
    await roomB2.close();
  });

  it('keeps the local document when no peers ever appear', async () => {
    const join = await peer();
    const room = join('loop-alone');
    await room.ready;
    room.getMap<string>('memories').set('solo', 'local only');
    await vi.waitFor(() => expect(room.getSnapshot().state).toBe('searching'));
    expect(room.getMap<string>('memories').get('solo')).toBe('local only');
    await room.close();
  });
});
