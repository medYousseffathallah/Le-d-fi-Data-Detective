import { admitEvent, type WindowEntry, type WindowLimits } from './rate';
import { freshness, isFaded } from './fading';
import {
  joinSalle,
  MAX_DOC_BYTES,
  type RoomConnection,
  type RoomOptions,
  type RoomSnapshot,
} from './room';
import { signChat, signMemory, verifyChat, verifyMemory } from './signing';
import type { Identity } from './identity';
import {
  isValidText,
  LIMITS,
  parseChatRecord,
  parseMemoryRecord,
  type ChatRecord,
  type MemoryRecord,
} from './validation';

/**
 * The only P2P surface the UI uses. Raw Yjs objects stay inside this module
 * and room.ts. Everything returned here is either local state or a record
 * that passed schema and signature checks.
 */

export interface WallMemory {
  readonly id: string;
  readonly text: string;
  readonly authorKey: string;
  readonly createdAt: number;
  readonly lastTouched: number;
  readonly freshness: number;
  readonly faded: boolean;
}

export interface WallChat {
  readonly id: string;
  readonly text: string;
  readonly authorKey: string;
  readonly createdAt: number;
}

export interface WallView {
  readonly roomId: string;
  /** Verified memories, newest first. Faded memories are included with `faded: true`. */
  readonly memories: readonly WallMemory[];
  /** Verified chat, oldest first, capped at LIMITS.chatHistory. */
  readonly chat: readonly WallChat[];
  /** Records dropped for failing schema or signature checks. */
  readonly rejectedRecords: number;
  readonly connection: RoomSnapshot;
}

export interface Wall {
  readonly roomId: string;
  /** Resolves once local storage has answered. Never waits for peers. */
  readonly ready: Promise<boolean>;
  getView(): WallView;
  subscribe(listener: (view: WallView) => void): () => void;
  addMemory(text: string): Promise<void>;
  restoreMemory(id: string): Promise<void>;
  sendChat(text: string): Promise<void>;
  close(): Promise<void>;
}

export interface WallOptions extends RoomOptions {
  /** Network options apply to the first open of a room; later handles share it. */
  readonly identity: Identity;
  readonly now?: () => number;
}

/** User-facing error; the message is French and safe to display. */
export class WallError extends Error {}

const LOCAL_WRITE_LIMITS: WindowLimits = {
  windowMs: 60_000,
  maxEvents: 10,
  maxBytes: Number.POSITIVE_INFINITY,
};
const VIEW_REFRESH_MS = 60_000;
const DISPLAY_LIMIT = 500;

/** Everything a signature covers, plus the signature itself. */
const fingerprintOf = (record: MemoryRecord | ChatRecord): string =>
  JSON.stringify([record.id, record.authorKey, record.signature, record.createdAt, record.text]);

/** State shared by every handle open on the same room session. */
interface SharedRoom {
  handles: number;
  readonly localWrites: WindowEntry[];
  /** Verified memories seen this session, used to undo deletion or clobbering. */
  readonly known: Map<string, MemoryRecord>;
}

const sharedRooms = new WeakMap<RoomConnection, SharedRoom>();

function sameRecord(value: unknown, record: MemoryRecord): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const other = value as Record<string, unknown>;
  const keys = Object.keys(record) as (keyof MemoryRecord)[];
  return Object.keys(other).length === keys.length && keys.every((key) => other[key] === record[key]);
}

function idOf(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'id' in value) {
    const id = (value as { id: unknown }).id;
    return typeof id === 'string' ? id : '';
  }
  return '';
}

