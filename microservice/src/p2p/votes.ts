import { joinSalle, MAX_DOC_BYTES, type RoomConnection, type RoomSnapshot } from './room';
import { signBytes, verifyBytes, type Identity } from './identity';
import { admitEvent, type WindowEntry, type WindowLimits } from './rate';
import { hashParticipant } from './presence';
import {
  isValidAuthorKey,
  isValidRecordId,
  isValidSignature,
  isValidTimestamp,
} from './validation';

/**
 * Signed peer-to-peer votes for the Hall of Fame. Each vote is an immutable
 * record in a shared Yjs map, signed with the voter's device key. Repeated
 * votes by one key on one exhibit are kept on purpose: deduplicating them is
 * Data Detective's job (`rank_dedupe_votes`), and the gap is the point of the
 * demonstration. Public keys never leave this module's view: the snapshot for
 * the service is pseudonymized (`p1`, `p2`, ...).
 */

export const VOTES_ROOM_ID = 'hof-votes';
export const HOF_CASE_ID = 'case-hof-ranking';
const VOTE_DOMAIN = 'musee-2046-vote-v1';
const EXHIBIT_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const VOTE_KEYS = ['at', 'authorKey', 'exhibitId', 'roomId', 'signature', 'voteId'] as const;
const LOCAL_VOTE_LIMITS: WindowLimits = {
  windowMs: 60_000,
  maxEvents: 20,
  maxBytes: Number.POSITIVE_INFINITY,
};
/** Rough upper bound of one encoded vote in the Yjs document. */
const VOTE_BYTES_ESTIMATE = 512;

export interface VoteRecord {
  readonly voteId: string;
  readonly roomId: string;
  readonly exhibitId: string;
  readonly authorKey: string;
  /** Integer milliseconds since the epoch. */
  readonly at: number;
  readonly signature: string;
}

export interface VotesView {
  readonly roomId: string;
  /** Verified votes, ordered by `at` then `voteId`. Duplicates by one voter are kept. */
  readonly votes: readonly VoteRecord[];
  /** Records dropped for failing schema or signature checks. */
  readonly rejectedRecords: number;
  readonly connection: RoomSnapshot;
}

export interface Votes {
  readonly roomId: string;
  /** Resolves once local storage has answered. Never waits for peers. */
  readonly ready: Promise<boolean>;
  getView(): VotesView;
  subscribe(listener: (view: VotesView) => void): () => void;
  castVote(exhibitId: string): Promise<VoteRecord>;
  close(): Promise<void>;
}

export interface VotesOptions {
  readonly identity: Identity;
  /** Known exhibits. When non-empty, votes for any other id are refused and dropped. */
  readonly exhibitIds?: readonly string[];
  readonly relayUrls?: readonly string[];
  readonly appId?: string;
  readonly now?: () => number;
}

/** Pseudonymous vote, the record format of `rank_dedupe_votes`. */
export interface PseudonymousVote {
  readonly voteId: string;
  readonly exhibitId: string;
  readonly peerId: string;
  readonly at: number;
}

export interface RankingItem {
  readonly id: string;
  readonly title: string;
}

export interface RankingSnapshot {
  readonly caseId: typeof HOF_CASE_ID;
  readonly ruleType: 'rank_dedupe_votes';
  readonly items: readonly RankingItem[];
  readonly records: readonly PseudonymousVote[];
  readonly config: { readonly unit: 'votes' };
}

/** User-facing error; the message is French and safe to display. */
export class VotesError extends Error {}

