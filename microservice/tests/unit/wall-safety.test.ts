import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLoopback } from '../helpers/loopback';
import { parseMemoryRecord } from '../../src/p2p/validation';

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

/** A fresh module instance is a separate visitor. */
async function visitor() {
  vi.resetModules();
  return {
    ...(await import('../../src/p2p/wall')),
    ...(await import('../../src/p2p/room')),
    ...(await import('../../src/p2p/identity')),
    ...(await import('../../src/p2p/signing')),
  };
}

async function openPair(roomId: string) {
  const author = await visitor();
  const wall = await author.openWall(roomId, { identity: await author.generateIdentity() });
  await wall.ready;
  const other = await visitor();
  const raw = other.joinSalle(roomId);
  await raw.ready;
  await vi.waitFor(() => expect(wall.getView().connection.peerIds).toHaveLength(1));
  return { author, wall, raw };
}

describe('wall safety', () => {
  beforeEach(() => {
    resetLoopback();
  });

  it('rejects timestamps far ahead of the local clock', async () => {
    const record = {
      id: 'm',
      roomId: 'r',
      text: 't',
      authorKey: 'ed25519:' + 'A'.repeat(43),
      signature: 'B'.repeat(86),
      createdAt: 1_000_000,
      lastTouched: 1_000_000,
    };
    expect(parseMemoryRecord(record, 'm', 'r', 1_000_000)).not.toBeNull();
    expect(parseMemoryRecord({ ...record, createdAt: 9e15, lastTouched: 9e15 }, 'm', 'r')).toBeNull();
    expect(parseMemoryRecord({ ...record, lastTouched: 1 }, 'm', 'r', 1_000_000)).toBeNull();
  });

  it('keeps other handles working when one is closed', async () => {
    const { openWall, generateIdentity } = await visitor();
    const identity = await generateIdentity();
    const first = await openWall('shared', { identity });
    const second = await openWall('shared', { identity });
    await second.ready;
    await first.close();

    await second.addMemory('toujours là');
    await vi.waitFor(() => expect(second.getView().memories).toHaveLength(1));
    expect(second.getView().connection.state).not.toBe('closed');
    await expect(first.addMemory('perdu')).rejects.toThrow('Ce mur est fermé.');
    await second.close();
    await expect(second.sendChat('perdu')).rejects.toThrow('Ce mur est fermé.');
  });

  it('restores a memory that a peer deletes or overwrites', async () => {
    const { wall, raw } = await openPair('repair');
    await wall.addMemory('à garder');
    await vi.waitFor(() => expect(raw.getMap('memories').size).toBe(1));
    const [id] = [...raw.getMap('memories').keys()] as [string];
    const original = raw.getMap('memories').get(id);

    raw.getMap('memories').delete(id);
    await vi.waitFor(() => expect(raw.getMap('memories').get(id)).toEqual(original));
    raw.getMap('memories').set(id, { junk: true });
    await vi.waitFor(() => expect(raw.getMap('memories').get(id)).toEqual(original));
    expect(wall.getView().memories.map((memory) => memory.text)).toEqual(['à garder']);
    await wall.close();
    await raw.close();
  });

  it('does not let a peer age a memory out of sight', async () => {
    const { wall, raw } = await openPair('aging');
    await wall.addMemory('récent');
    await vi.waitFor(() => expect(raw.getMap('memories').size).toBe(1));
    const [id] = [...raw.getMap('memories').keys()] as [string];
    const map = raw.getMap<Record<string, unknown>>('memories');
    await vi.waitFor(() => expect(wall.getView().memories).toHaveLength(1));
    const original = map.get(id)!;

    map.set(id, { ...original, lastTouched: 1 });
    await vi.waitFor(() => expect(map.get(id)?.lastTouched).toBe(original.lastTouched));
    expect(wall.getView().memories[0]?.faded).toBe(false);
    await wall.close();
    await raw.close();
  });
});