export async function openWall(roomId: string, options: WallOptions): Promise<Wall> {
  const now = options.now ?? (() => Date.now());
  const room: RoomConnection = joinSalle(roomId, {
    relayUrls: options.relayUrls,
    appId: options.appId,
    rtcConfig: options.rtcConfig,
  });
  const shared: SharedRoom = sharedRooms.get(room) ?? {
    handles: 0,
    localWrites: [],
    known: new Map(),
  };
  shared.handles += 1;
  sharedRooms.set(room, shared);
  const memories = room.getMap<MemoryRecord>('memories');
  const chatLog = room.getArray<ChatRecord>('chat');
  const listeners = new Set<(view: WallView) => void>();
  const verified = new Map<string, boolean>();
  let view: WallView = { roomId, memories: [], chat: [], rejectedRecords: 0, connection: room.getSnapshot() };
  let closed = false;
  let dirty = false;
  let running: Promise<void> | null = null;

  const isAuthentic = async (
    record: MemoryRecord | ChatRecord,
    verify: () => Promise<boolean>,
    seen: Set<string>,
  ): Promise<boolean> => {
    const fingerprint = fingerprintOf(record);
    seen.add(fingerprint);
    const cached = verified.get(fingerprint);
    if (cached !== undefined) return cached;
    const ok = await verify();
    verified.set(fingerprint, ok);
    return ok;
  };

  /**
   * The protocol has no delete or edit. A CRDT cannot veto a peer that does
   * either, so any replica that saw the verified record writes it back. The
   * newest lastTouched wins, so a peer cannot age a memory out of sight.
   */
  const repair = (at: number): void => {
    for (const [id, record] of shared.known) {
      const value = memories.get(id);
      const current = parseMemoryRecord(value, id, roomId, at);
      if (
        current &&
        fingerprintOf(current) === fingerprintOf(record) &&
        current.lastTouched >= record.lastTouched
      ) {
        shared.known.set(id, current);
      } else if (!sameRecord(value, record)) {
        memories.set(id, record);
      }
    }
  };

  const refreshOnce = async (): Promise<void> => {
    const at = now();
    let rejected = 0;
    const seen = new Set<string>();
    repair(at);

    const nextMemories: WallMemory[] = [];
    for (const [key, value] of [...memories.entries()]) {
      const record = parseMemoryRecord(value, key, roomId, at);
      if (!record || !(await isAuthentic(record, () => verifyMemory(record), seen))) {
        rejected += 1;
        continue;
      }
      if (closed) return;
      const previous = shared.known.get(record.id);
      if (!previous || record.lastTouched > previous.lastTouched) {
        shared.known.set(record.id, record);
      }
      nextMemories.push({
        id: record.id,
        text: record.text,
        authorKey: record.authorKey,
        createdAt: record.createdAt,
        lastTouched: record.lastTouched,
        freshness: freshness(record.lastTouched, at),
        faded: isFaded(record.lastTouched, at),
      });
    }

    const nextChat: WallChat[] = [];
    const chatIds = new Set<string>();
    for (const value of chatLog.toArray()) {
      const record = parseChatRecord(value, idOf(value), roomId, at);
      if (
        !record ||
        chatIds.has(record.id) ||
        !(await isAuthentic(record, () => verifyChat(record), seen))
      ) {
        rejected += 1;
        continue;
      }
      chatIds.add(record.id);
      nextChat.push({
        id: record.id,
        text: record.text,
        authorKey: record.authorKey,
        createdAt: record.createdAt,
      });
    }

    if (closed) return;
    for (const fingerprint of verified.keys()) {
      if (!seen.has(fingerprint)) verified.delete(fingerprint);
    }
    nextMemories.sort((first, second) => second.createdAt - first.createdAt);
    nextChat.sort((first, second) => first.createdAt - second.createdAt);
    view = {
      roomId,
      memories: nextMemories.slice(0, DISPLAY_LIMIT),
      chat: nextChat.slice(-LIMITS.chatHistory),
      rejectedRecords: rejected,
      connection: room.getSnapshot(),
    };
    publish();
  };

  /** One pass at a time; changes during a pass queue exactly one more. */
  const refresh = (): Promise<void> => {
    if (closed) return Promise.resolve();
    dirty = true;
    running ??= (async () => {
      // Yield first so `running` is assigned before a pass can write to the doc.
      await Promise.resolve();
      try {
        while (dirty && !closed) {
          dirty = false;
          await refreshOnce();
        }
      } finally {
        running = null;
      }
    })();
    return running;
  };

  const publish = (): void => {
    for (const listener of listeners) {
      try {
        listener(view);
      } catch {
        // A failing UI subscriber must not stop wall synchronization.
      }
    }
  };

  const checkLocalWrite = (bytes: number): void => {
    const admission = admitEvent(shared.localWrites, now(), bytes, LOCAL_WRITE_LIMITS);
    if (!admission.admitted) {
      throw new WallError('Trop de messages en peu de temps. Patientez une minute.');
    }
    shared.localWrites.splice(0, shared.localWrites.length, ...admission.entries);
  };

  const checkDocumentRoom = (bytes: number): void => {
    if (room.getSnapshot().docBytes + bytes > MAX_DOC_BYTES) {
      throw new WallError('Le mur est plein pour cette salle.');
    }
  };

  /** A write to a closed room would be silently lost, so refuse it. */
  const assertOpen = (): void => {
    if (closed) throw new WallError('Ce mur est fermé.');
  };

  const normalizeText = (text: string): string => {
    const trimmed = text.trim();
    if (!isValidText(trimmed)) {
      throw new WallError(`Écrivez un texte entre 1 et ${LIMITS.textChars} caractères.`);
    }
    return trimmed;
  };

  const onChange = (): void => {
    void refresh();
  };
  memories.observe(onChange);
  chatLog.observe(onChange);
  const unsubscribeRoom = room.subscribe(() => {
    view = { ...view, connection: room.getSnapshot() };
    publish();
  });
  const ageTimer = setInterval(() => void refresh(), VIEW_REFRESH_MS);

  const wall: Wall = {
    roomId,
    ready: room.ready.then(async (persisted) => {
      await refresh();
      return persisted;
    }),
    getView: () => view,
    subscribe: (listener) => {
      listeners.add(listener);
      listener(view);
      return () => listeners.delete(listener);
    },
    addMemory: async (text) => {
      assertOpen();
      const body = normalizeText(text);
      checkLocalWrite(new TextEncoder().encode(body).byteLength);
      checkDocumentRoom(new TextEncoder().encode(body).byteLength);
      const stamp = now();
      const record = await signMemory(options.identity, {
        id: crypto.randomUUID(),
        roomId,
        text: body,
        createdAt: stamp,
        lastTouched: stamp,
      });
      assertOpen();
      memories.set(record.id, record);
    },
    restoreMemory: async (id) => {
      assertOpen();
      const current = memories.get(id);
      if (!current || !view.memories.some((memory) => memory.id === id)) {
        throw new WallError('Ce souvenir n’est plus disponible.');
      }
      // lastTouched is outside the signature, so the author's signature stays valid.
      memories.set(id, { ...current, lastTouched: now() });
    },
    sendChat: async (text) => {
      assertOpen();
      const body = normalizeText(text);
      checkLocalWrite(new TextEncoder().encode(body).byteLength);
      checkDocumentRoom(new TextEncoder().encode(body).byteLength);
      const stamp = now();
      const record = await signChat(options.identity, {
        id: crypto.randomUUID(),
        roomId,
        text: body,
        createdAt: stamp,
      });
      assertOpen();
      chatLog.push([record]);
      const excess = chatLog.length - LIMITS.chatHistory;
      if (excess > 0) chatLog.delete(0, excess);
    },
    close: async () => {
      if (closed) return;
      closed = true;
      clearInterval(ageTimer);
      memories.unobserve(onChange);
      chatLog.unobserve(onChange);
      unsubscribeRoom();
      listeners.clear();
      shared.handles -= 1;
      // Only the last handle leaves the room.
      if (shared.handles === 0) await room.close();
    },
  };
  return wall;
}
