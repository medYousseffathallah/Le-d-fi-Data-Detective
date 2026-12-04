# Progress log

Update at the end of every session.

## Current phase

Phase 2 (P2P core) is implemented on branch `p2p-review-fixes` but not accepted:
the two-browser e2e test has not been run. This repository is the P2P library for
the website, which lives in another repository. The museum phases belong there.

## Done

- Connection layer, state-vector sync, and per-peer, per-room, and sync-reply
  budgets (`src/p2p/room.ts`, `src/p2p/rate.ts`).
- Schema validation, signing, local identity, and fading (`src/p2p/`).
- Wall API `openWall`: add, restore, chat. Only verified records reach the view.
- Peer-to-peer presence (`openPresence`) and the local « one soul = one browser »
  duplicate check (`src/p2p/presence.ts`, `src/p2p/souls.ts`).
- Optional Data Detective call with local fallback, and local storage of the
  visitor's decision (`src/p2p/detective.ts`, `src/p2p/decision.ts`).
- Library build (`pnpm build:lib`, `pnpm pack`) with ESM output and types.
- Dev-only diagnostic screen `/?p2p-test`.

### Fixed after review

An earlier version of this log and some commit messages claimed that a full state
always fits one sync reply and that failed sends were retried. Both were false.

- Late join failed above 256 KiB.
- One dropped update blocked all later updates from that peer.
- A failed send was never re-sent.
- The document size counter only grew, so rooms reported full when they were not.
- A far-future timestamp crashed date formatting and never faded.
- Closing one wall handle closed the room for the others; writes were lost.
- Peers could erase or age memories; verified ones are now written back.
- Blocked IndexedDB prevented the wall from opening.
- The package could not be installed by another project.

## Verified

- `pnpm typecheck`: 0 errors, 0 warnings. `pnpm lint`: clean.
- `pnpm test`: 82 unit tests pass in 12 files, using an in-memory transport.
- `pnpm build` and `pnpm build:lib` pass. The packed tarball was imported and
  typechecked from a scratch consumer outside the repository (before presence
  was added).

## Not verified

- `pnpm test:e2e` was not run (skipped at the user's request). Nothing has been
  tested against real Trystero relays or WebRTC since the wire format changed.
- Firefox is not configured. No two-network test, Lighthouse run, or deployment.

## Next

- Run `pnpm test:e2e` and record the result.
- Integrate with the website.
- Local mute/block and per-author rate limit (Phase 3).
- Website: hall counter and check panel.
- Data Detective repository: accept `sum_deduplicate` in `/api/v1/reviews`.
- Guided visit.
- Architecture diagram, cost comparison, and `docs/demo.md` (Phase 5).
- Chunked sync for rooms above 1 MiB.

## Known issues / trade-offs

- By the team's decision, a pseudonymous presence snapshot is sent to the Data
  Detective service on the visitor's click. This departs from non-negotiable 2.
  The call was only tested against a mocked answer, not the real service.
- Presence has only run over the in-memory transport.
- Presence announces the signing key, which links an online peer to its records.

- Identity keys are non-extractable, so they cannot be exported or backed up.
  `ARCHITECTURE.md` mentions exportable identity; this is a deliberate change.
- Junk records can fill a room's cap. Deleted chat entries are not repaired.
- Default STUN servers are Google and Cloudflare; there is no TURN. Peers see
  each other's IP addresses.
- Replayed IndexedDB history is applied with a null origin. If local storage
  answers after the 3 s timeout, that history can be broadcast once.