/** Exactly the bytes a vote signature covers. */
export function canonicalVoteBytes(fields: {
  readonly voteId: string;
  readonly roomId: string;
  readonly exhibitId: string;
  readonly at: number;
}): Uint8Array<ArrayBuffer> {
  const text = JSON.stringify([VOTE_DOMAIN, fields.voteId, fields.roomId, fields.exhibitId, fields.at]);
  const encoded = new TextEncoder().encode(text);
  const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  out.set(encoded);
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isExhibitId(value: unknown, allowed: ReadonlySet<string> | null): value is string {
  return (
    typeof value === 'string' &&
    EXHIBIT_ID_PATTERN.test(value) &&
    (allowed === null || allowed.has(value))
  );
}

/** Schema check only (no signature). Unknown fields are rejected, not stripped. */
export function parseVoteRecord(
  value: unknown,
  expectedId: string,
  roomId: string,
  now: number,
  exhibitIds: readonly string[] = [],
): VoteRecord | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== VOTE_KEYS.length || !VOTE_KEYS.every((key) => keys.includes(key))) return null;
  const { voteId, roomId: recordRoom, exhibitId, authorKey, at, signature } = value;
  const allowed = exhibitIds.length > 0 ? new Set(exhibitIds) : null;
  if (
    !isValidRecordId(voteId) ||
    voteId !== expectedId ||
    recordRoom !== roomId ||
    !isExhibitId(exhibitId, allowed) ||
    !isValidAuthorKey(authorKey) ||
    !isValidTimestamp(at, now) ||
    !isValidSignature(signature)
  ) {
    return null;
  }
  return { voteId, roomId, exhibitId, authorKey, at, signature };
}

export function verifyVote(record: VoteRecord): Promise<boolean> {
  return verifyBytes(record.authorKey, record.signature, canonicalVoteBytes(record));
}

const fingerprintOf = (record: VoteRecord): string =>
  JSON.stringify([record.voteId, record.roomId, record.exhibitId, record.authorKey, record.at, record.signature]);

function sameRecord(value: unknown, record: VoteRecord): boolean {
  if (!isPlainObject(value)) return false;
  return (
    Object.keys(value).length === VOTE_KEYS.length &&
    VOTE_KEYS.every((key) => value[key] === record[key])
  );
}

