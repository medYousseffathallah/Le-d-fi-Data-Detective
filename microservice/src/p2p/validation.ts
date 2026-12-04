/**
 * Pure schema checks for shared records. These run before signature
 * verification and before anything reaches the UI. Unknown fields, oversized
 * values, and control characters are rejected, not trimmed.
 */

export const LIMITS = {
  textChars: 280,
  idChars: 64,
  keyChars: 200,
  signatureChars: 128,
  chatHistory: 500,
  /** How far ahead of this device's clock a peer's timestamp may be. */
  clockSkewMs: 24 * 60 * 60 * 1000,
} as const;

export interface MemoryRecord {
  readonly id: string;
  readonly roomId: string;
  readonly text: string;
  readonly authorKey: string;
  readonly signature: string;
  readonly createdAt: number;
  readonly lastTouched: number;
}

export interface ChatRecord {
  readonly id: string;
  readonly roomId: string;
  readonly text: string;
  readonly authorKey: string;
  readonly signature: string;
  readonly createdAt: number;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Algorithm tag, then base64url public key: `ed25519:<key>` or `p256:<key>`. */
const KEY_PATTERN = /^(ed25519|p256):[A-Za-z0-9_-]{20,200}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;

const MEMORY_KEYS = [
  'authorKey',
  'createdAt',
  'id',
  'lastTouched',
  'roomId',
  'signature',
  'text',
] as const;
const CHAT_KEYS = [
  'authorKey',
  'createdAt',
  'id',
  'roomId',
  'signature',
  'text',
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isAuthorKey(value: unknown): value is string {
  return typeof value === 'string' && KEY_PATTERN.test(value);
}

function isSignature(value: unknown): value is string {
  return typeof value === 'string' && SIGNATURE_PATTERN.test(value);
}

/** Bounded above, so a record can never overflow Date or stay fresh forever. */
function isTimestamp(value: unknown, now: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= now + LIMITS.clockSkewMs
  );
}

/** Exported schema primitives, for record types defined outside this module (votes). */
export const isValidRecordId = isId;
export const isValidAuthorKey = isAuthorKey;
export const isValidSignature = isSignature;
export function isValidTimestamp(value: unknown, now: number): value is number {
  return isTimestamp(value, now);
}

/** C0 controls except tab, LF, and CR, plus DEL, are never legitimate in a memory or chat line. */
function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Text limit counts code points, so an accented or emoji character counts once. */
export function isValidText(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.trim().length === 0) return false;
  if (hasControlCharacter(value)) return false;
  return [...value].length <= LIMITS.textChars;
}

export function parseMemoryRecord(
  value: unknown,
  expectedId: string,
  roomId: string,
  now: number = Date.now(),
): MemoryRecord | null {
  if (!isPlainObject(value) || !hasExactKeys(value, MEMORY_KEYS)) return null;
  if (
    value.id !== expectedId ||
    !isId(value.id) ||
    value.roomId !== roomId ||
    !isId(value.roomId) ||
    !isValidText(value.text) ||
    !isAuthorKey(value.authorKey) ||
    !isSignature(value.signature) ||
    !isTimestamp(value.createdAt, now) ||
    !isTimestamp(value.lastTouched, now) ||
    value.lastTouched < value.createdAt
  ) {
    return null;
  }
  return {
    id: value.id,
    roomId: value.roomId,
    text: value.text,
    authorKey: value.authorKey,
    signature: value.signature,
    createdAt: value.createdAt,
    lastTouched: value.lastTouched,
  };
}

export function parseChatRecord(
  value: unknown,
  expectedId: string,
  roomId: string,
  now: number = Date.now(),
): ChatRecord | null {
  if (!isPlainObject(value) || !hasExactKeys(value, CHAT_KEYS)) return null;
  if (
    value.id !== expectedId ||
    !isId(value.id) ||
    value.roomId !== roomId ||
    !isValidText(value.text) ||
    !isAuthorKey(value.authorKey) ||
    !isSignature(value.signature) ||
    !isTimestamp(value.createdAt, now)
  ) {
    return null;
  }
  return {
    id: value.id,
    roomId: value.roomId,
    text: value.text,
    authorKey: value.authorKey,
    signature: value.signature,
    createdAt: value.createdAt,
  };
}

export interface PresenceAnnouncement {
  readonly publicKey: string;
  readonly joinedAt: number;
  readonly signature: string;
}

export function parsePresenceAnnouncement(
  value: unknown,
  now: number = Date.now(),
): PresenceAnnouncement | null {
  if (!isPlainObject(value) || !hasExactKeys(value, ['joinedAt', 'publicKey', 'signature'])) {
    return null;
  }
  if (
    !isAuthorKey(value.publicKey) ||
    !isSignature(value.signature) ||
    !isTimestamp(value.joinedAt, now)
  ) {
    return null;
  }
  return {
    publicKey: value.publicKey,
    joinedAt: value.joinedAt,
    signature: value.signature,
  };
}
