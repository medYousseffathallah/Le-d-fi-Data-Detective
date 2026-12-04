import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLoopback } from '../helpers/loopback';
import { generateIdentity, signBytes } from '../../src/p2p/identity';
import {
  canonicalVoteBytes,
  parseVoteRecord,
  pseudonymizeVotes,
  toRankingSnapshot,
  type VoteRecord,
} from '../../src/p2p/votes';

vi.mock('trystero', async () => {
  const loopback = await import('../helpers/loopback');
  return { joinRoom: loopback.joinRoom };
});

vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    whenSynced = Promise.resolve(true);
    destroy = vi.fn(async () => undefined);
  },
}));

const EXHIBITS = ['energie', 'sante', 'espace'];

/** A fresh module instance is a separate visitor. */
async function visitor() {
  vi.resetModules();
  return {
    ...(await import('../../src/p2p/votes')),
    ...(await import('../../src/p2p/room')),
    ...(await import('../../src/p2p/identity')),
  };
}

async function signedVote(
  fields: { voteId: string; exhibitId: string; at: number },
  identity?: Awaited<ReturnType<typeof generateIdentity>>,
): Promise<VoteRecord> {
  const signer = identity ?? (await generateIdentity());
  const signed = { ...fields, roomId: 'hof-votes' };
  return { ...signed, authorKey: signer.publicKey, signature: await signBytes(signer, canonicalVoteBytes(signed)) };
}

/** One voter with the votes API, and one raw replica of the same room. */
async function openPair() {
  const author = await visitor();
  const identity = await author.generateIdentity();
  const votes = author.openVotes({ identity, exhibitIds: EXHIBITS });
  await votes.ready;
  const other = await visitor();
  const raw = other.joinSalle('hof-votes');
  await raw.ready;
  await vi.waitFor(() => expect(votes.getView().connection.peerIds).toHaveLength(1));
  return { votes, raw, identity };
}