/** Compare by Unicode code point, not UTF-16 unit (the engine's order). */
function compareCodePoints(first: string, second: string): number {
  const a = [...first];
  const b = [...second];
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index]!.codePointAt(0) ?? 0) - (b[index]!.codePointAt(0) ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

const byTimeThenId = (first: { at: number; voteId: string }, second: { at: number; voteId: string }): number =>
  first.at - second.at || compareCodePoints(first.voteId, second.voteId);

/** State shared by every handle open on the same room session. */
interface SharedVotes {
  handles: number;
  readonly localWrites: WindowEntry[];
  /** Verified votes seen this session, used to undo deletion or clobbering. */
  readonly known: Map<string, VoteRecord>;
}

const sharedRooms = new WeakMap<RoomConnection, SharedVotes>();

export function openVotes(options: VotesOptions): Votes {
  const now = options.now ?? (() => Date.now());
  const roomId = VOTES_ROOM_ID;
  const exhibitIds = [...(options.exhibitIds ?? [])];
  const allowed = exhibitIds.length > 0 ? new Set(exhibitIds) : null;
  const room = joinSalle(roomId, { relayUrls: options.relayUrls, appId: options.appId });
  const shared: SharedVotes = sharedRooms.get(room) ?? { handles: 0, localWrites: [], known: new Map() };
  shared.handles += 1;
  sharedRooms.set(room, shared);
  const votes = room.getMap<VoteRecord>('votes');
  const listeners = new Set<(view: VotesView) => void>();
  const verified = new Map<string, boolean>();
  let view: VotesView = { roomId, votes: [], rejectedRecords: 0, connection: room.getSnapshot() };
  let closed = false;
  let dirty = false;
  let running: Promise<void> | null = null;

  /** Votes are immutable: any replica that saw a verified vote writes it back. */
  const repair = (): void => {
    for (const [id, record] of shared.known) {
      if (!sameRecord(votes.get(id), record)) votes.set(id, record);
    }
  };

  const publish = (): void => {
    for (const listener of listeners) {
      try {
        listener(view);
      } catch {
        // A failing UI subscriber must not stop vote synchronization.
      }
    }
  };

  const refreshOnce = async (): Promise<void> => {
    const at = now();
    repair();
    let rejected = 0;
    const seen = new Set<string>();
    const next: VoteRecord[] = [];
    for (const [key, value] of [...votes.entries()]) {
      const record = parseVoteRecord(value, key, roomId, at, exhibitIds);
      if (!record) {
        rejected += 1;
        continue;
      }
      const fingerprint = fingerprintOf(record);
      seen.add(fingerprint);
      let ok = verified.get(fingerprint);
      if (ok === undefined) {
        ok = await verifyVote(record);
        verified.set(fingerprint, ok);
      }
      if (closed) return;
      if (!ok) {
        rejected += 1;
        continue;
      }
      if (!shared.known.has(record.voteId)) shared.known.set(record.voteId, record);
      next.push(record);
    }
    if (closed) return;
    for (const fingerprint of verified.keys()) {
      if (!seen.has(fingerprint)) verified.delete(fingerprint);
    }
    next.sort(byTimeThenId);
    view = { roomId, votes: next, rejectedRecords: rejected, connection: room.getSnapshot() };
    publish();
  };

  /** One pass at a time; changes during a pass queue exactly one more. */
  const refresh = (): Promise<void> => {
    if (closed) return Promise.resolve();
    dirty = true;
    running ??= (async () => {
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

  const assertOpen = (): void => {
    if (closed) throw new VotesError('Le vote est fermé.');
  };

  const onChange = (): void => {
    void refresh();
  };
  votes.observe(onChange);
  const unsubscribeRoom = room.subscribe(() => {
    view = { ...view, connection: room.getSnapshot() };
    publish();
  });

  return {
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
    castVote: async (exhibitId) => {
      assertOpen();
      if (!isExhibitId(exhibitId, allowed)) throw new VotesError('Cette pièce n’existe pas.');
      const stamp = Math.trunc(now());
      const admission = admitEvent(shared.localWrites, stamp, VOTE_BYTES_ESTIMATE, LOCAL_VOTE_LIMITS);
      if (!admission.admitted) throw new VotesError('Trop de votes en peu de temps. Patientez une minute.');
      if (room.getSnapshot().docBytes + VOTE_BYTES_ESTIMATE > MAX_DOC_BYTES) {
        throw new VotesError('Le vote est plein pour cette salle.');
      }
      shared.localWrites.splice(0, shared.localWrites.length, ...admission.entries);
      const fields = { voteId: crypto.randomUUID(), roomId, exhibitId, at: stamp };
      const signature = await signBytes(options.identity, canonicalVoteBytes(fields));
      assertOpen();
      const record: VoteRecord = { ...fields, authorKey: options.identity.publicKey, signature };
      votes.set(record.voteId, record);
      return record;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      votes.unobserve(onChange);
      unsubscribeRoom();
      listeners.clear();
      shared.handles -= 1;
      // Only the last handle leaves the room.
      if (shared.handles === 0) await room.close();
    },
  };
}

/**
 * Replace each voter's public key with `p1`, `p2`, ... in order of their first
 * vote (`at`, then `voteId` by code point). Depends only on the set of votes,
 * so every browser holding the same votes builds the same snapshot. A repeated
 * `voteId` keeps its first occurrence in that order.
 */
export async function pseudonymizeVotes(votes: readonly VoteRecord[]): Promise<PseudonymousVote[]> {
  const ordered = [...votes].sort(byTimeThenId);
  const hashes = new Map<string, string>();
  const pseudonyms = new Map<string, string>();
  const seenVotes = new Set<string>();
  const out: PseudonymousVote[] = [];
  for (const vote of ordered) {
    if (seenVotes.has(vote.voteId)) continue;
    seenVotes.add(vote.voteId);
    let hash = hashes.get(vote.authorKey);
    if (hash === undefined) {
      hash = await hashParticipant(vote.authorKey);
      hashes.set(vote.authorKey, hash);
    }
    let peerId = pseudonyms.get(hash);
    if (peerId === undefined) {
      peerId = `p${pseudonyms.size + 1}`;
      pseudonyms.set(hash, peerId);
    }
    out.push({ voteId: vote.voteId, exhibitId: vote.exhibitId, peerId, at: vote.at });
  }
  return out;
}

const isVoteList = (value: VotesView | readonly VoteRecord[]): value is readonly VoteRecord[] =>
  Array.isArray(value);

/** Snapshot for `POST /api/v1/reviews` with the `rank_dedupe_votes` rule. */
export async function toRankingSnapshot(
  viewOrVotes: VotesView | readonly VoteRecord[],
  items: readonly RankingItem[],
): Promise<RankingSnapshot> {
  const votes: readonly VoteRecord[] = isVoteList(viewOrVotes) ? viewOrVotes : viewOrVotes.votes;
  return {
    caseId: HOF_CASE_ID,
    ruleType: 'rank_dedupe_votes',
    items: items.map(({ id, title }) => ({ id, title })),
    records: await pseudonymizeVotes(votes),
    config: { unit: 'votes' },
  };
}
