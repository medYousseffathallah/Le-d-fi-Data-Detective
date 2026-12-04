/**
 * Local identity. The private key is generated as a non-extractable WebCrypto
 * CryptoKey and stored only in this browser's IndexedDB. It is never exported,
 * sent, or logged. Ed25519 is preferred; ECDSA P-256 is the fallback where
 * Ed25519 is unavailable.
 */

export type SignatureAlgorithm = 'ed25519' | 'p256';

export interface Identity {
  readonly algorithm: SignatureAlgorithm;
  /** `<algorithm>:<base64url raw public key>`; this is the author key stored in records. */
  readonly publicKey: string;
  readonly privateKey: CryptoKey;
  /** True when it could not be stored: it lasts only until the page closes. */
  readonly ephemeral?: boolean;
}

export interface KeyStore {
  read(): Promise<Identity | undefined>;
  /** Must reject rather than replace an identity that is already stored. */
  write(identity: Identity): Promise<void>;
}

type Subtle = SubtleCrypto;

const KEY_USAGES: KeyUsage[] = ['sign', 'verify'];
const P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const P256_SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;
const ED25519 = { name: 'Ed25519' } as const;

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    out[index] = binary.charCodeAt(index);
  }
  return out;
}

async function generateKeyPair(
  subtle: Subtle,
): Promise<{ algorithm: SignatureAlgorithm; pair: CryptoKeyPair }> {
  try {
    const pair = (await subtle.generateKey(ED25519, false, KEY_USAGES)) as CryptoKeyPair;
    return { algorithm: 'ed25519', pair };
  } catch {
    const pair = (await subtle.generateKey(P256, false, KEY_USAGES)) as CryptoKeyPair;
    return { algorithm: 'p256', pair };
  }
}

export async function generateIdentity(subtle: Subtle = globalThis.crypto.subtle): Promise<Identity> {
  const { algorithm, pair } = await generateKeyPair(subtle);
  const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  return {
    algorithm,
    publicKey: `${algorithm}:${toBase64Url(raw)}`,
    privateKey: pair.privateKey,
  };
}

export async function signBytes(
  identity: Identity,
  bytes: Uint8Array<ArrayBuffer>,
  subtle: Subtle = globalThis.crypto.subtle,
): Promise<string> {
  const params = identity.algorithm === 'ed25519' ? ED25519 : P256_SIGN;
  const signature = await subtle.sign(params, identity.privateKey, bytes);
  return toBase64Url(new Uint8Array(signature));
}

/** Returns false for any malformed key or signature instead of throwing. */
export async function verifyBytes(
  publicKey: string,
  signature: string,
  bytes: Uint8Array<ArrayBuffer>,
  subtle: Subtle = globalThis.crypto.subtle,
): Promise<boolean> {
  try {
    const separator = publicKey.indexOf(':');
    const algorithm = publicKey.slice(0, separator) as SignatureAlgorithm;
    const raw = fromBase64Url(publicKey.slice(separator + 1));
    const importParams = algorithm === 'ed25519' ? ED25519 : P256;
    const verifyParams = algorithm === 'ed25519' ? ED25519 : P256_SIGN;
    const key = await subtle.importKey('raw', raw, importParams, true, ['verify']);
    return await subtle.verify(verifyParams, key, fromBase64Url(signature), bytes);
  } catch {
    return false;
  }
}

const DB_NAME = 'musee-2046-identity';
const STORE_NAME = 'keys';
const CURRENT_KEY = 'current';

/** IndexedDB store for the single local identity of this browser profile. */
export function indexedDbKeyStore(factory: IDBFactory = indexedDB): KeyStore {
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const request = factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  return {
    async read() {
      const db = await open();
      try {
        return await new Promise<Identity | undefined>((resolve, reject) => {
          const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(CURRENT_KEY);
          request.onsuccess = () => resolve(request.result as Identity | undefined);
          request.onerror = () => reject(request.error);
        });
      } finally {
        db.close();
      }
    },
    async write(identity) {
      const db = await open();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).add(identity, CURRENT_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
  };
}

const STORE_TIMEOUT_MS = 3_000;

function withTimeout<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('key store timeout')), STORE_TIMEOUT_MS);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Load the device identity, creating and storing it on first use. Blocked or
 * hanging storage yields an in-memory identity, so the wall still works.
 */
export async function loadOrCreateIdentity(
  store?: KeyStore,
  subtle: Subtle = globalThis.crypto.subtle,
): Promise<Identity> {
  let created: Identity | undefined;
  try {
    const target = store ?? indexedDbKeyStore();
    const existing = await withTimeout(target.read());
    if (existing) return existing;
    created = await generateIdentity(subtle);
    try {
      await withTimeout(target.write(created));
      return created;
    } catch (error) {
      // Another tab may have stored its identity first: use that one.
      const winner = await withTimeout(target.read());
      if (winner) return winner;
      throw error;
    }
  } catch {
    return { ...(created ?? (await generateIdentity(subtle))), ephemeral: true };
  }
}
