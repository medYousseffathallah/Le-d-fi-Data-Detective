import { canonicalPresenceBytes } from './canonical';
import { signBytes, verifyBytes, type Identity } from './identity';
import { admitEvent, type WindowEntry, type WindowLimits } from './rate';
import { APP_ID, DEFAULT_RELAY_URLS, validateRelayUrls, type RoomOptions } from './room';
import { parsePresenceAnnouncement } from './validation';

/**
 * Ephemeral peer-to-peer presence. Nothing here is persisted, written to Yjs,
 * or sent to any server: sessions exist only while their tab is connected.
 */

const PRESENCE_ROOM = 'hall';
/** Trystero limits action names to 12 bytes. */
const PRESENCE_ACTION = 'presence-v1';
const ANNOUNCE_LIMITS: WindowLimits = {
  windowMs: 10_000,
  maxEvents: 5,
  maxBytes: Number.POSITIVE_INFINITY,
};
const ANNOUNCE_ATTEMPTS = 3;
const ANNOUNCE_RETRY_MS = 5_000;
const MAX_SESSIONS = 500;

export interface PresenceSession {
  /** Transport id of one tab. It changes on every page load. */
  readonly sessionId: string;
  /** SHA-256 of the browser's public key: one value per browser profile. */
  readonly participantHash: string;
  /** Self-declared by the peer. */
  readonly joinedAt: number;
  readonly self: boolean;
}

export type PresenceState = 'searching' | 'connected' | 'offline' | 'closed';

export interface PresenceView {
  /** Every known session, this tab included, oldest first. */
  readonly sessions: readonly PresenceSession[];
  /** Raw session count, duplicates included. See checkSouls. */
  readonly count: number;
  readonly state: PresenceState;
}

export interface Presence {
  getView(): PresenceView;
  subscribe(listener: (view: PresenceView) => void): () => void;
  close(): Promise<void>;
}

export interface PresenceOptions extends RoomOptions {
  readonly identity: Identity;
  readonly now?: () => number;
}

interface PresenceTransport {
  makeAction(
    name: string,
  ): [
    (data: unknown, targetPeers?: string) => Promise<unknown>,
    (receiver: (data: unknown, peerId: string) => void) => void,
  ];
  onPeerJoin(listener: (peerId: string) => void): void;
  onPeerLeave(listener: (peerId: string) => void): void;
  leave(): Promise<void>;
}

interface Core {
  handles: number;
  readonly listeners: Set<(view: PresenceView) => void>;
  readonly started: Promise<void>;
  view(): PresenceView;
  stop(): Promise<void>;
}

/** Trystero returns the same room per appId, so handles share one session. */
const cores = new Map<string, Core>();
const stopping = new Map<string, Promise<void>>();

