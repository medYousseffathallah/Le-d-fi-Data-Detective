import { canonicalChatBytes, canonicalMemoryBytes } from './canonical';
import { signBytes, verifyBytes, type Identity } from './identity';
import type { ChatRecord, MemoryRecord } from './validation';

type Subtle = SubtleCrypto;

export async function signMemory(
  identity: Identity,
  fields: Omit<MemoryRecord, 'authorKey' | 'signature'>,
  subtle?: Subtle,
): Promise<MemoryRecord> {
  const signature = await signBytes(identity, canonicalMemoryBytes(fields), subtle);
  return { ...fields, authorKey: identity.publicKey, signature };
}

/** Verifies only the signed fields; lastTouched is mutable and outside the signature. */
export async function verifyMemory(record: MemoryRecord, subtle?: Subtle): Promise<boolean> {
  return verifyBytes(
    record.authorKey,
    record.signature,
    canonicalMemoryBytes(record),
    subtle,
  );
}

export async function signChat(
  identity: Identity,
  fields: Omit<ChatRecord, 'authorKey' | 'signature'>,
  subtle?: Subtle,
): Promise<ChatRecord> {
  const signature = await signBytes(identity, canonicalChatBytes(fields), subtle);
  return { ...fields, authorKey: identity.publicKey, signature };
}

export async function verifyChat(record: ChatRecord, subtle?: Subtle): Promise<boolean> {
  return verifyBytes(record.authorKey, record.signature, canonicalChatBytes(record), subtle);
}