describe('openVotes', () => {
  beforeEach(() => {
    resetLoopback();
  });

  it('syncs signed votes between two peers and verifies each one', async () => {
    const a = await visitor();
    const votesA = a.openVotes({ identity: await a.generateIdentity(), exhibitIds: EXHIBITS });
    await votesA.ready;
    const b = await visitor();
    const votesB = b.openVotes({ identity: await b.generateIdentity(), exhibitIds: EXHIBITS });
    await votesB.ready;
    await vi.waitFor(() => expect(votesA.getView().connection.peerIds).toHaveLength(1));

    const cast = await votesA.castVote('energie');
    expect(cast).toMatchObject({ roomId: 'hof-votes', exhibitId: 'energie' });
    expect(Number.isInteger(cast.at)).toBe(true);
    await votesB.castVote('sante');

    for (const votes of [votesA, votesB]) {
      await vi.waitFor(() => expect(votes.getView().votes).toHaveLength(2));
      expect(votes.getView().rejectedRecords).toBe(0);
    }
    for (const vote of votesB.getView().votes) expect(await b.verifyVote(vote)).toBe(true);
    expect(votesB.getView().votes.find((vote) => vote.voteId === cast.voteId)).toEqual(cast);
    await votesA.close();
    await votesB.close();
  });

  it('drops forged, malformed and unknown-exhibit votes', async () => {
    const { votes, raw } = await openPair();
    const map = raw.getMap<unknown>('votes');
    const at = Date.now();
    const valid = await signedVote({ voteId: 'v-ok', exhibitId: 'sante', at });
    const forger = await generateIdentity();
    const forged = { ...(await signedVote({ voteId: 'v-forged', exhibitId: 'sante', at }, forger)) };
    forged.authorKey = (await generateIdentity()).publicKey;
    const retargeted = { ...(await signedVote({ voteId: 'v-moved', exhibitId: 'sante', at })), exhibitId: 'espace' };
    map.set('v-ok', valid);
    map.set('v-forged', forged);
    map.set('v-moved', retargeted);
    map.set('v-unknown', await signedVote({ voteId: 'v-unknown', exhibitId: 'atlantide', at }));
    map.set('v-extra', { ...(await signedVote({ voteId: 'v-extra', exhibitId: 'sante', at })), note: 'x' });
    map.set('v-key', await signedVote({ voteId: 'another-id', exhibitId: 'sante', at }));
    map.set('v-future', await signedVote({ voteId: 'v-future', exhibitId: 'sante', at: at + 48 * 3_600_000 }));
    map.set('v-float', await signedVote({ voteId: 'v-float', exhibitId: 'sante', at: at + 0.5 }));

    await vi.waitFor(() => expect(votes.getView().rejectedRecords).toBe(7));
    expect(votes.getView().votes.map((vote) => vote.voteId)).toEqual(['v-ok']);
    await votes.close();
    await raw.close();
  });

  it('restores a vote that a peer deletes or overwrites', async () => {
    const { votes, raw } = await openPair();
    const cast = await votes.castVote('espace');
    const map = raw.getMap<unknown>('votes');
    await vi.waitFor(() => expect(map.get(cast.voteId)).toEqual(cast));

    map.delete(cast.voteId);
    await vi.waitFor(() => expect(map.get(cast.voteId)).toEqual(cast));
    map.set(cast.voteId, { junk: true });
    await vi.waitFor(() => expect(map.get(cast.voteId)).toEqual(cast));
    map.set(cast.voteId, await signedVote({ voteId: cast.voteId, exhibitId: 'sante', at: cast.at }));
    await vi.waitFor(() => expect(map.get(cast.voteId)).toEqual(cast));
    await vi.waitFor(() => expect(votes.getView().votes).toEqual([cast]));
    await votes.close();
    await raw.close();
  });

  it('keeps repeated votes by one voter on one exhibit (Data Detective flags them)', async () => {
    const { openVotes, generateIdentity: makeIdentity } = await visitor();
    const votes = openVotes({ identity: await makeIdentity(), exhibitIds: EXHIBITS });
    await votes.ready;
    for (let index = 0; index < 3; index += 1) await votes.castVote('energie');
    await vi.waitFor(() => expect(votes.getView().votes).toHaveLength(3));
    const view = votes.getView().votes;
    expect(new Set(view.map((vote) => vote.authorKey)).size).toBe(1);
    expect(new Set(view.map((vote) => vote.voteId)).size).toBe(3);
    await votes.close();
  });

  it('rate-limits local votes to 20 per minute', async () => {
    const { openVotes, generateIdentity: makeIdentity, VotesError } = await visitor();
    let clock = Date.now();
    const votes = openVotes({ identity: await makeIdentity(), now: () => clock });
    await votes.ready;
    for (let index = 0; index < 20; index += 1) await votes.castVote('energie');
    await expect(votes.castVote('energie')).rejects.toBeInstanceOf(VotesError);
    clock += 60_000;
    await expect(votes.castVote('energie')).resolves.toMatchObject({ exhibitId: 'energie' });
    await votes.close();
  });

  it('refuses unknown exhibits and votes on a closed handle', async () => {
    const { openVotes, generateIdentity: makeIdentity } = await visitor();
    const identity = await makeIdentity();
    const votes = openVotes({ identity, exhibitIds: EXHIBITS });
    const second = openVotes({ identity, exhibitIds: EXHIBITS });
    await votes.ready;
    await expect(votes.castVote('atlantide')).rejects.toThrow('Cette pièce n’existe pas.');
    await expect(votes.castVote('<script>')).rejects.toThrow('Cette pièce n’existe pas.');
    await votes.close();
    await expect(votes.castVote('energie')).rejects.toThrow('Le vote est fermé.');
    await expect(second.castVote('energie')).resolves.toMatchObject({ exhibitId: 'energie' });
    await second.close();
  });
});