export async function hashParticipant(publicKey: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(publicKey));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function createCore(appId: string, options: PresenceOptions): Core {
  const now = options.now ?? (() => Date.now());
  const relayUrls = validateRelayUrls(options.relayUrls) ?? DEFAULT_RELAY_URLS;
  const sessions = new Map<string, PresenceSession>();
  const present = new Set<string>();
  const windows = new Map<string, WindowEntry[]>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const listeners = new Set<(view: PresenceView) => void>();
  let transport: PresenceTransport | undefined;
  let failed = false;
  let closed = false;

  const view = (): PresenceView => {
    const list = [...sessions.values()].sort(
      (first, second) =>
        first.joinedAt - second.joinedAt || first.sessionId.localeCompare(second.sessionId),
    );
    const offline = failed || (typeof navigator !== 'undefined' && !navigator.onLine);
    return {
      sessions: list,
      count: list.length,
      state: closed ? 'closed' : list.length > 1 ? 'connected' : offline ? 'offline' : 'searching',
    };
  };

  const publish = (): void => {
    const next = view();
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        // One UI subscriber must not interrupt presence.
      }
    }
  };

  const accept = async (data: unknown, peerId: string): Promise<void> => {
    const admission = admitEvent(windows.get(peerId) ?? [], now(), 1, ANNOUNCE_LIMITS);
    if (!admission.admitted) return;
    windows.set(peerId, [...admission.entries]);
    const announcement = parsePresenceAnnouncement(data, now());
    if (!announcement) return;
    const { publicKey, joinedAt, signature } = announcement;
    // Verified against the sender's transport id: a replayed announcement fails.
    const signed = canonicalPresenceBytes({ appId, sessionId: peerId, publicKey, joinedAt });
    if (!(await verifyBytes(publicKey, signature, signed))) return;
    const participantHash = await hashParticipant(publicKey);
    if (closed || !present.has(peerId)) return;
    if (!sessions.has(peerId) && sessions.size >= MAX_SESSIONS) return;
    sessions.set(peerId, { sessionId: peerId, participantHash, joinedAt, self: false });
    publish();
  };

  const start = async (): Promise<void> => {
    await stopping.get(appId);
    const { publicKey } = options.identity;
    const joinedAt = now();
    const participantHash = await hashParticipant(publicKey);
    try {
      const { joinRoom, selfId } = await import('trystero');
      // Sign before joining so that listeners register right after joinRoom.
      const signature = await signBytes(
        options.identity,
        canonicalPresenceBytes({ appId, sessionId: selfId, publicKey, joinedAt }),
      );
      if (closed) return;
      sessions.set(selfId, { sessionId: selfId, participantHash, joinedAt, self: true });
      transport = joinRoom(
        {
          appId,
          relayUrls,
          ...(options.rtcConfig ? { rtcConfig: options.rtcConfig } : {}),
        },
        PRESENCE_ROOM,
      ) as unknown as PresenceTransport;
      const [send, receive] = transport.makeAction(PRESENCE_ACTION);
      const announce = (peerId: string, attempt: number): void => {
        if (closed || !present.has(peerId)) return;
        void send({ publicKey, joinedAt, signature }, peerId).catch(() => {
          if (closed || attempt >= ANNOUNCE_ATTEMPTS) return;
          const timer = setTimeout(() => {
            timers.delete(timer);
            announce(peerId, attempt + 1);
          }, ANNOUNCE_RETRY_MS);
          timers.add(timer);
        });
      };
      transport.onPeerJoin((peerId) => {
        present.add(peerId);
        announce(peerId, 1);
      });
      transport.onPeerLeave((peerId) => {
        present.delete(peerId);
        windows.delete(peerId);
        if (sessions.delete(peerId)) publish();
      });
      receive((data, peerId) => void accept(data, peerId));
    } catch {
      failed = true;
      // Without a transport this tab still counts itself.
      sessions.set('local', { sessionId: 'local', participantHash, joinedAt, self: true });
    }
    publish();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('online', publish);
    window.addEventListener('offline', publish);
  }
  const started = start();

  return {
    handles: 0,
    listeners,
    started,
    view,
    stop: async () => {
      closed = true;
      timers.forEach(clearTimeout);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', publish);
        window.removeEventListener('offline', publish);
      }
      await started.catch(() => undefined);
      await transport?.leave();
      sessions.clear();
    },
  };
}

/** Join the museum hall. Never waits for peers. Close it when the page leaves. */
export async function openPresence(options: PresenceOptions): Promise<Presence> {
  const appId = `${options.appId ?? APP_ID}-presence`;
  const core = cores.get(appId) ?? createCore(appId, options);
  cores.set(appId, core);
  core.handles += 1;
  await core.started;

  const own = new Set<(view: PresenceView) => void>();
  let closed = false;
  return {
    getView: () => core.view(),
    subscribe: (listener) => {
      const wrapped = (view: PresenceView): void => listener(view);
      own.add(wrapped);
      core.listeners.add(wrapped);
      listener(core.view());
      return () => {
        own.delete(wrapped);
        core.listeners.delete(wrapped);
      };
    },
    close: async () => {
      if (closed) return;
      closed = true;
      own.forEach((listener) => core.listeners.delete(listener));
      core.handles -= 1;
      if (core.handles > 0) return;
      cores.delete(appId);
      const done = core.stop().catch(() => undefined);
      stopping.set(appId, done);
      await done;
      if (stopping.get(appId) === done) stopping.delete(appId);
    },
  };
}
