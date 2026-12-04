import { describe, expect, it } from 'vitest';
import { loadOrCreateIdentity, generateIdentity, type KeyStore, type Identity } from '../../src/p2p/identity';
import { signChat, signMemory, verifyChat, verifyMemory } from '../../src/p2p/signing';

const fields = {
  id: 'm-1',
  roomId: 'sante',
  text: 'Les antibiotiques ont sauvé des millions de vies.',
  createdAt: 1_700_000_000_000,
  lastTouched: 1_700_000_000_000,
};

describe('identity', () => {
  it('generates a non-extractable private key and a tagged public key', async () => {
    const identity = await generateIdentity();
    expect(identity.publicKey.startsWith(`${identity.algorithm}:`)).toBe(true);
    expect(identity.privateKey.extractable).toBe(false);
  });

  it('loads the stored identity instead of creating a new one', async () => {
    const stored = new Map<string, Identity>();
    const store: KeyStore = {
      read: async () => stored.get('current'),
      write: async (identity) => {
        stored.set('current', identity);
      },
    };
    const first = await loadOrCreateIdentity(store);
    const second = await loadOrCreateIdentity(store);
    expect(second.publicKey).toBe(first.publicKey);
  });
});

describe('identity storage failures', () => {
  it('falls back to an in-memory identity when storage is blocked', async () => {
    const blocked: KeyStore = {
      read: async () => {
        throw new Error('blocked');
      },
      write: async () => undefined,
    };
    const identity = await loadOrCreateIdentity(blocked);
    expect(identity.ephemeral).toBe(true);
  });

  it('works when IndexedDB does not exist at all', async () => {
    const identity = await loadOrCreateIdentity();
    expect(identity.ephemeral).toBe(true);
  });

  it('does not hang when storage never answers', async () => {
    const hanging: KeyStore = {
      read: () => new Promise(() => undefined),
      write: async () => undefined,
    };
    const identity = await loadOrCreateIdentity(hanging);
    expect(identity.ephemeral).toBe(true);
  }, 10_000);

  it('adopts the identity another tab stored first', async () => {
    const winner = await generateIdentity();
    let reads = 0;
    const raced: KeyStore = {
      read: async () => (reads++ === 0 ? undefined : winner),
      write: async () => {
        throw new Error('ConstraintError');
      },
    };
    expect((await loadOrCreateIdentity(raced)).publicKey).toBe(winner.publicKey);
  });
});

describe('memory signatures', () => {
  it('verifies a freshly signed memory', async () => {
    const identity = await generateIdentity();
    const record = await signMemory(identity, fields);
    expect(await verifyMemory(record)).toBe(true);
  });

  it('rejects tampered text', async () => {
    const identity = await generateIdentity();
    const record = await signMemory(identity, fields);
    expect(await verifyMemory({ ...record, text: 'Un autre souvenir.' })).toBe(false);
  });

  it('rejects a memory re-attributed to another key', async () => {
    const author = await generateIdentity();
    const other = await generateIdentity();
    const record = await signMemory(author, fields);
    expect(await verifyMemory({ ...record, authorKey: other.publicKey })).toBe(false);
  });

  it('rejects a tampered signature', async () => {
    const identity = await generateIdentity();
    const record = await signMemory(identity, fields);
    const flipped = record.signature[0] === 'A' ? 'B' + record.signature.slice(1) : 'A' + record.signature.slice(1);
    expect(await verifyMemory({ ...record, signature: flipped })).toBe(false);
  });

  it('does not cover lastTouched, so a restore keeps the signature valid', async () => {
    const identity = await generateIdentity();
    const record = await signMemory(identity, fields);
    expect(await verifyMemory({ ...record, lastTouched: record.lastTouched + 999 })).toBe(true);
  });

  it('returns false for a malformed public key instead of throwing', async () => {
    const identity = await generateIdentity();
    const record = await signMemory(identity, fields);
    expect(await verifyMemory({ ...record, authorKey: 'ed25519:!!!!' })).toBe(false);
  });
});

describe('chat signatures', () => {
  const chat = { id: 'c-1', roomId: 'sante', text: 'Bonjour', createdAt: 1_700_000_000_000 };

  it('verifies a signed chat and rejects tampering', async () => {
    const identity = await generateIdentity();
    const record = await signChat(identity, chat);
    expect(await verifyChat(record)).toBe(true);
    expect(await verifyChat({ ...record, text: 'Salut' })).toBe(false);
  });

  it('does not accept a memory signature as a chat signature', async () => {
    const identity = await generateIdentity();
    const memory = await signMemory(identity, { ...fields, id: 'c-1', text: chat.text, createdAt: chat.createdAt, lastTouched: chat.createdAt });
    expect(await verifyChat({ ...chat, authorKey: memory.authorKey, signature: memory.signature })).toBe(false);
  });
});
