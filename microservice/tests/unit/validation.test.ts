import { describe, expect, it } from 'vitest';
import { isValidText, parseChatRecord, parseMemoryRecord } from '../../src/p2p/validation';

const key = 'ed25519:' + 'A'.repeat(43);
const sig = 'B'.repeat(86);
const memory = {
  id: 'm-1',
  roomId: 'sante',
  text: 'Vaccin contre la polio',
  authorKey: key,
  signature: sig,
  createdAt: 1_700_000_000_000,
  lastTouched: 1_700_000_000_000,
};

describe('parseMemoryRecord', () => {
  it('accepts a well-formed record', () => {
    expect(parseMemoryRecord(memory, 'm-1', 'sante')).toEqual(memory);
  });

  it('rejects a record whose map key or room does not match', () => {
    expect(parseMemoryRecord(memory, 'other', 'sante')).toBeNull();
    expect(parseMemoryRecord(memory, 'm-1', 'oceans')).toBeNull();
  });

  it('rejects unknown and missing fields', () => {
    expect(parseMemoryRecord({ ...memory, extra: 1 }, 'm-1', 'sante')).toBeNull();
    const withoutSignature: Record<string, unknown> = { ...memory };
    delete withoutSignature.signature;
    expect(parseMemoryRecord(withoutSignature, 'm-1', 'sante')).toBeNull();
  });

  it('rejects non-objects, arrays, and class instances', () => {
    expect(parseMemoryRecord('memory', 'm-1', 'sante')).toBeNull();
    expect(parseMemoryRecord(null, 'm-1', 'sante')).toBeNull();
    expect(parseMemoryRecord([memory], 'm-1', 'sante')).toBeNull();
    expect(parseMemoryRecord(new (class {})(), 'm-1', 'sante')).toBeNull();
  });

  it('rejects malformed keys, signatures, and timestamps', () => {
    expect(parseMemoryRecord({ ...memory, authorKey: 'rsa:AAAA' }, 'm-1', 'sante')).toBeNull();
    expect(parseMemoryRecord({ ...memory, signature: 'not base64!' }, 'm-1', 'sante')).toBeNull();
    expect(parseMemoryRecord({ ...memory, createdAt: 0 }, 'm-1', 'sante')).toBeNull();
    expect(parseMemoryRecord({ ...memory, createdAt: 1.5 }, 'm-1', 'sante')).toBeNull();
    expect(parseMemoryRecord({ ...memory, lastTouched: '1' }, 'm-1', 'sante')).toBeNull();
  });

  it('rejects an id that is too long', () => {
    const longId = 'x'.repeat(65);
    expect(parseMemoryRecord({ ...memory, id: longId }, longId, 'sante')).toBeNull();
  });
});

describe('parseChatRecord', () => {
  const chat = {
    id: 'c-1',
    roomId: 'sante',
    text: 'Bonjour',
    authorKey: key,
    signature: sig,
    createdAt: 1_700_000_000_000,
  };

  it('accepts a well-formed chat record and rejects extra fields', () => {
    expect(parseChatRecord(chat, 'c-1', 'sante')).toEqual(chat);
    expect(parseChatRecord({ ...chat, lastTouched: 1 }, 'c-1', 'sante')).toBeNull();
  });
});

describe('isValidText', () => {
  it('caps text at 280 characters, counting code points', () => {
    expect(isValidText('a'.repeat(280))).toBe(true);
    expect(isValidText('a'.repeat(281))).toBe(false);
    expect(isValidText('é'.repeat(280))).toBe(true);
    expect(isValidText('😀'.repeat(280))).toBe(true);
    expect(isValidText('😀'.repeat(281))).toBe(false);
  });

  it('rejects empty, whitespace-only, control-character, and non-string text', () => {
    expect(isValidText('')).toBe(false);
    expect(isValidText('   ')).toBe(false);
    expect(isValidText('ok\u0000bad')).toBe(false);
    expect(isValidText('ok\u001bbad')).toBe(false);
    expect(isValidText(42)).toBe(false);
  });

  it('keeps ordinary text containing newlines and tabs', () => {
    expect(isValidText('ligne 1\nligne\t2')).toBe(true);
  });
});
