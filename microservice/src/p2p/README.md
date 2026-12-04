# Peer-to-peer boundary

The public API is `index.ts`. The website imports only from there.

- `openWall(roomId, { identity })` (`wall.ts`): memories and chat on a Yjs room
  persisted in IndexedDB and exchanged through Trystero/WebRTC. Only records
  whose signature verifies reach the view. `room.ts` holds the transport; raw
  Yjs objects do not leave it.
- `openPresence({ identity })` (`presence.ts`): who is in the hall now. Each tab
  announces a signed `{ publicKey, joinedAt }`; nothing is persisted.
- `buildSoulSnapshot`, `checkSouls` (`souls.ts`): freeze the sessions with
  per-snapshot labels and find tabs that share one browser key. Local only.
- `verifySouls` (`detective.ts`): the same check as a Data Detective review
  (`POST /api/v1/reviews`, case `case-soul-counter`, 4 s timeout covering the
  body too, local fallback). Call it only on the visitor's click. Only
  `recordId`, `participantHash`, `value`, and `gallery` are sent, after
  `assertPseudonymous`. The answer is cross-checked against the local result.
- `fetchSoulReview(reviewId)`, `fetchLatestSoulReview()` (`detective.ts`): read
  a review back (`GET /api/v1/reviews/:id`,
  `GET /api/v1/cases/case-soul-counter/reviews/latest`). `found: false` means
  `REVIEW_NOT_FOUND`; a service without the route gives `ok: false`.
  `saveLastSoulReviewId` / `loadLastSoulReviewId` keep the last id on the device.
- `submitSoulDecision` (`decision.ts`): records the decision on the review
  (`POST /api/v1/reviews/:id/decisions`, `Idempotency-Key` from
  `soulDecisionIdempotencyKey`) and mirrors it on the device; falls back to the
  device only. `saveSoulDecision`, `loadSoulDecision`: device only.
- `openVotes` (`votes.ts`): signed Hall of Fame votes in the `hof-votes` room
  (20 votes a minute, immutable, repeated votes kept on purpose).
  `pseudonymizeVotes` and `toRankingSnapshot` build the `rank_dedupe_votes`
  snapshot (`case-hof-ranking`) with `p1`, `p2`, ... instead of keys.

Trystero uses public Nostr relays (`relay.primal.net`, `nostr.data.haus`,
`relay.momostr.pink`, and `nostr.bitcoiner.social`) for peer discovery/signaling
only. They do not carry room data. `relayUrls` can override the defaults with
credential-free WSS endpoints. Pass the same `relayUrls` to the wall and to
presence. Discovery and WebRTC can fail under relay outages, network policies,
or restrictive NATs, so the museum must not depend on a room being connected.