describe('parseVoteRecord', () => {
  it('accepts exactly the vote schema', async () => {
    const vote = await signedVote({ voteId: 'v1', exhibitId: 'sante', at: 1_000 });
    expect(parseVoteRecord(vote, 'v1', 'hof-votes', 1_000)).toEqual(vote);
    expect(parseVoteRecord(vote, 'v1', 'hof-votes', 1_000, ['energie'])).toBeNull();
    expect(parseVoteRecord(vote, 'v1', 'other-room', 1_000)).toBeNull();
    expect(parseVoteRecord({ ...vote, at: 0 }, 'v1', 'hof-votes', 1_000)).toBeNull();
    const unsigned: Partial<VoteRecord> = { ...vote };
    delete unsigned.signature;
    expect(parseVoteRecord(unsigned, 'v1', 'hof-votes', 1_000)).toBeNull();
  });
});

describe('pseudonymizeVotes / toRankingSnapshot', () => {
  const key = (letter: string) => `ed25519:${letter.repeat(43)}`;
  const vote = (voteId: string, authorKey: string, exhibitId: string, at: number): VoteRecord => ({
    voteId,
    roomId: 'hof-votes',
    exhibitId,
    authorKey,
    at,
    signature: 'S'.repeat(86),
  });
  const sample = [
    vote('v3', key('B'), 'sante', 30),
    vote('v1', key('A'), 'energie', 10),
    vote('v2', key('A'), 'energie', 20),
    vote('v4', key('C'), 'energie', 30),
  ];

  it('numbers voters by their first vote and hides their keys', async () => {
    const records = await pseudonymizeVotes(sample);
    expect(records).toEqual([
      { voteId: 'v1', exhibitId: 'energie', peerId: 'p1', at: 10 },
      { voteId: 'v2', exhibitId: 'energie', peerId: 'p1', at: 20 },
      { voteId: 'v3', exhibitId: 'sante', peerId: 'p2', at: 30 },
      { voteId: 'v4', exhibitId: 'energie', peerId: 'p3', at: 30 },
    ]);
    const serialized = JSON.stringify(records);
    expect(serialized).not.toContain('ed25519');
    expect(serialized).not.toContain('SSSS');
  });

  it('gives the same records whatever the input order', async () => {
    const expected = await pseudonymizeVotes(sample);
    for (const order of [[...sample].reverse(), [sample[2]!, sample[0]!, sample[3]!, sample[1]!]]) {
      expect(await pseudonymizeVotes(order)).toEqual(expected);
    }
  });

  it('breaks time ties by code point, like the engine', async () => {
    const astral = vote('a\u{1F600}', key('A'), 'energie', 5);
    const bmp = vote('a￿', key('B'), 'energie', 5);
    const records = await pseudonymizeVotes([astral, bmp]);
    expect(records.map((record) => record.peerId)).toEqual(['p1', 'p2']);
    expect(records[0]!.voteId).toBe('a￿');
  });

  it('keeps the first occurrence of a repeated voteId', async () => {
    const records = await pseudonymizeVotes([vote('v1', key('A'), 'energie', 10), vote('v1', key('B'), 'sante', 20)]);
    expect(records).toEqual([{ voteId: 'v1', exhibitId: 'energie', peerId: 'p1', at: 10 }]);
  });

  it('builds the rank_dedupe_votes snapshot from a view or a list', async () => {
    const items = [
      { id: 'energie', title: 'Énergie', extra: 'ignored' },
      { id: 'sante', title: 'Santé' },
    ];
    const snapshot = await toRankingSnapshot(sample, items);
    expect(snapshot).toEqual({
      caseId: 'case-hof-ranking',
      ruleType: 'rank_dedupe_votes',
      items: [
        { id: 'energie', title: 'Énergie' },
        { id: 'sante', title: 'Santé' },
      ],
      records: await pseudonymizeVotes(sample),
      config: { unit: 'votes' },
    });
    const fromView = await toRankingSnapshot(
      {
        roomId: 'hof-votes',
        votes: sample,
        rejectedRecords: 0,
        connection: {
          roomId: 'hof-votes',
          state: 'offline',
          peerIds: [],
          persistence: 'memory',
          persistenceSynced: false,
          rejectedUpdates: 0,
          docBytes: 0,
          error: null,
        },
      },
      items,
    );
    expect(fromView).toEqual(snapshot);
  });
});
