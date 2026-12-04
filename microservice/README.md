# Musée des Réussites

A French-first static museum of humanity’s successes from 2006 to 2046, with a
peer-to-peer Mur des Souvenirs. The museum remains usable without peers or a
network connection.

## Development

Requires Node.js 24 and pnpm.

```sh
pnpm install
pnpm dev
```

Browser tests need Playwright Chromium: `pnpm exec playwright install chromium`,
then `pnpm test:e2e`.

Before each commit: `pnpm typecheck && pnpm lint && pnpm test`. Before declaring
a phase done, also run `pnpm build`.

### Manual P2P test (development only)

`pnpm dev`, then open `http://localhost:5173/?p2p-test` in two browsers or
profiles. Join the same room identifier in both. Chat and memories are signed
with a key kept on that device, and a record appears only after its signature
verifies. The diagnostic screen is not part of production builds.

## Architecture

- `src/museum/`: room and exhibit data. No P2P imports.
- `src/p2p/`: shared state (Yjs), IndexedDB persistence, Trystero transport,
  identity, validation, signing, and fading. No UI imports.
- `src/routes/`, `src/components/`: the only place the museum and P2P meet.
- The deployed site is static. Signaling only helps peers find each other.

Plan and status: [docs/PLAN2.md](./docs/PLAN2.md) (consolidated plan),
[docs/PLAN.md](./docs/PLAN.md) (phases), [docs/progress.md](./docs/progress.md)
(verified status).

## Wall API

The UI uses `openWall` from `src/p2p`. Raw Yjs objects stay inside `src/p2p`.

```ts
import { loadOrCreateIdentity, openWall } from './p2p';

const identity = await loadOrCreateIdentity(); // key pair stays on this device
const wall = await openWall('sante', { identity });
await wall.ready; // local storage has answered; this does not wait for peers
const unsubscribe = wall.subscribe((view) => render(view.memories, view.chat));
await wall.addMemory('Un souvenir de 280 caractères au plus.');
// When leaving the room:
unsubscribe();
await wall.close();
```

Every record is checked before it reaches `view`: exact schema, size,
character and timestamp limits, then a signature over its immutable fields.
Records that fail are counted in `view.rejectedRecords` and never shown.

## Using it from the website

This repository is a browser library for the website, not a server. Nothing new
is deployed beyond the website's own static files.

```sh
pnpm pack   # builds dist-lib and writes musee-des-reussites-0.1.0.tgz
```

In the website repository, install that file (`pnpm add ./path/to.tgz`). It
brings `yjs`, `y-indexeddb`, and `trystero` with it. Import from
`musee-des-reussites`: `openWall`, `openPresence`, the soul-check functions,
`loadOrCreateIdentity`, `WallError`, `LIMITS`, and the types.

- Call it in the browser only, after the museum has rendered. Load it with a
  dynamic `import()` so it never delays the pages.
- Call `close()` when the component unmounts. Handles are reference-counted, so
  a double mount is safe.
- Show `view.memories[].text` and `view.chat[].text` as text, never as HTML.
  Hide or dim memories with `faded: true`.
- `WallError.message` and `view.connection.error` are French, user-facing text.
- `identity.ephemeral` is true when the key could not be stored.
- Options `appId`, `relayUrls`, and `rtcConfig` apply to the first open of a
  room. Visitors meet only if they use the same `appId` and relays.
- The wall's keyboard access, labels, and text-only view belong to the website.

## Presence and the soul check

`openPresence` counts the tabs in the museum, peer to peer. `view.count` is the
raw number of sessions, so two tabs of one browser count twice. The check that
finds this runs in the browser, or on the Data Detective service when the
visitor asks and a service URL is given.

