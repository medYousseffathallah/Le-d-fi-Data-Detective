import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import {
  admitEvent,
  type WindowEntry,
  type WindowLimits,
} from './rate';

export const APP_ID = 'ndi2026-musee-2046';
const PERSISTENCE_PREFIX = 'musee-2046-room-v1';
/** Bump with the wire format. Trystero limits action names to 12 bytes. */
const UPDATE_ACTION = 'yjs-upd-v2';
export const DEFAULT_RELAY_URLS = [
  'wss://relay.primal.net',
  'wss://nostr.data.haus',
  'wss://relay.momostr.pink',
  'wss://nostr.bitcoiner.social',
];
/** Hard limit for any single frame, including a full sync reply. */
const MAX_FRAME_BYTES = 1024 * 1024;
/** Live updates are small; one memory or chat entry is at most a few KiB. */
const MAX_UPDATE_BYTES = 64 * 1024;
/**
 * Cap on the shared document, kept under one frame (tag byte included) so a
 * full state fits in a single sync reply. Remote updates past it are rejected.
 */
export const MAX_DOC_BYTES = MAX_FRAME_BYTES - 1024;
const PEER_WINDOW: WindowLimits = {
  windowMs: 10_000,
  maxEvents: 40,
  maxBytes: 256 * 1024,
};
const ROOM_WINDOW: WindowLimits = {
  windowMs: 10_000,
  maxEvents: 120,
  maxBytes: 512 * 1024,
};
/** Sync replies are large and solicited, so they have their own budget per peer. */
const REPLY_WINDOW: WindowLimits = {
  windowMs: 10_000,
  maxEvents: 5,
  maxBytes: 3 * MAX_FRAME_BYTES,
};
const REPLY_TIMEOUT_MS = 15_000;
const MAX_SYNC_ATTEMPTS = 3;
const IDB_SYNC_TIMEOUT_MS = 3_000;
const SEARCH_TIMEOUT_MS = 30_000;
const RESYNC_DELAY_MS = 5_000;
const MAX_STATE_VECTOR_BYTES = 64 * 1024;
const REMOTE_ORIGIN = Symbol('remote-yjs-update');

/** Frame tags: the first byte of every message on the update channel. */
const FRAME_SYNC_REQUEST = 0;
const FRAME_SYNC_REPLY = 1;
const FRAME_UPDATE = 2;
/** "I may have failed to send you something: ask me for a sync." */
const FRAME_SYNC_OFFER = 3;

const SEND_ERROR = 'Envoi aux pairs impossible. Un nouvel essai est prévu.';
const TOO_LARGE_ERROR = 'La salle dépasse la limite de synchronisation de 1 Mio.';
const DISCOVERY_ERROR = 'Découverte des pairs impossible.';

function frame(kind: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.byteLength + 1);
  out[0] = kind;
  out.set(payload, 1);
  return out;
}

export type RoomConnectionState =
  | 'connecting'
  | 'searching'
  | 'no-peers'
  | 'connected'
  | 'offline'
  | 'closed';

/** `pending` until local storage answers; `memory` when IndexedDB is slow or unavailable. */
export type PersistenceMode = 'pending' | 'indexeddb' | 'memory';

export interface RoomSnapshot {
  roomId: string;
  state: RoomConnectionState;
  peerIds: string[];
  persistence: PersistenceMode;
  persistenceSynced: boolean;
  rejectedUpdates: number;
  /** Encoded size of the shared document in bytes. */
  docBytes: number;
  error: string | null;
}

export interface RoomOptions {
  /** Optional Nostr signaling relays. The relays carry discovery only. */
  relayUrls?: readonly string[];
  /** Namespace on the signaling network; only peers with the same value meet. */
  appId?: string;
  /** WebRTC configuration, for example to replace the default STUN servers. */
  rtcConfig?: RTCConfiguration;
}

