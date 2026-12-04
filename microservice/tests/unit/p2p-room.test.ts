import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { joinSalle } from '../../src/p2p/room';

/** Wire frame: one tag byte (0 sync request, 1 sync reply, 2 update) then the body. */
const frame = (kind: number, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(body.byteLength + 1);
  out[0] = kind;
  out.set(body, 1);
  return out;
};

const mockIdb = vi.hoisted(() => ({ hang: false, fail: false }));

const mockTransport = vi.hoisted(() => ({
  send: vi.fn(async () => []),
  receive: vi.fn(),
  onPeerJoin: vi.fn(),
  onPeerLeave: vi.fn(),
  leave: vi.fn(async () => undefined),
  joinRoom: vi.fn(),
}));

vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    whenSynced = mockIdb.hang
      ? new Promise<boolean>(() => undefined)
      : mockIdb.fail
        ? Promise.reject(new Error('blocked'))
        : Promise.resolve(true);
    destroy = vi.fn(async () => undefined);
  },
}));

vi.mock('trystero', () => ({
  joinRoom: mockTransport.joinRoom,
}));

describe('joinSalle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIdb.hang = false;
    mockIdb.fail = false;
    mockTransport.joinRoom.mockReturnValue({
      makeAction: () => [mockTransport.send, mockTransport.receive],
      onPeerJoin: mockTransport.onPeerJoin,
      onPeerLeave: mockTransport.onPeerLeave,
      leave: mockTransport.leave,
    });
  });

  it('rejects room IDs outside the wire and persistence format', () => {
    expect(() => joinSalle('../private')).toThrow(TypeError);
    expect(() => joinSalle('')).toThrow(TypeError);
    expect(() => joinSalle('x'.repeat(65))).toThrow(TypeError);
  });

  it('accepts only credential-free secure signaling relay URLs', () => {
    expect(() => joinSalle('bad-relay', { relayUrls: ['http://relay.example'] })).toThrow(TypeError);
    expect(() => joinSalle('bad-relay', { relayUrls: ['wss://user:secret@relay.example'] })).toThrow(TypeError);
    expect(() => joinSalle('bad-relay', { relayUrls: [] })).toThrow(TypeError);
  });

  it('creates one local-first session per room and sends local Yjs updates', async () => {
    const room = joinSalle('room-one');
    expect(joinSalle('room-one')).toBe(room);
    await expect(room.ready).resolves.toBe(true);
    await vi.waitFor(() => expect(room.getSnapshot().state).toBe('searching'));

    room.getMap<{ text: string }>('memories').set('memory-1', { text: 'Bonjour' });
    await vi.waitFor(() => expect(mockTransport.send).toHaveBeenCalled());
    expect(room.getMap<{ text: string }>('memories').get('memory-1')).toEqual({
      text: 'Bonjour',
    });
    await room.close();
  });

  it('applies remote Yjs updates without echoing them back to peers', async () => {
    const room = joinSalle('room-two');
    await room.ready;
    await vi.waitFor(() => expect(mockTransport.receive).toHaveBeenCalled());
    await vi.waitFor(() => expect(room.getSnapshot().state).toBe('searching'));

    const remoteDoc = new Y.Doc();
    remoteDoc.getMap('memories').set('memory-2', { text: 'Salut' });
    const update = frame(2, Y.encodeStateAsUpdate(remoteDoc));
    const receive = mockTransport.receive.mock.calls.at(-1)?.[0] as
      | ((data: Uint8Array, peerId: string) => void)
      | undefined;
    receive?.(update, 'peer-a');

    expect(room.getMap<{ text: string }>('memories').get('memory-2')).toEqual({
      text: 'Salut',
    });
    expect(mockTransport.send).not.toHaveBeenCalled();
    remoteDoc.destroy();
    await room.close();
  });

  it('tracks peers and rejects oversized or excessive updates', async () => {
    const room = joinSalle('room-three');
    await room.ready;
    await vi.waitFor(() => expect(mockTransport.onPeerJoin).toHaveBeenCalled());

    const onPeerJoin = mockTransport.onPeerJoin.mock.calls.at(-1)?.[0] as
      | ((peerId: string) => void)
      | undefined;
    const receive = mockTransport.receive.mock.calls.at(-1)?.[0] as
      | ((data: Uint8Array, peerId: string) => void)
      | undefined;
    onPeerJoin?.('peer-a');
    expect(room.getSnapshot().peerIds).toContain('peer-a');

    receive?.(new Uint8Array(1024 * 1024 + 1), 'peer-a');
    expect(room.getSnapshot().rejectedUpdates).toBe(1);
    const emptyDoc = new Y.Doc();
    const validUpdate = frame(2, Y.encodeStateAsUpdate(emptyDoc));
    for (let index = 0; index < 40; index += 1) receive?.(validUpdate, 'peer-a');
    expect(room.getSnapshot().rejectedUpdates).toBe(1);
    receive?.(validUpdate, 'peer-a');
    expect(room.getSnapshot().rejectedUpdates).toBe(2);
    emptyDoc.destroy();

    const onPeerLeave = mockTransport.onPeerLeave.mock.calls.at(-1)?.[0] as
      | ((peerId: string) => void)
      | undefined;
    onPeerLeave?.('peer-a');
    expect(room.getSnapshot().peerIds).not.toContain('peer-a');
    await room.close();
  });

  it('allows an immediate rejoin after close, with a fresh session', async () => {
    const first = joinSalle('room-close');
    await first.ready;
    await first.close();
    const second = joinSalle('room-close');
    expect(second).not.toBe(first);
    expect(second.getSnapshot().state).not.toBe('closed');
    await second.close();
  });

  it('falls back to memory when IndexedDB never answers, without blocking', async () => {
    mockIdb.hang = true;
    const room = joinSalle('room-slow-idb');
    await expect(room.ready).resolves.toBe(false);
    expect(room.getSnapshot().persistence).toBe('memory');
    expect(room.getSnapshot().error).toContain('mémoire');
    room.getMap<{ text: string }>('memories').set('m', { text: 'local' });
    expect(room.getMap<{ text: string }>('memories').get('m')).toEqual({ text: 'local' });
    await room.close();
  }, 10_000);

  it('reports IndexedDB failure as memory mode', async () => {
    mockIdb.fail = true;
    const room = joinSalle('room-failed-idb');
    await expect(room.ready).resolves.toBe(false);
    expect(room.getSnapshot().persistence).toBe('memory');
    await room.close();
  });

  it('answers a sync request with only the diff the requester is missing', async () => {
    const room = joinSalle('room-sync');
    await room.ready;
    await vi.waitFor(() => expect(mockTransport.receive).toHaveBeenCalled());
    room.getMap<{ text: string }>('memories').set('m1', { text: 'hello' });

    const remoteDoc = new Y.Doc();
    const receive = mockTransport.receive.mock.calls.at(-1)?.[0] as
      | ((data: Uint8Array, peerId: string) => void)
      | undefined;
    receive?.(frame(0, Y.encodeStateVector(remoteDoc)), 'peer-b');

    const reply = mockTransport.send.mock.calls.at(-1)?.[0] as Uint8Array;
    expect(reply[0]).toBe(1);
    Y.applyUpdate(remoteDoc, reply.subarray(1));
    expect(remoteDoc.getMap('memories').get('m1')).toEqual({ text: 'hello' });
    await room.close();
  });
});
