/**
 * Canonical bytes for signing. Only immutable author-owned fields are covered:
 * mutable freshness metadata (lastTouched) is deliberately excluded so a
 * restore never invalidates a signature.
 */
const DOMAIN = 'musee-2046-memory-v1';
const CHAT_DOMAIN = 'musee-2046-chat-v1';
const PRESENCE_DOMAIN = 'musee-2046-presence-v1';

export interface SignedMemoryFields {
  readonly id: string;
  readonly roomId: string;
  readonly text: string;
  readonly createdAt: number;
}

export interface SignedChatFields {
  readonly id: string;
  readonly roomId: string;
  readonly text: string;
  readonly createdAt: number;
}

const encoder = new TextEncoder();

/** UTF-8 bytes backed by a plain ArrayBuffer, as WebCrypto's BufferSource requires. */
function utf8(text: string): Uint8Array<ArrayBuffer> {
  const bytes = encoder.encode(text);
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

/** Fixed key order and a domain tag, so the same fields always encode to the same bytes. */
export function canonicalMemoryBytes(fields: SignedMemoryFields): Uint8Array<ArrayBuffer> {
  return utf8(
    JSON.stringify([
      DOMAIN,
      fields.id,
      fields.roomId,
      fields.text,
      fields.createdAt,
    ]),
  );
}

export function canonicalChatBytes(fields: SignedChatFields): Uint8Array<ArrayBuffer> {
  return utf8(
    JSON.stringify([
      CHAT_DOMAIN,
      fields.id,
      fields.roomId,
      fields.text,
      fields.createdAt,
    ]),
  );
}

/** Binds an announcement to one transport session, so it cannot be replayed by another peer. */
export function canonicalPresenceBytes(fields: {
  readonly appId: string;
  readonly sessionId: string;
  readonly publicKey: string;
  readonly joinedAt: number;
}): Uint8Array<ArrayBuffer> {
  return utf8(
    JSON.stringify([
      PRESENCE_DOMAIN,
      fields.appId,
      fields.sessionId,
      fields.publicKey,
      fields.joinedAt,
    ]),
  );
}