export interface RoomConnection {
  readonly roomId: string;
  /** Resolves once local storage has answered (or timed out). Never waits for peers. */
  readonly ready: Promise<boolean>;
  getMap<T = unknown>(name: string): Y.Map<T>;
  getArray<T = unknown>(name: string): Y.Array<T>;
  getSnapshot(): RoomSnapshot;
  subscribe(listener: (snapshot: RoomSnapshot) => void): () => void;
  close(): Promise<void>;
}

type SendAction = (
  data: Uint8Array,
  targetPeers?: string | string[] | null,
) => Promise<unknown>;

interface RoomTransport {
  makeAction<T>(
    name: string,
  ): [
    (data: T, targetPeers?: string | string[] | null) => Promise<unknown>,
    (receiver: (data: T, peerId: string) => void) => void,
  ];
  onPeerJoin(listener: (peerId: string) => void): void;
  onPeerLeave(listener: (peerId: string) => void): void;
  leave(): Promise<void>;
}

const activeRooms = new Map<string, RoomConnection>();
/** Pending teardown per room; a rejoin waits for it before starting transport. */
const closingRooms = new Map<string, Promise<void>>();

function validateRoomId(roomId: string): void {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(roomId)) {
    throw new TypeError(
      'roomId must be 1–64 letters, numbers, dashes, or underscores.',
    );
  }
}

export function validateRelayUrls(
  relayUrls: readonly string[] | undefined,
): string[] | undefined {
  if (relayUrls === undefined) return undefined;
  if (relayUrls.length === 0 || relayUrls.length > 8) {
    throw new TypeError(
      'relayUrls must contain between 1 and 8 secure WebSocket URLs.',
    );
  }
  return relayUrls.map((relayUrl) => {
    let parsed: URL;
    try {
      parsed = new URL(relayUrl);
    } catch {
      throw new TypeError(
        'Each signaling relay must be a valid secure WebSocket URL.',
      );
    }
    if (
      parsed.protocol !== 'wss:' ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0
    ) {
      throw new TypeError(
        'Each signaling relay must be a credential-free WSS URL.',
      );
    }
    return parsed.toString();
  });
}

function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine;
}