```ts
const identity = await loadOrCreateIdentity();
const presence = await openPresence({ identity });
presence.subscribe((view) => showCount(view.count, view.state));

// « Vérifier ce compteur »: freeze, then check.
const records = buildSoulSnapshot(presence.getView().sessions);
const verdict = await verifySouls(records, { serviceUrl }); // 4 s, then local
// verdict.source, verdict.comparison, verdict.faultyRecords, verdict.proofHash

// Accept or flag. A reason (5 to 1000 characters) is mandatory to flag.
saveSoulDecision(verdict, { choice: 'flagged', reason, author });
loadSoulDecision(); // last decision, after a reload

// « Rejouer un doublon »: a local copy, never broadcast.
checkSouls(buildSoulSnapshot(withReplayedDuplicate(presence.getView().sessions)));

await presence.close();
```

- A soul is one browser, not one person. Write that next to the number.
- With `identity.ephemeral`, two tabs of one browser count as two souls.
- A peer chooses its own key and arrival time. The check finds duplicates of one
  key, not invented identities.
- When `state` is `searching` or `offline`, the count may be too low.
- Call `verifySouls` with a `serviceUrl` only on the visitor's click, and say
  next to the button that a pseudonymous snapshot will be sent. Without
  `serviceUrl` nothing is sent.
- A 4xx answer throws `SoulCheckError`. Other failures fall back to the local
  check and set `fallbackReason`.
- With `source: 'local'`, `proofHash` is a local fingerprint, not a Data
  Detective proof.
- Decisions stay in this browser. The service review history is not used.
- Pass the same `relayUrls` to `openWall` and `openPresence`: Trystero keeps the
  relays of whichever joins first.

## Network and privacy inventory

| Service | Role | What it receives |
| --- | --- | --- |
| Nostr relays `relay.primal.net`, `nostr.data.haus`, `relay.momostr.pink`, `nostr.bitcoiner.social` | Signaling for peer discovery only | Room topic and WebRTC connection offers and answers. No museum content or Yjs data. |
| STUN `stun.l.google.com`, `stun1.l.google.com`, `stun2.l.google.com`, `stun.cloudflare.com` | NAT address discovery (Trystero defaults, replaceable with `rtcConfig`) | Each browser's public IP address, as in any WebRTC call. |
| TURN | Not configured | Nothing. Connections that need relay through TURN are not supported. |
| Data Detective service (optional) | Checks a soul snapshot when the visitor clicks | Per-snapshot labels (`sess-a`, `p1`), the value `1` and `hall` for each tab, and the visitor's IP address. No keys, memories, or chat. |
| Static host | Serves the built HTML, CSS, and JS | Ordinary HTTP requests. |

Peer data travels over an encrypted WebRTC data channel. Peers can see each
other's IP addresses. Analytics and error reporting are not included.

Presence is a second Trystero room, so it opens its own connections. Each tab
sends its public key and arrival time directly to peers. The key is the one that
signs memories and chat, so a peer can link an online visitor, and their IP
address, to what they wrote.

## Identity and data on the device

- Each browser creates an Ed25519 key pair (ECDSA P-256 where Ed25519 is not
  available). The private key is non-extractable and stored in local IndexedDB.
  It is never sent or logged. There is no account and no recovery. If storage is
  blocked, the key lasts only until the page closes.
- Memories and chat are stored in local IndexedDB. Clearing site data removes them.
- Signatures show that a record came from a given key. They do not show that the
  content is true or prevent spam.

## Limits (honest)

- There is no moderation yet: no mute, no block, no per-author limit.
- Delivery is not guaranteed. A peer that missed changes pulls them when it
  syncs again; a room with no peers is local only.
- A room's shared state is capped just under 1 MiB so that it fits in one sync
  reply. Remote updates past the cap are rejected. Chunking is not built.
- Rate limits are per peer and per room over a 10 s window. A peer that joins
  again gets a new budget.
- Any peer can delete or overwrite shared data. A browser that saw a verified
  memory writes it back while its wall is open. Chat deletions are not repaired,
  and junk records can fill a room's cap with no way to purge them.
- Records dated more than 24 h ahead of the local clock are rejected, so a
  visitor whose clock is far behind will not see recent records.
- A browser profile's IndexedDB can be cleared or evicted by the browser.
- NAT traversal without TURN fails on some networks. The status shows
  `searching` or `no-peers` in that case.
