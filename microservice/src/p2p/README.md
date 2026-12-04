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
- `verifySouls` (`detective.ts`): the same check on the Data Detective service
  (`POST /api/v1/replay/custom`, 4 s timeout, local fallback). Call it only on
  the visitor's click. Only `recordId`, `participantHash`, `value`, and
  `gallery` are sent.
- `saveSoulDecision`, `loadSoulDecision` (`decision.ts`): the visitor's last
  decision, kept on the device.

Trystero uses public Nostr relays (`relay.primal.net`, `nostr.data.haus`,
`relay.momostr.pink`, and `nostr.bitcoiner.social`) for peer discovery/signaling
only. They do not carry room data. `relayUrls` can override the defaults with
credential-free WSS endpoints. Pass the same `relayUrls` to the wall and to
presence. Discovery and WebRTC can fail under relay outages, network policies,
or restrictive NATs, so the museum must not depend on a room being connected.