/** Join a local-first Yjs room. Network discovery starts in the background. */
export function joinSalle(
  roomId: string,
  options: RoomOptions = {},
): RoomConnection {
  validateRoomId(roomId);
  const relayUrls = validateRelayUrls(options.relayUrls) ?? DEFAULT_RELAY_URLS;
  const current = activeRooms.get(roomId);
  if (current) return current;
  // Rooms leave activeRooms synchronously in close(), so only the transport
  // start needs to wait for a previous teardown of the same room.
  const previousClose = closingRooms.get(roomId) ?? Promise.resolve();

  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(
    `${PERSISTENCE_PREFIX}-${roomId}`,
    doc,
  );
  const listeners = new Set<(snapshot: RoomSnapshot) => void>();
  const peerIds = new Set<string>();
  const windowsByPeer = new Map<string, WindowEntry[]>();
  let roomWindow: WindowEntry[] = [];
  let transport: RoomTransport | undefined;
  let sendAction: SendAction | undefined;
  let persistenceMode: PersistenceMode = 'pending';
  let transportStarted = false;
  let transportFailed = false;
  let searchExpired = false;
  let discoveryError: string | null = null;
  let sendError: string | null = null;
  let persistenceError: string | null = null;
  let rejectedUpdates = 0;
  let docBytes = 0;
  let docBytesStale = true;
  let closed = false;
  let closePromise: Promise<void> | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let offerTimer: ReturnType<typeof setTimeout> | undefined;
  /** Peers we asked for a sync; only they may send us a sync reply. */
  const pendingReplies = new Map<string, ReturnType<typeof setTimeout>>();
  const recoveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const replyInWindows = new Map<string, WindowEntry[]>();
  const replyOutWindows = new Map<string, WindowEntry[]>();

  /** Measured lazily, so deleted or overwritten content stops counting. */
  const currentDocBytes = (): number => {
    if (docBytesStale && !closed) {
      docBytes = Y.encodeStateAsUpdate(doc).byteLength;
      docBytesStale = false;
    }
    return docBytes;
  };

  const snapshot = (): RoomSnapshot => ({
    roomId,
    state: closed
      ? 'closed'
      : peerIds.size > 0
        ? 'connected'
        : !isOnline() || transportFailed
          ? 'offline'
          : persistenceMode === 'pending' || !transportStarted
            ? 'connecting'
            : searchExpired
              ? 'no-peers'
              : 'searching',
    peerIds: [...peerIds],
    persistence: persistenceMode,
    persistenceSynced: persistenceMode === 'indexeddb',
    rejectedUpdates,
    docBytes: currentDocBytes(),
    error: discoveryError ?? sendError ?? persistenceError,
  });

  const publish = (): void => {
    const next = snapshot();
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        // One UI subscriber must not interrupt room synchronization.
      }
    }
  };

  const startSearchTimer = (): void => {
    clearTimeout(searchTimer);
    searchExpired = false;
    searchTimer = setTimeout(() => {
      if (closed || peerIds.size > 0) return;
      searchExpired = true;
      publish();
    }, SEARCH_TIMEOUT_MS);
  };

  const reject = (): void => {
    rejectedUpdates += 1;
    publish();
  };

  const sendFrame = (kind: number, payload: Uint8Array, peerId?: string): void => {
    if (closed || !sendAction) return;
    void sendAction(frame(kind, payload), peerId).then(
      () => {
        if (sendError === SEND_ERROR) {
          sendError = null;
          publish();
        }
      },
      () => {
        if (closed) return;
        sendError = SEND_ERROR;
        publish();
        scheduleOffer();
      },
    );
  };

  /** After a failed or oversized send, invite peers to pull what they miss. */
  const scheduleOffer = (): void => {
    if (offerTimer !== undefined || closed) return;
    offerTimer = setTimeout(() => {
      offerTimer = undefined;
      sendFrame(FRAME_SYNC_OFFER, new Uint8Array(1));
    }, RESYNC_DELAY_MS);
  };

  /** Ask one peer for what we miss, retrying if no reply arrives. */
  const requestSync = (peerId: string, attempt = 1): void => {
    if (closed || !peerIds.has(peerId)) return;
    clearTimeout(pendingReplies.get(peerId));
    pendingReplies.set(
      peerId,
      setTimeout(() => {
        pendingReplies.delete(peerId);
        if (attempt < MAX_SYNC_ATTEMPTS) requestSync(peerId, attempt + 1);
      }, REPLY_TIMEOUT_MS),
    );
    sendFrame(FRAME_SYNC_REQUEST, Y.encodeStateVector(doc), peerId);
  };

  /**
   * A dropped update leaves a causal gap that blocks every later update from
   * that peer, so pull the difference once the rate window has passed.
   */
  const scheduleRecovery = (peerId: string): void => {
    if (closed || recoveryTimers.has(peerId)) return;
    recoveryTimers.set(
      peerId,
      setTimeout(() => {
        recoveryTimers.delete(peerId);
        // A reply already in flight may predate the drop: try again later.
        if (pendingReplies.has(peerId)) scheduleRecovery(peerId);
        else requestSync(peerId);
      }, PEER_WINDOW.windowMs),
    );
  };

  const forgetPeer = (peerId: string): void => {
    clearTimeout(pendingReplies.get(peerId));
    clearTimeout(recoveryTimers.get(peerId));
    pendingReplies.delete(peerId);
    recoveryTimers.delete(peerId);
    windowsByPeer.delete(peerId);
    replyInWindows.delete(peerId);
    replyOutWindows.delete(peerId);
  };

  const fitsDocumentCap = (update: Uint8Array): boolean => {
    if (currentDocBytes() + update.byteLength <= MAX_DOC_BYTES) return true;
    // Near the cap, measure the real merge: much of an update may be known already.
    const trial = new Y.Doc();
    try {
      Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
      Y.applyUpdate(trial, update);
      return Y.encodeStateAsUpdate(trial).byteLength <= MAX_DOC_BYTES;
    } finally {
      trial.destroy();
    }
  };

  const applyRemote = (update: Uint8Array): void => {
    try {
      if (!fitsDocumentCap(update)) {
        reject();
        return;
      }
      Y.applyUpdate(doc, update, REMOTE_ORIGIN);
    } catch {
      reject();
    }
  };

  const receiveFrame = (data: unknown, peerId: string): void => {
    const message =
      data instanceof Uint8Array
        ? data
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : null;
    if (!message || message.byteLength < 2 || message.byteLength > MAX_FRAME_BYTES) {
      reject();
      return;
    }
    const kind = message[0];
    const body = message.subarray(1);
    const now = Date.now();

    if (kind === FRAME_SYNC_REPLY) {
      if (!pendingReplies.has(peerId)) {
        reject();
        return;
      }
      const admission = admitEvent(
        replyInWindows.get(peerId) ?? [],
        now,
        message.byteLength,
        REPLY_WINDOW,
      );
      clearTimeout(pendingReplies.get(peerId));
      pendingReplies.delete(peerId);
      if (!admission.admitted) {
        reject();
        scheduleRecovery(peerId);
        return;
      }
      replyInWindows.set(peerId, [...admission.entries]);
      applyRemote(body);
      return;
    }

    const peerAdmission = admitEvent(
      windowsByPeer.get(peerId) ?? [],
      now,
      message.byteLength,
      PEER_WINDOW,
    );
    const roomAdmission = admitEvent(roomWindow, now, message.byteLength, ROOM_WINDOW);
    if (!peerAdmission.admitted || !roomAdmission.admitted) {
      reject();
      // A dropped request is retried by its sender; anything else we must pull.
      if (kind !== FRAME_SYNC_REQUEST) scheduleRecovery(peerId);
      return;
    }
    windowsByPeer.set(peerId, [...peerAdmission.entries]);
    roomWindow = [...roomAdmission.entries];

    if (kind === FRAME_SYNC_REQUEST) {
      if (body.byteLength > MAX_STATE_VECTOR_BYTES) {
        reject();
        return;
      }
      let missing: Uint8Array;
      try {
        missing = Y.encodeStateAsUpdate(doc, body);
      } catch {
        reject();
        return;
      }
      if (missing.byteLength + 1 > MAX_FRAME_BYTES) {
        sendError = TOO_LARGE_ERROR;
        publish();
        return;
      }
      const admission = admitEvent(
        replyOutWindows.get(peerId) ?? [],
        now,
        missing.byteLength,
        REPLY_WINDOW,
      );
      if (!admission.admitted) {
        reject();
        return;
      }
      replyOutWindows.set(peerId, [...admission.entries]);
      sendFrame(FRAME_SYNC_REPLY, missing, peerId);
    } else if (kind === FRAME_SYNC_OFFER) {
      if (pendingReplies.has(peerId)) scheduleRecovery(peerId);
      else requestSync(peerId);
    } else if (kind === FRAME_UPDATE && body.byteLength <= MAX_UPDATE_BYTES) {
      applyRemote(body);
    } else {
      reject();
    }
  };

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    docBytesStale = true;
    if (origin === REMOTE_ORIGIN) return;
    // Too large for a live frame: peers pull it through a sync instead.
    if (update.byteLength > MAX_UPDATE_BYTES) scheduleOffer();
    else sendFrame(FRAME_UPDATE, update);
  });

  // Local storage must never block the museum or peer startup: after the
  // timeout the room keeps working in memory and reports that mode.
  const persistenceOutcome = new Promise<'synced' | 'failed' | 'timeout'>(
    (resolve) => {
      const timer = setTimeout(() => resolve('timeout'), IDB_SYNC_TIMEOUT_MS);
      persistence.whenSynced.then(
        () => {
          clearTimeout(timer);
          resolve('synced');
        },
        () => {
          clearTimeout(timer);
          resolve('failed');
        },
      );
    },
  );
  const ready: Promise<boolean> = persistenceOutcome.then((outcome) => {
    if (outcome === 'synced') {
      persistenceMode = 'indexeddb';
      persistenceError = null;
    } else {
      persistenceMode = 'memory';
      persistenceError =
        outcome === 'failed'
          ? 'Stockage IndexedDB indisponible : données gardées en mémoire.'
          : 'Stockage IndexedDB lent : données gardées en mémoire.';
    }
    publish();
    return outcome === 'synced';
  });
  // A late IndexedDB answer upgrades a room that fell back to memory.
  persistence.whenSynced.then(
    () => {
      if (closed || persistenceMode !== 'memory') return;
      persistenceMode = 'indexeddb';
      persistenceError = null;
      publish();
    },
    () => undefined,
  );

  const connection: RoomConnection = {
    roomId,
    ready,
    getMap: <T = unknown>(name: string) => doc.getMap<T>(name),
    getArray: <T = unknown>(name: string) => doc.getArray<T>(name),
    getSnapshot: snapshot,
    subscribe: (listener) => {
      if (closed) {
        listener(snapshot());
        return () => undefined;
      }
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    close: () => {
      if (closePromise) return closePromise;
      closed = true;
      // Free the room id immediately so a rejoin never sees a closing room.
      if (activeRooms.get(roomId) === connection) activeRooms.delete(roomId);
      clearTimeout(searchTimer);
      clearTimeout(offerTimer);
      for (const peerId of [...peerIds, ...pendingReplies.keys(), ...recoveryTimers.keys()]) {
        forgetPeer(peerId);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', publish);
        window.removeEventListener('offline', publish);
      }
      closePromise = (async () => {
        try {
          if (transport) await transport.leave();
        } finally {
          try {
            await persistence.destroy();
          } finally {
            doc.destroy();
            peerIds.clear();
            windowsByPeer.clear();
            replyInWindows.clear();
            replyOutWindows.clear();
            roomWindow = [];
            publish();
            listeners.clear();
          }
        }
      })();
      const settled = closePromise.catch(() => undefined);
      closingRooms.set(roomId, settled);
      void settled.then(() => {
        if (closingRooms.get(roomId) === settled) closingRooms.delete(roomId);
      });
      return closePromise;
    },
  };

  activeRooms.set(roomId, connection);
  if (typeof window !== 'undefined') {
    window.addEventListener('online', publish);
    window.addEventListener('offline', publish);
  }

  // Transport starts only after local storage answers (or times out), so
  // replayed IndexedDB history is never broadcast and every sync request
  // is answered from the complete local state.
  void Promise.all([previousClose, ready])
    .then(() => import('trystero'))
    .then(({ joinRoom }) => {
      if (closed) return;
      transport = joinRoom(
        {
          appId: options.appId ?? APP_ID,
          relayUrls,
          ...(options.rtcConfig ? { rtcConfig: options.rtcConfig } : {}),
        },
        roomId,
        () => {
          discoveryError = DISCOVERY_ERROR;
          publish();
        },
      ) as unknown as RoomTransport;
      const [send, receive] = transport.makeAction<Uint8Array>(UPDATE_ACTION);
      sendAction = send;
      transport.onPeerJoin((peerId) => {
        clearTimeout(searchTimer);
        searchExpired = false;
        peerIds.add(peerId);
        discoveryError = null;
        publish();
        requestSync(peerId);
      });
      transport.onPeerLeave((peerId) => {
        peerIds.delete(peerId);
        forgetPeer(peerId);
        if (peerIds.size === 0 && !closed) startSearchTimer();
        publish();
      });
      receive(receiveFrame);
      transportStarted = true;
      startSearchTimer();
      publish();
    })
    .catch(() => {
      if (closed) return;
      discoveryError = DISCOVERY_ERROR;
      transportFailed = true;
      transportStarted = true;
      publish();
    });

  return connection;
}
