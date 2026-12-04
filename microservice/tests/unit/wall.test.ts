import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { generateIdentity } from '../../src/p2p/identity';
import { signMemory } from '../../src/p2p/signing';
import { FADE_TAU_MS } from '../../src/p2p/fading';
import { openWall, WallError } from '../../src/p2p/wall';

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
    whenSynced = Promise.resolve(true);
    destroy = vi.fn(async () => undefined);
  },
}));

vi.mock('trystero', () => ({
  joinRoom: mockTransport.joinRoom,
}));

const NOW = 1_800_000_000_000;

/** Deliver a Yjs update to the room as if a peer sent it (frame kind 2 = update). */
function deliverFromPeer(build: (doc: Y.Doc) => void): void {
  const remote = new Y.Doc();
  build(remote);
  const body = Y.encodeStateAsUpdate(remote);
  const framed = new Uint8Array(body.byteLength + 1);
  framed[0] = 2;
  framed.set(body, 1);
  const receive = mockTransport.receive.mock.calls.at(-1)?.[0] as
    | ((data: Uint8Array, peerId: string) => void)
    | undefined;
  receive?.(framed, 'peer-remote');
  remote.destroy();
}

describe('openWall', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTransport.joinRoom.mockReturnValue({
      makeAction: () => [mockTransport.send, mockTransport.receive],
      onPeerJoin: mockTransport.onPeerJoin,
      onPeerLeave: mockTransport.onPeerLeave,
      leave: mockTransport.leave,
    });
  });

  it('adds a signed memory locally and exposes it as a verified view model', async () => {
    const identity = await generateIdentity();
    const wall = await openWall('wall-add', { identity, now: () => NOW });
    await wall.ready;
    await wall.addMemory('  Les vaccins ont éradiqué la variole.  ');
    await vi.waitFor(() => expect(wall.getView().memories).toHaveLength(1));
    const [memory] = wall.getView().memories;
    expect(memory?.text).toBe('Les vaccins ont éradiqué la variole.');
    expect(memory?.authorKey).toBe(identity.publicKey);
    expect(memory?.faded).toBe(false);
    expect(memory?.freshness).toBe(1);
    await wall.close();
  });

  it('rejects empty and over-long text before anything is written', async () => {
    const wall = await openWall('wall-text', { identity: await generateIdentity(), now: () => NOW });
    await expect(wall.addMemory('   ')).rejects.toBeInstanceOf(WallError);
    await expect(wall.addMemory('x'.repeat(281))).rejects.toBeInstanceOf(WallError);
    expect(wall.getView().memories).toHaveLength(0);
    await wall.close();
  });

  it('rate-limits local writes to 10 per minute', async () => {
    const wall = await openWall('wall-rate', { identity: await generateIdentity(), now: () => NOW });
    for (let index = 0; index < 10; index += 1) await wall.addMemory(`souvenir ${index}`);
    await expect(wall.addMemory('de trop')).rejects.toThrow(/Trop de messages/);
    await wall.close();
  });

  it('never shows a remote memory with tampered text', async () => {
    const author = await generateIdentity();
    const signed = await signMemory(author, {
      id: 'remote-1',
      roomId: 'wall-tamper',
      text: 'Original',
      createdAt: NOW,
      lastTouched: NOW,
    });
    const wall = await openWall('wall-tamper', { identity: await generateIdentity(), now: () => NOW });
    await wall.ready;
    await vi.waitFor(() => expect(mockTransport.receive).toHaveBeenCalled());
    deliverFromPeer((doc) => {
      doc.getMap('memories').set('remote-1', { ...signed, text: 'Altéré' });
    });
    await vi.waitFor(() => expect(wall.getView().rejectedRecords).toBeGreaterThan(0));
    expect(wall.getView().memories).toHaveLength(0);
    await wall.close();
  });

  it('shows a valid remote memory and drops a malformed one', async () => {
    const author = await generateIdentity();
    const good = await signMemory(author, {
      id: 'remote-2',
      roomId: 'wall-valid',
      text: 'Un souvenir partagé',
      createdAt: NOW,
      lastTouched: NOW,
    });
    const wall = await openWall('wall-valid', { identity: await generateIdentity(), now: () => NOW });
    await wall.ready;
    await vi.waitFor(() => expect(mockTransport.receive).toHaveBeenCalled());
    deliverFromPeer((doc) => {
      doc.getMap('memories').set('remote-2', good);
      doc.getMap('memories').set('bad', { ...good, id: 'bad', extra: true });
    });
    await vi.waitFor(() => expect(wall.getView().memories).toHaveLength(1));
    expect(wall.getView().memories[0]?.text).toBe('Un souvenir partagé');
    expect(wall.getView().rejectedRecords).toBe(1);
    await wall.close();
  });

  it('fades an old memory and restores it by touching lastTouched', async () => {
    const author = await generateIdentity();
    const old = await signMemory(author, {
      id: 'old-1',
      roomId: 'wall-fade',
      text: 'Un vieux souvenir',
      createdAt: NOW - FADE_TAU_MS * 5,
      lastTouched: NOW - FADE_TAU_MS * 5,
    });
    let clock = NOW;
    const wall = await openWall('wall-fade', { identity: await generateIdentity(), now: () => clock });
    await wall.ready;
    await vi.waitFor(() => expect(mockTransport.receive).toHaveBeenCalled());
    deliverFromPeer((doc) => {
      doc.getMap('memories').set('old-1', old);
    });
    await vi.waitFor(() => expect(wall.getView().memories).toHaveLength(1));
    expect(wall.getView().memories[0]?.faded).toBe(true);

    clock = NOW + 1;
    await wall.restoreMemory('old-1');
    await vi.waitFor(() => expect(wall.getView().memories[0]?.faded).toBe(false));
    expect(wall.getView().memories[0]?.text).toBe('Un vieux souvenir');
    await wall.close();
  });

  it('keeps chat to verified messages in order', async () => {
    const identity = await generateIdentity();
    const wall = await openWall('wall-chat', { identity, now: () => NOW });
    await wall.ready;
    await wall.sendChat('Bonjour');
    await vi.waitFor(() => expect(wall.getView().chat.map((message) => message.text)).toEqual(['Bonjour']));
    await wall.close();
  });
});
