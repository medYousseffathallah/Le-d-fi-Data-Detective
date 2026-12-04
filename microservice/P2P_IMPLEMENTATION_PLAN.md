# P2P Implementation Plan

> **Superseded.** The implementation uses Trystero (Nostr signaling), Yjs, and IndexedDB, not PeerJS. See `../README.md`, `docs/PLAN2.md`, and `docs/progress.md`. This document is kept as background.

**La Nuit de l'Info 2026 — AXOPEN: Débranchez le serveur!**  
**Document:** Technical specification · integration contract · team coordination · jury evidence  
**Version:** 1.0 (proposed implementation baseline) | **Date:** 3 December 2026  
**Status:** Ready for team review and implementation; no implementation or network test is claimed by this document.

> **Architecture decision:** Start with a small, direct-first WebRTC mesh using PeerJS, an invite-based room bootstrap, and browser-local IndexedDB persistence. Keep the website independent of the transport. Add Yjs only if the actual collaborative feature requires conflict-free shared editing. No application server may forward or store-and-forward collaborative messages, state updates or snapshots.

## Contents

- [A. Project overview](#a-project-overview)
- [B. Technical architecture](#b-technical-architecture)
- [C. Technology selection](#c-technology-selection)
- [D. P2P module design](#d-p2p-module-design)
- [E. Data synchronization](#e-data-synchronization)
- [F. Integration contract](#f-integration-contract)
- [G. Team responsibilities](#g-team-responsibilities)
- [H. Implementation roadmap](#h-implementation-roadmap)
- [I. Testing and validation](#i-testing-and-validation)
- [J. Deployment and infrastructure](#j-deployment-and-infrastructure)
- [K. Security, privacy and limitations](#k-security-privacy-and-limitations)
- [L. Jury demonstration](#l-jury-demonstration)
- [M. README requirements](#m-readme-requirements)
- [Decision register](#decision-register)
- [References](#references)

---

## A. Project overview

### A.1 Challenge and scope

The team must implement a meaningful collaborative feature for the national Nuit de l'Info application in which browsers exchange user-generated information without an application backend mediating those exchanges. The 2026 AXOPEN challenge emphasizes reduced implementation and hosting overhead, local-first storage, user autonomy and an honest account of decentralization's trade-offs. The official rules allow minimal justified backend services, static hosting and connection infrastructure, including signaling and STUN/TURN. The jury assesses ambiguous cases; document each dependency. [1]

A genuine P2P feature is not a website where two users independently read a common REST database, a WebSocket server broadcasts edits, or an application server stores edits for other clients to poll. A browser-to-browser WebRTC DataChannel carrying the actual user operation is the intended design. A TURN relay may carry encrypted WebRTC packets when a direct path is unavailable; this is permitted infrastructure under the published rules, but is not a physically direct network path and must not be presented as one.

**Project-specific details remain TBD:** the national application feature, framework, existing backend, domain model, hosting platform, team names and final submission instructions. Examples in this document use a neutral append-only message/event stream to validate the transport, not a claim that the final website is a chat application. The actual national-subject collaboration must be integrated and demonstrated.

### A.2 Objectives and acceptance targets

All numerical targets below are proposed hackathon targets, not official judging thresholds or measured results.

| ID | Objective / measurable acceptance criterion | Evidence | Priority |
|---|---|---|---|
| A1 | Two independent browsers join the same room and exchange the actual feature's operations in both directions | UI + connection stats | P0 |
| A2 | Zero collaborative payloads sent to the application backend, signaling server, analytics or cloud database | network capture + code review + server logs | P0 |
| A3 | Demonstrate at least one selected non-relay ICE candidate pair between two devices or independent browser contexts | WebRTC stats screenshots | P0 |
| A4 | Deliver 20 small test operations each direction, no missing or duplicate visible records after sync; target p95 one-way latency <500 ms on a good LAN, if measurable | test log; latency method in I | P0 |
| A5 | A third peer joins and receives existing shared events, then all three see new events | same event IDs on all clients | P1 |
| A6 | Refresh and restore the locally saved room state; reconnect and reconcile missing events | offline reload test + IndexedDB inspection | P0 |
| A7 | Existing direct peers keep exchanging data when signaling and app API are unavailable, while their connection remains viable | controlled outage demo | P0 |
| A8 | Show connection status, peer count, sync state and direct/relay/unknown diagnostics | UI/debug panel | P0 |
| A9 | Reject invalid, oversized and unauthorized input; fail visibly if no direct connection can form | negative tests | P0 |
| A10 | Concurrent edits converge according to agreed domain semantics, if the feature supports editing | deterministic merge/CRDT test | conditional P1 |

P0 = release/demo critical; P1 = next priority; P2 = stretch. If a P0 fails, record the failure and do not claim that criterion is satisfied. A minimal two-peer milestone is useful internally, but not sufficient for the full target release.

---

## B. Technical architecture

### B.1 Separation of planes

- **Website layer:** UI, business workflows, rendering, validation rules and domain interaction. Owns the user experience.
- **P2P module:** transport, room invitations, peer admission, membership, protocol, synchronization, retries, persistence and diagnostics. Owns the collaborative data path.
- **Control plane:** static hosting, signaling, ICE discovery and any separately justified identity/reference services.
- **Data plane:** authenticated room peers exchange application messages and sync records over WebRTC DataChannels; browser storage holds replicas.

```mermaid
flowchart LR
    H[Static HTTPS host]
    S[PeerServer signaling only]
    ST[STUN service]
    API[Optional auth or reference API]
    subgraph A[Browser A]
      UA[Website UI]
      PA[P2P module]
      DA[(IndexedDB A)]
      UA <-->|Public API| PA
      PA <--> DA
    end
    subgraph B[Browser B]
      UB[Website UI]
      PB[P2P module]
      DB[(IndexedDB B)]
      UB <-->|Public API| PB
      PB <--> DB
    end
    H -.-> UA
    H -.-> UB
    PA <-.->|SDP and ICE| S
    PB <-.->|SDP and ICE| S
    PA <-.->|ICE discovery| ST
    PB <-.->|ICE discovery| ST
    UA -.->|Non-collaborative requests| API
    UB -.->|Non-collaborative requests| API
    PA <==>|Encrypted WebRTC DataChannel| PB
```

Solid thick edge = collaborative data. Dotted edges = infrastructure/control or website resource requests, not collaborative payloads. The optional API need not exist. [2–5]

### B.2 Terms every teammate should know

| Term | Role | Carries collaborative content? |
|---|---|---|
| WebRTC | Browser APIs to negotiate and establish peer communication | Yes, via DataChannel |
| `RTCPeerConnection` | Manages negotiation, ICE, transport and encryption | Underlying transport |
| `RTCDataChannel` | Bidirectional channel for text/binary application data; use ordered, reliable delivery for durable operations | Yes |
| Signaling | Exchange of offers, answers and ICE candidates; WebRTC does not prescribe signaling transport | No, by design |
| SDP | Describes connection capabilities, ICE credentials and DTLS fingerprints | No user content in this design |
| STUN | Helps discover reachable address mappings and supports ICE checks | No application payload forwarding |
| TURN | Provides relay candidates and can forward encrypted WebRTC traffic when selected | Yes, encrypted packets; disclose |
| ICE | Gathers and tests candidate pairs, then selects a usable path | Selects the path, not a message broker |
| DTLS / SCTP | DataChannels use SCTP carried over DTLS; DTLS protects packets in transit | Yes, encrypted in transit |

Host candidates represent local interfaces (sometimes masked by mDNS); server-reflexive (`srflx`) candidates reflect an address learned through STUN; peer-reflexive (`prflx`) candidates can be learned during connectivity checks; relay candidates use TURN. A selected pair with either endpoint of type `relay` indicates relay use; a pair with both types known and non-relay indicates no TURN relay on that path. This does not mean packets avoid routers, NATs or VPNs. [2–5]

### B.3 Room discovery and topology (recommended MVP)

Use a small full mesh, proposed cap **4 participants including self**, with one admitted DataChannel connection per pair. A room creator generates a cryptographically random `roomId` and a separate 128-bit or stronger `roomSecret`. Each browser session registers its random PeerJS routing ID. An invitation contains `{version, roomId, roomSecret, bootstrapPeerId}`; the bootstrap is any reachable admitted peer, not a server or authoritative document owner.

1. `createRoom()` registers with PeerServer and returns an invitation. A room may exist with zero remote peers.
2. The website copies an invite URL using a fragment (`#...`), or a pasted invite string. Avoid logging or transmitting secrets in URL query parameters. Remove the fragment from the address bar after parsing if practical; keep the invite available through explicit copy action.
3. `joinRoom(invite)` registers its own routing ID and uses `peer.connect(bootstrapPeerId)`.
4. After the DataChannel opens, both sides authenticate room membership using the handshake in K. No application state or roster is sent before admission.
5. The bootstrap returns a bounded roster of currently admitted routing IDs. The bootstrap advertises the newcomer to existing admitted peers as well. Members advertise changes over admitted DataChannels. The newcomer and existing peers open missing connections according to a deterministic dial rule for mesh repair and deduplication.
6. All admitted peers exchange sync inventories and missing records. No central application room table is necessary.
7. A departing peer is removed from the live view; other pairs stay connected. Any remaining peer can issue a new invitation pointing to itself.

**Dial rule:** initial bootstrap dial is always allowed. For roster-driven new/repair links, only the lexicographically smaller peer ID initiates; both peers learn the roster through existing links. Give each connection a unique `linkId` in non-secret connection metadata, reject duplicate links using the same canonical winner (prefer established admitted link when both agree, otherwise lexicographically smallest `linkId` after a bounded race window). Close stale links and cancel pending retries. Apply the room cap locally, counting pending admissions; simultaneous joins may briefly produce inconsistent roster views, so this is a best-effort cap, not a global quota.

```mermaid
flowchart TD
    A[Peer A]
    B[Peer B]
    C[Peer C]
    D[Peer D]
    A <--> B
    A <--> C
    A <--> D
    B <--> C
    B <--> D
    C <--> D
```

A mesh with N peers has at most N(N-1)/2 links: 2 peers = 1, 3 = 3, 4 = 6. Each peer uploads to up to N-1 others. Mesh is easy to explain and survive individual departures, but not suitable for unlimited users. Membership is an eventually consistent view, not a consensus system.

**Bootstrap limitation:** an old invite referencing a departed peer cannot introduce a fresh client unless another known live peer ID is available. Previously joined clients can try cached routing IDs and their own saved invite. A fresh invite from a remaining peer is the simple recovery. If every peer is offline, no new browser can fetch room content. The creator is not required after the mesh forms. If global room lookup becomes mandatory, add a TTL-based directory containing room identifier and routing IDs only; document it, protect it from enumeration, never send content to it. Not part of the baseline.

### B.4 Connection and initial sync sequence

```mermaid
sequenceDiagram
    participant A as Browser A (bootstrap)
    participant S as PeerServer
    participant T as STUN
    participant B as Browser B (joiner)
    A->>S: Register routing ID
    B->>S: Register routing ID
    B->>S: SDP offer for A
    S->>A: Forward offer
    A->>S: SDP answer for B
    S->>B: Forward answer
    A->>T: Discover candidate mapping
    B->>T: Discover candidate mapping
    A->>S: ICE candidates
    S->>B: ICE candidates
    B->>S: ICE candidates
    S->>A: ICE candidates
    Note over A,B: ICE checks, selected pair, DTLS and SCTP setup
    A->>B: DataChannel open and room admission proof
    B->>A: Reciprocal room admission proof
    A->>B: Roster and sync inventory
    B->>A: Roster and sync inventory
    A->>B: Missing events and sync completion
    B->>A: Missing events and sync completion
    B->>A: New collaborative operation
    A->>B: Application acknowledgement
```

Actual offer/candidate gathering and connectivity checks can overlap. Signaling may also be needed for later connections, renegotiation or repair, but not to forward user events on an established DataChannel.

### B.5 Direct-first and relay modes

```mermaid
flowchart TD
    A[Two peers negotiate ICE] --> B{Usable non-relay pair?}
    B -->|Yes| C[Direct WebRTC path]
    B -->|No| D{TURN explicitly enabled?}
    D -->|No| E[Visible failure and retry / network change]
    D -->|Yes| F{Usable relay path?}
    F -->|Yes| G[Encrypted WebRTC traffic via TURN]
    F -->|No| E
    C --> H[Inspect selected pair and show direct]
    G --> I[Inspect selected pair and show relayed]
```

```mermaid
flowchart LR
    A[Browser A] <==>|Encrypted packets| T[TURN relay]
    T <==>|Encrypted packets| B[Browser B]
```

- Default deployment: explicitly configure STUN and no TURN (`iceTransportPolicy: 'all'`). This permits host and reflexive paths; it does not guarantee connectivity.
- Optional compatibility deployment: add TURN URLs and short-lived credentials, retain `all` to allow direct paths. ICE chooses the candidate pair; check actual selection rather than assuming direct preference always wins.
- TURN test only: `iceTransportPolicy: 'relay'` with TURN configured; never ship this as the default direct-first policy.
- Never implement a REST, WebSocket, Firebase or database forwarding fallback. If direct mode fails, communicate the limitation or switch to a separately approved and disclosed TURN configuration.
- When diagnostics are unavailable, label the path `unknown`, not `direct`. Re-evaluate on ICE changes.

### B.6 Centralization inventory

| Component | Classification | Function / outage effect |
|---|---|---|
| Static host/CDN | Centralized | serves assets; uncached new loads need it |
| PeerServer | Centralized connection broker | new negotiation/discovery may fail on outage; existing viable channels may continue |
| STUN | Centralized infrastructure | assists candidate discovery; some networks may connect without it |
| TURN (optional) | Centralized traffic relay | relayed channels depend on it; direct channels do not |
| Auth/reference API (TBD) | Optional centralized service | identity/reference needs only; no collaborative content |
| Browser mesh | Decentralized | exchanges collaborative data and membership; no permanent host authority |
| IndexedDB replicas | Decentralized per browser | local storage; not guaranteed backup or cloud durability |

---

## C. Technology selection

| Technology | What it provides | Advantages | Costs / limitations | Decision |
|---|---|---|---|---|
| Native WebRTC | Browser transport primitives | maximum control, no transport library | implement SDP/ICE signaling, glare handling, recovery, framing | underlying foundation; not raw implementation for MVP |
| PeerJS | WebRTC wrapper and PeerServer protocol | fast direct DataChannel setup, useful connection events, access to native stats | routing IDs are not users; no built-in room membership, shared-state merge or persistence | **selected MVP transport** |
| Yjs | CRDT document and shared types | convergent concurrent edits, incremental binary changes | schema and merge semantics needed, more code/testing | conditional, only if needed |
| y-webrtc | Yjs WebRTC provider + signaling ecosystem | built-in document discovery/sync, awareness | provider-specific networking, same-browser BroadcastChannel may mask P2P proof, no generic PeerJS room API | alternative if CRDT-first feature; not combined by default |
| y-indexeddb | Yjs local persistence provider | efficient local document restore, offline editing support | only for Yjs, local load is not network sync | use only with Yjs |
| IndexedDB | Browser asynchronous transactional data storage | no extra runtime dependency, structured values, local persistence | schema upgrades, errors and quota/eviction handling | **selected MVP storage** |

### C.1 Recommended stack and switching rule

- MVP: `peerjs` + built-in Web APIs (`crypto`, `indexedDB`, `TextEncoder`, etc.) + hosted PeerServer or a minimal self-hosted `peer` server. No extra realtime framework or database.
- If the feature is append-only events, keep this baseline; do not add a CRDT simply for a buzzword.
- If the feature involves simultaneous editing of shared mutable objects/text, add `yjs` and `y-indexeddb`, and use the existing PeerJS channel with a small state-vector protocol (E.7). This avoids a second networking stack. Pin compatible versions in the lockfile.
- If complex collaborative editing is confirmed before coding begins and generic message/presence needs are small, choose `Yjs + y-webrtc + y-indexeddb` instead of PeerJS. Wrap the provider behind the same public module contract; implement or explicitly revise message, admission and diagnostics semantics. Do not run both transports for the same feature merely to get rooms.

Library documentation: PeerJS [6–8], Yjs document updates [9], y-webrtc [10], y-indexeddb [11]. Provider public endpoints and package compatibility need actual deployment smoke tests. No package version is invented here; installation commands below are starting points, not evidence of installed dependencies.

```bash
# In the chosen project/package directory, if the team uses npm:
npm install peerjs
# Only after deciding to use Yjs on the existing transport:
npm install yjs y-indexeddb
# Alternative CRDT-first branch, not an additional transport:
# npm install yjs y-webrtc y-indexeddb
```

---

## D. P2P module design

### D.1 Folder layout (proposed, adapt to actual repo)

```text
src/
  p2p/
    index.js                 # createP2P factory, only public exports
    session.js               # lifecycle, event dispatch, state transitions
    transport/peerjs.js       # Peer and DataConnection adapter
    rooms.js                 # invitations, roster, dial/repair
    protocol.js              # versioned encoding, schema validation, bounds
    admission.js             # room proof handshake, peer admission
    sync.js                  # durable event reconciliation
    storage.js               # IndexedDB repository, migrations, restore
    diagnostics.js           # ICE selected pair and counters
    errors.js                # typed public error codes
    mock.js                  # fake adapter implementing same API
    types.d.ts               # public contract for editors/TypeScript callers
    README.md                # quickstart, configuration, constraints
    __tests__/               # unit and contract tests
examples/
  p2p-playground/            # plain browser UI, independent of main website
# Optional only: src/p2p/crdt.js; infra/peer-server.js
```

Use ES modules; TypeScript implementation is optional. The module must never import website UI, framework state, DOM components or application backend clients. The website imports only `index.js`, the mock during development and public types. Instantiate one session per active room/tab. No singleton shared across unrelated rooms. If the website uses SSR, instantiate only in browser code; importing the module should not access browser globals at module evaluation time.

### D.2 Public API (ours, not a library API)

Detailed input, output and event contracts in F. Method names below are proposed and must be frozen before parallel work.

| Method | Purpose |
|---|---|
| `createP2P(options)` | Instantiate isolated, initially idle session |
| `createRoom()` | Create local room, register routing ID, return invite |
| `joinRoom(invite)` | Restore/join room, connect and authenticate bootstrap |
| `send(type, payload, options?)` | Send durable broadcast or transient broadcast/unicast |
| `on(event, callback)` | Subscribe; returns unsubscribe function |
| `disconnect()` | Stop networking and retries, flush/close persistence, retain saved room |
| `getPeers()` | Snapshot of admitted live peers |
| `getConnectionStatus()` | Snapshot of aggregate connection/persistence/sync state |
| `getHistory()` | Current validated durable records, in deterministic display order |
| `getInvite()` | Current invite pointing at own routing ID; only while registered |
| `reconnect()` | Retry signaling and peer connections for active room |
| `getDiagnostics()` | Async per-peer path classification and transport counters |

Internal responsibilities: session owns lifecycle; transport maps actual library events; room logic owns peer IDs and admission; protocol owns validation, size limits and versions; sync owns durable store, dedup, merge; storage only persists; diagnostics never emits content; UI receives snapshots and events.

### D.3 Actual PeerJS transport smoke test

The following is **real PeerJS API** (not the complete room module). Run in two independent browser contexts; use actual peer IDs printed by the browsers. Attach handlers immediately. This is only a transport spike, with no room authentication or persistence; never ship as the public feature.

```js
import { Peer } from 'peerjs';

const peer = new Peer({
  config: {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    iceTransportPolicy: 'all'
  }
}); // default PeerServer Cloud; verify availability / use explicit host later

function attach(conn) {
  conn.on('open', () => {
    console.log('channel open', conn.peer);
    conn.send({ type: 'smoke-test', text: 'Hello from a browser' });
  });
  conn.on('data', data => console.log('received', data));
  conn.on('close', () => console.log('channel closed'));
  conn.on('error', err => console.error('channel error', err.type));
}
peer.on('open', id => console.log('my routing ID:', id));
peer.on('connection', attach);
peer.on('error', err => console.error('peer error', err.type));

// Call after local 'open', with the other browser's ID. Only one side dials.
export function connectTo(remoteId) {
  const conn = peer.connect(remoteId, {
    reliable: true,
    serialization: 'json'
  });
  attach(conn);
  return conn;
}
```

Verify actual `dataChannel.ordered`, `maxRetransmits` and `maxPacketLifeTime` for the pinned release; use the reliable ordered channel for durable records. Real PeerJS APIs include `peer.connect`, `peer.on('connection')`, `conn.send`, `conn.on('data')`, `conn.close`, `conn.peerConnection` and `conn.dataChannel`. `peer.disconnect()` disconnects signaling while preserving existing peer connections; `peer.destroy()` closes the instance and connections. Our module's `disconnect()` means full session teardown and therefore uses appropriate close/destroy behavior internally, not just the PeerJS method with the same name. [6–8]

### D.4 Protocol and limits (proposed v1)

Use JSON for baseline control and app records. Validate after decoding, before acting; accept only plain objects with expected fields. Example durable record:

```json
{
  "v": 1,
  "kind": "APP_EVENT",
  "roomId": "room-random-id",
  "id": "event-random-uuid",
  "authorId": "random-local-actor-id",
  "clock": 12,
  "type": "demo.item.added",
  "payload": { "text": "Example collaborative item" }
}
```

`authorId` is a persistent local pseudonymous actor identifier, not a verified account. `peerId` is a routing/session identifier; never trust record `authorId` as proof of identity. Optional `displayName` is untrusted text. Generate event IDs with `crypto.randomUUID()`. For transient events use separate `APP_EPHEMERAL` kind with ID/type/payload and no durability promise.

| Kind | Purpose | Phase |
|---|---|---|
| `HELLO`, `PROOF` | protocol, nonces, membership authentication | before admission |
| `ROSTER` | bounded list of admitted routing IDs | after admission |
| `APP_EVENT` | validated immutable domain event | admitted only |
| `APP_EPHEMERAL` | presence or non-durable signal | admitted only |
| `SYNC_INVENTORY` | paged durable event ID set | admitted only |
| `SYNC_REQUEST` | bounded missing-ID list | admitted only |
| `SYNC_BATCH` | bounded page of durable records | admitted only |
| `SYNC_DONE` | round ID and completed direction | admitted only |
| `ACK` | receipt status for a durable event after commit or memory-only receipt | admitted only |
| `PING`, `PONG` | optional liveness | admitted only |

Proposed guardrails: 8 KiB UTF-8 encoded max per app payload; 16 KiB max per full encoded frame (also respect negotiated SCTP message size and actual serialization overhead); split sync inventories and batches into independently bounded frames, including page/round IDs; 10 app frames/s per admitted peer with burst 20; a separate bounded sync/control budget; at most 2,000 retained durable events per room and 4 peers including self. At cap, refuse new durable writes with `HISTORY_LIMIT`, not silent deletion; reconcile already accepted IDs if capacity permits, otherwise report sync failure. If a union exceeds the cap, record the conflict and stop declaring convergence; no lossy auto-pruning. These are prototype safety defaults, configurable after testing. Use `bufferedAmount` and bounded queues (e.g. 256 KiB/connection), drain on `bufferedamountlow` or bounded polling. Reject overflow (`BACKPRESSURE`) or retry bounded sync pages later. No unbounded allocations or large files in v1.

---

## E. Data synchronization

### E.1 Select the collaboration model before coding the feature

| User interaction | Recommended model | Conflict behavior |
|---|---|---|
| Messages, immutable contributions, activity log | Durable event set | union by unique event ID; stable display order |
| Cursor, temporary presence, live pointer | Ephemeral event | latest received signal; expire after timeout; no replay |
| Independent edits to structured fields | Domain-defined operations, or Yjs `Y.Map` | explicitly define conflict resolution per field |
| Simultaneous editing of the same text/list | Yjs `Y.Text` / `Y.Array` | CRDT convergence; domain invariants still require design |
| Exclusive booking, financial balance, strict global uniqueness | Requires separate invariant/authority design | do not pretend local CRDT merge enforces global exclusivity |

The actual domain feature and schema are TBD. The baseline supports durable append-only events and ephemeral signals. Do not expose a generic mutable snapshot replacement method: replacing entire state is unsafe under concurrent edits.

### E.2 Durable message exchange and deterministic projection

1. The website calls `send(type, payload)` with a registered durable type.
2. The module validates the domain payload, allocates ID and increments its Lamport clock, constructs a record, then commits it to the room's IndexedDB store (or marks it memory-only if persistence is unavailable).
3. It adds the record to the local replica, emits `message` once with `source: 'local'`, then attempts delivery to each admitted remote peer. The UI does not separately append a second local message.
4. The receiver validates room, version, kind, type, payload and bounds. For a new ID, it commits/accepts the record and emits `message` with `source: 'remote'`. For a known ID, it does not emit again. A known ID with different content is a protocol violation; do not overwrite it.
5. The receiver sends `ACK` to the immediate sender with `eventId` and `receipt: 'persisted' | 'memory-only'`. It may gossip newly accepted durable records to other admitted peers to bridge partial meshes. Deduplication prevents forwarding loops. Acknowledgements track immediate peers only; they do not certify global delivery.
6. On receipt, set local Lamport clock to `max(localClock, receivedClock)`; on the next local event increment once. On restore, initialize the clock from the stored maximum. Bound clock values to safe integers with adequate headroom; reject malformed values.
7. Display durable events by `(clock, authorId, id)` using deterministic code-unit comparison (not locale-dependent sorting). This is a stable ordering once replicas have the same set, not an accurate global wall-clock timeline. Use ID-keyed rendering; arrival of old records can reorder the UI.

```mermaid
flowchart LR
    UI[Domain action] --> V[Validate and allocate event ID]
    V --> P[Commit local replica]
    P --> A[Emit local event]
    P --> D[Send to admitted peers]
    D --> R[Receiver validates and deduplicates]
    R --> Q[Commit remote replica]
    Q --> U[Emit remote event and ACK]
    Q --> G[Gossip new record if needed]
```

`send()` resolving means local acceptance and a best-effort enqueue attempt, not remote delivery. The UI may show queued, acknowledged by N peers, or local-only. A transient message is never replayed or included in history; dropped transient updates are acceptable. Durable events remain available for later anti-entropy even if every send attempt fails.

### E.3 Initial sync, late join and anti-entropy

For the bounded v1 event log, exchange complete ID inventories rather than invent a version-vector protocol for arbitrary events.

1. Restore local persisted records before exposing the session as ready; rebuild ID index and Lamport clock.
2. After room admission, each peer starts a uniquely identified bidirectional sync round. Both sides send paged inventories, each tagged with `roundId`, page index and final-page indicator. Validate total page count, IDs and bounds.
3. Each side computes remote IDs absent locally and requests only those IDs, in bounded pages. Peers send `SYNC_BATCH` frames. Use the same validation/commit/dedup path as normal messages.
4. A side sends `SYNC_DONE` when all advertised missing IDs for its direction are accepted, or reports `SYNC_FAILED` on timeout/invalid response. A zero-difference round still completes explicitly.
5. Keep live updates enabled during the round. If either local inventory changes during a round, perform a follow-up inventory exchange; repeat until stable or report still syncing. Do not block UI indefinitely on a busy room.
6. Repeat on reconnect, new peer admission and periodically (proposed 30 s while connected, with jitter); avoid overlapping rounds per link. If a requested ID cannot be supplied, end round with explicit error and retry against another peer if available.

`syncState: 'synced'` means the current round completed with all currently admitted peers for the observed inventory, not that every offline replica or future operation is synchronized. A room with no remote peers reports `local-only` after local restore. Report `syncing` or `failed` when appropriate. The P2P data exchange never goes through signaling.

### E.4 Concurrent modifications and conflict rules

An append-only record union converges for honest peers that eventually receive the same valid events. This does not automatically resolve a mutable domain conflict. Two users can create different contributions simultaneously and both survive; two users changing the same business field require a deliberate policy. A simple deterministic last-writer rule based on `(clock, authorId, id)` can converge, but it loses one value and does not necessarily select the real-time latest edit. Use only if the website owner accepts that semantic; avoid using timestamps alone. Deletes need durable tombstones or domain operations, not silently removing a record from the replica.

A CRDT (conflict-free replicated data type) encodes changes so independent updates can be merged consistently without a central ordering server. It offers eventual convergence when replicas receive the relevant updates; it does not make peers trustworthy, preserve every user's semantic intent, guarantee instantaneous consistency, or enforce arbitrary cross-record invariants. For shared text use the appropriate CRDT sequence instead of storing the entire text as one competing field.

### E.5 Join, leave, refresh and reconnection

- Peer joining: register routing ID, establish channel, authenticate, exchange roster and state. Newly joined peers can sync from any reachable admitted replica, not only the creator.
- Peer leaving: close that connection, update peer list and UI; retain durable records. Treat temporary disconnect as a recoverable state, not immediate data deletion.
- Signaling disconnect: keep established channels alive; retry PeerJS signaling registration with capped exponential backoff and jitter. Actual PeerJS `peer.reconnect()` is for disconnected signaling and is not a universal DataChannel repair.
- DataChannel failure: close failed link, schedule deterministic redial using known candidates; if local signaling is unavailable, restore it first. Recreate the peer instance when destroyed/unrecoverable; on routing-ID collision generate a new ID and refresh invite/roster. Do not reuse an old connection object.
- Suggested retries: 1, 2, 4, 8, 15 seconds with jitter, then manual retry. Cancel on explicit disconnect or room switch; guard async callbacks with a session generation ID.
- Refresh: store room metadata and a per-tab routing ID in browser session storage where available; reuse that ID on reload if registration succeeds. Do not rely on `beforeunload` or a guaranteed immediate release of the old ID. A duplicated tab may inherit session storage; handle `unavailable-id` without destroying another tab. A saved actor ID may be shared by tabs; independent event UUIDs prevent accidental event ID collision.
- Save an invite and a bounded list of last-known peer IDs in the room's local metadata, subject to the secret storage policy in K. On restore try the original bootstrap and known peers. A newly issued invite from a live peer is required if all remembered IDs are stale.
- Offline edits: durable events can be accepted after room context and storage restoration even if zero peers are connected. Reconcile after rejoin. Ephemeral sends are rejected when no eligible peers exist.

### E.6 Browser persistence (baseline)

Use a single versioned IndexedDB database, proposed name `ndi-p2p-v1`, with stores:

| Store | Key | Contents |
|---|---|---|
| `rooms` | `roomId` | schema version, invite/metadata per policy, known peer IDs, last activity |
| `events` | `[roomId, id]` | validated immutable durable records; index on `roomId` |
| `meta` | key | local pseudonymous actor ID, migration version |

Implement `open`, `loadRoom`, `putEventIfAbsent`, `saveRoom`, `clearRoom`, `close`. Handle `onupgradeneeded`, blocked upgrades and `versionchange` by closing stale handles. Use a read-write transaction for check-and-add and resolve writes only on transaction completion. A transaction commit is not a guarantee against device failure. Handle quota and private browsing errors, show a persistent memory-only warning, and let the user export data if appropriate. Never claim that a memory-only ACK was saved. Avoid storing raw secrets in logs or the event store. Clearing data for one room must not affect others; ensure concurrent tabs do not resurrect deleted records without user action, or restrict the clear action to a closed room and document re-sync behavior.

`navigator.storage.persist()` can be requested where supported, but may be denied. Data is origin/profile scoped and can be evicted or manually deleted. An offline page refresh also needs the website shell to be available (cached assets or an optional tested service worker); IndexedDB alone cannot load the website. [11–13]

```js
// Actual IndexedDB API. Illustrative helper used by storage.js.
function commitNewEvent(db, record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('events', 'readwrite');
    tx.objectStore('events').add(record); // composite key [roomId, id]
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IDB transaction aborted'));
    tx.onerror = () => {}; // default abort; reject on transaction abort
  });
}
```

Production helper must classify duplicate-key errors, compare the existing content, and reject mismatched duplicates; the snippet only illustrates commit semantics. Maintain in-memory indexes and serialize writes per room to avoid duplicate UI events while asynchronous transactions complete.

### E.7 Conditional CRDT implementation (not required for append-only MVP)

If the feature truly needs shared mutable state, use Yjs in the module, not in the website's network code. Negotiate a matching schema/protocol version; use a separate typed binary framing protocol on the same PeerJS connection adapter (e.g. binary serialization for all frames in this branch, or explicitly encode binary data as base64 in JSON and enforce encoded size limits). Do not send raw `Uint8Array` with the MVP JSON serialization and assume it round-trips. Add bounded chunk/reassembly, maximum document/update size, timeouts and cleanup for large sync frames, or deliberately constrain the demo document size and reject oversized updates before claiming successful sync.

Actual Yjs APIs [9, 11], illustrative transport integration (the `wire` object below is an internal adapter to implement, not a Yjs API):

```js
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';

export function makeSharedDocument(roomId, wire) {
  const doc = new Y.Doc();
  const db = new IndexeddbPersistence(`ndi-yjs-v1:${roomId}`, doc);
  const text = doc.getText('sharedText'); // illustrative domain only
  const remoteOrigin = Symbol('remote');
  let restored = false;
  const ready = new Promise(resolve => {
    db.on('synced', () => { restored = true; resolve(); });
  });

  // Flood local updates. Full mesh avoids a need to re-forward remote updates;
  // if mesh is partial, run periodic state-vector exchange on every live edge.
  const onUpdate = (update, origin) => {
    if (restored && origin !== remoteOrigin) wire.broadcast('Y_UPDATE', update);
  };
  doc.on('update', onUpdate);

  return {
    doc, text, ready,
    async syncWith(peerId) {
      await ready;
      wire.send(peerId, 'Y_VECTOR', Y.encodeStateVector(doc));
    },
    async onFrame(peerId, kind, bytes) {
      await ready;
      // wire has already authenticated, bounded, validated and reassembled bytes.
      if (kind === 'Y_VECTOR') {
        wire.send(peerId, 'Y_UPDATE', Y.encodeStateAsUpdate(doc, bytes));
      } else if (kind === 'Y_UPDATE') {
        Y.applyUpdate(doc, bytes, remoteOrigin);
      }
    },
    destroy() { doc.off('update', onUpdate); doc.destroy(); }
  };
}
```

This is a conceptual adapter, not a complete production provider. Add ready timeout/error detection, safe decoding with exception handling, symmetric state-vector requests on admission, periodic reconciliation, sync completion/ACKs, queueing, and explicit persistence teardown. The `synced` event means initial local load, not remote convergence or per-update durable commit. Do not promise a `persisted` ACK for Yjs updates without implementing a verified durability acknowledgement; expose the distinction in the contract. Document any separate event log and Yjs database; do not persist the same document redundantly in two formats without justification.

If using **y-webrtc instead**, actual provider setup is `new WebrtcProvider(roomName, doc, { signaling: [...], password, peerOpts: { config: { iceServers: [...] } } })`; `password` helps protect signaling but is not a full user authorization/role system. Its default same-browser optimization can use BroadcastChannel, so test between devices or separate browser profiles and verify WebRTC statistics. Its topology is bounded; do not assume full connectivity for large rooms. Do not use y-websocket as a collaborative data fallback. Destroy providers when leaving; pin and test APIs against the actual versions. [10]

---

## F. Integration contract

### F.1 Deliverables from P2P developer to website developer

| Deliverable | Required content | Acceptance |
|---|---|---|
| Public module | `createP2P` factory and methods below | imports in target project without framework assumptions |
| Public contract | `types.d.ts` or equivalent JSDoc, event names, semantics | mock and real adapter pass same contract tests |
| Mock adapter | predictable room/status, local and injected remote events, error simulation | website can implement screens before live transport |
| Playground | create/join/send, peer list, sync status and stats | runs independently on two devices |
| Domain registry | agreed type names, payload validators and size limits | unsupported types rejected on both adapters |
| Config guide | signaling host/port/path, ICE config, relay policy, storage flags | no secrets committed; direct-only default |
| Operational artifacts | test report, known limitations, README + demo steps | teammate can reproduce without author present |

### F.2 Public interface v1 (proposed specification)

The following TypeScript declaration describes the **team's own module**. The implementation may be plain JavaScript. The public contract is deliberately transport-agnostic: no `Peer`, `RTCPeerConnection`, `Y.Doc` or UI component escapes it.

```ts
export type Json = null | boolean | number | string | Json[] |
  { [key: string]: Json };
export type ConnectionState = 'idle' | 'connecting' | 'waiting' |
  'connected' | 'degraded' | 'reconnecting' | 'disconnected' | 'error';
export type SyncState = 'local-loading' | 'local-only' | 'syncing' |
  'synced' | 'failed';
export type Path = 'direct' | 'relay' | 'unknown';
export interface Invite {
  version: 1; roomId: string; roomSecret: string; bootstrapPeerId: string;
}
export interface RoomInfo {
  roomId: string; selfPeerId: string | null; actorId: string;
  invite: Invite; // current usable self invite or last known invite if offline
}
export interface PeerInfo {
  peerId: string; displayName?: string; path: Path; connectedAt: number;
}
export interface Status {
  roomId: string | null; state: ConnectionState; sync: SyncState;
  signaling: 'offline' | 'connecting' | 'online';
  persistence: 'loading' | 'ready' | 'memory-only' | 'closed';
  peerCount: number; selfPeerId: string | null;
}
export interface RecordV1 {
  v: 1; kind: 'APP_EVENT'; roomId: string; id: string;
  authorId: string; clock: number; type: string; payload: Json;
}
export interface EphemeralV1 {
  v: 1; kind: 'APP_EPHEMERAL'; roomId: string; id: string;
  type: string; payload: Json;
}
export interface SendResult {
  id: string; local: 'persisted' | 'memory-only' | 'not-stored';
  enqueuedPeerIds: string[]; failedPeerIds: string[];
}
export interface MessageEvent {
  record: RecordV1 | EphemeralV1;
  source: 'local' | 'remote' | 'sync'; fromPeerId: string | null;
}
export interface Diagnostic {
  peerId: string; path: Path; localCandidateType: string | null;
  remoteCandidateType: string | null; bytesSent: number | null;
  bytesReceived: number | null; sampledAt: number;
}
export interface P2PError extends Error {
  code: string; recoverable: boolean; peerId?: string;
}
export interface P2PEvents {
  status: Status;
  peers: PeerInfo[];
  peerJoined: PeerInfo;
  peerLeft: { peerId: string; reason: string };
  message: MessageEvent;
  historyReady: RecordV1[];
  ack: { eventId: string; peerId: string; receipt: 'persisted' | 'memory-only' };
  error: P2PError;
}
export interface Options {
  displayName?: string;
  // Synchronous pure payload validator, shared by all clients.
  types: Record<string, { durable: boolean; validate: (x: Json) => boolean }>;
  signaling?: { host: string; port: number; path: string; secure: boolean };
  iceServers: RTCIceServer[];
  allowRelay?: boolean; // false by default; disallow TURN URLs if false
  maxPeers?: number;    // includes self, default 4
  persistence?: boolean; // default true
}
export interface P2P {
  createRoom(): Promise<RoomInfo>;
  joinRoom(invite: Invite): Promise<RoomInfo>;
  send(type: string, payload: Json, options?: {
    to?: string; // unicast only for ephemeral types
  }): Promise<SendResult>;
  on<K extends keyof P2PEvents>(event: K,
    cb: (value: P2PEvents[K]) => void): () => void;
  disconnect(): Promise<void>;
  reconnect(): Promise<void>;
  getPeers(): PeerInfo[];
  getConnectionStatus(): Status;
  getHistory(): RecordV1[];
  getInvite(): Invite;
  getDiagnostics(): Promise<Diagnostic[]>;
}
export function createP2P(options: Options): P2P;
```

### F.3 Method behavior and lifecycle

| Method | Resolves / returns | Failure and edge behavior |
|---|---|---|
| `createP2P(options)` | new idle session; validates options synchronously | `INVALID_CONFIG` or `UNSUPPORTED_BROWSER` |
| `createRoom()` | room restored/initialized, signaling registered, self invite available; may have zero peers | reject on registration timeout; keep local room if created, surface recovery |
| `joinRoom(invite)` | local replica restored and at least one admitted channel to bootstrap/known peer | if network fails but local room is restored, reject `JOIN_TIMEOUT`/`BOOTSTRAP_UNAVAILABLE` and keep active local room in `degraded`; explicit retry possible; never resolve as remote-ready without admission |
| `send(type,payload,{to?})` | durable locally accepted and enqueue attempted, or transient enqueue accepted | reject invalid/oversized payload, wrong state, cap, unsupported target; durable can succeed with zero remote recipients; transient rejects with `NO_PEERS` or `BACKPRESSURE` if none enqueued |
| `on(event,cb)` | idempotent unsubscribe | no implicit initial replay; call getters for initial state; listeners isolated from networking failures |
| `disconnect()` | networking stopped, storage writes drained, handles closed | idempotent; retain local data; reject/report flush error; no automatic rejoin after explicit leave |
| `reconnect()` | reconnect attempt initiated and signaling registration restored | not a guarantee every old peer is reachable; watch status; reject if no active room |
| `getPeers()` / `getHistory()` / `getConnectionStatus()` | detached snapshots; no mutable internal references | empty arrays/idle before room open; after explicit disconnect, clear active session snapshots |
| `getInvite()` | self-pointing invite for current registered routing ID | throw `NOT_READY` if not registered; never return an unusable self invite silently |
| `getDiagnostics()` | current per-link stats, missing fields as null/path unknown | handle browser stats gaps per link, no room secret or candidate IP exposed |

`createRoom()` and `joinRoom()` are mutually exclusive while a room is active; call `disconnect()` first to switch. Prevent concurrent lifecycle calls (`BUSY`) except `disconnect()` can cancel startup. Suggested 15-second connection/admission deadline per join attempt, bounded by the overall join deadline; report precise error and stop stale callbacks. Room secrets are supplied by explicit invite, not inferred from a room name. `getHistory()` returns a sorted copy; UI can re-render from it after events. `historyReady` fires once per local restore, including empty history, before network admission; a failed persistence load emits an error and memory-only status. Register listeners before invoking lifecycle methods. All async public failures use `P2PError` and emit the corresponding `error` event once per occurrence; UI chooses one display path to avoid duplicate toasts.

A locally accepted durable record triggers `message` locally once, after commit or explicit memory-only acceptance; the latter is marked via status/SendResult. Remote records received during normal/gossip exchange use `source: 'remote'`; batch-replayed records use `source: 'sync'`; persisted historical records are delivered in `historyReady`, not replayed as new `message` events. Transient sends do not echo a local `message` event and are not stored; the website updates its own transient UI separately if needed. `peerJoined` is emitted only after admission, `peerLeft` only for a previously admitted peer, and `peers` contains the new full snapshot on either change. `status` emits on meaningful state changes; `peerCount` excludes self. No callback should receive invite secrets except explicit room/invite return values.

### F.4 Connection states and UI mapping

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> connecting: create or join
    connecting --> waiting: creator registered without remote peers
    connecting --> connected: admitted remote peer
    connecting --> degraded: local ready but network failed
    connecting --> error: fatal initialization failure
    waiting --> connected: peer admitted
    waiting --> reconnecting: signaling lost
    connected --> waiting: last peer leaves normally
    connected --> degraded: partial mesh or signaling lost
    connected --> reconnecting: all links lost unexpectedly
    degraded --> connected: connection repaired
    degraded --> reconnecting: retry needed
    reconnecting --> connected: peer admitted
    reconnecting --> waiting: creator online without peers
    reconnecting --> degraded: retries exhausted
    error --> disconnected: cleanup
    waiting --> disconnected: explicit leave
    connected --> disconnected: explicit leave
    connecting --> disconnected: cancel
    degraded --> disconnected: explicit leave
    reconnecting --> disconnected: explicit leave
    disconnected --> connecting: new create or join
```

| State | UI behavior |
|---|---|
| `idle` / `disconnected` | show create/join; no active collaborative sends |
| `connecting` | joining/loading indicator; disable conflicting lifecycle controls |
| `waiting` | room created/registered, no peers; copy invite, durable local edits allowed |
| `connected` | one or more admitted peers and expected connections healthy; sync is a separate field |
| `degraded` | local workspace available but signaling/link/capability issue; show warning and retry |
| `reconnecting` | retry indicator; preserve local data; durable local edits allowed after restore |
| `error` | fatal initialization or invalid environment; show actionable error and reset |

Persistence and sync are orthogonal fields; connected does not mean synced or saved. If an active direct peer remains connected while signaling is down, show degraded with peer count >0 and continue data exchange. If no peer remains, report local-only; no remote data can arrive. For the strict baseline, relay is not enabled; if a relay candidate is detected contrary to config, close that link and report `RELAY_NOT_ALLOWED`.

### F.5 Errors and UI responses

| Code | Meaning / recovery |
|---|---|
| `INVALID_CONFIG`, `UNSUPPORTED_BROWSER`, `BUSY`, `NOT_READY`, `NO_ACTIVE_ROOM` | correct configuration, wait for operation, or initialize room |
| `INVALID_INVITE`, `VERSION_MISMATCH`, `AUTH_FAILED` | use a valid invite or matching build; do not reveal secret details |
| `SIGNALING_UNAVAILABLE`, `BOOTSTRAP_UNAVAILABLE`, `JOIN_TIMEOUT`, `ICE_FAILED` | retry, fresh invite, try another network; optional approved TURN |
| `ROOM_FULL`, `RELAY_NOT_ALLOWED`, `NO_PEERS` | explain capacity, transport policy or missing recipients |
| `INVALID_PAYLOAD`, `UNSUPPORTED_TYPE`, `PAYLOAD_TOO_LARGE`, `INVALID_TARGET` | developer/UI validation issue; do not retry blindly |
| `BACKPRESSURE`, `HISTORY_LIMIT`, `SYNC_FAILED` | slow sends, retry sync or export/start new room; never silently drop durable data |
| `STORAGE_UNAVAILABLE`, `STORAGE_QUOTA`, `STORAGE_FLUSH_FAILED` | warn about memory-only or unconfirmed save; export before close |
| `PROTOCOL_VIOLATION`, `RATE_LIMITED` | reject offending frame; close repeatedly abusive peer |

Use sanitized messages and stable error codes; never expose raw credentials, SDP or payloads to telemetry. The module may retry transient failures but should not retry authentication or schema failures automatically.

### F.6 Website integration example (plain JavaScript, proposed API)

This example uses placeholder `ui` methods supplied by the website developer. Replace the demo event type with the agreed national-feature operation. It is framework-independent and not a complete page.

```js
import { createP2P } from './p2p/index.js';

const p2p = createP2P({
  displayName: 'Participant',
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  allowRelay: false,
  types: {
    'demo.item.added': {
      durable: true,
      validate: x => x !== null && typeof x === 'object' &&
        !Array.isArray(x) && Object.keys(x).length === 1 &&
        typeof x.text === 'string' && x.text.length > 0 && x.text.length <= 500
    },
    'demo.presence': {
      durable: false,
      validate: x => x === 'active' || x === 'away'
    }
  }
});

const redrawHistory = () => ui.renderItems(p2p.getHistory());
const unsubs = [
  p2p.on('status', s => ui.setConnectionStatus(s)),
  p2p.on('peers', peers => ui.renderPeers(peers)),
  p2p.on('historyReady', redrawHistory),
  p2p.on('message', ({ record }) => {
    if (record.kind === 'APP_EVENT') redrawHistory();
    else ui.renderPresence(record);
  }),
  p2p.on('ack', ack => ui.markAcknowledged(ack)),
  p2p.on('error', err => ui.showError(err.code))
];
ui.setConnectionStatus(p2p.getConnectionStatus());

async function create() {
  try {
    await p2p.createRoom();
    ui.showInvite(p2p.getInvite()); // UI handles fragment encoding/copy securely
  } catch (e) { /* error event already displayed */ }
}
async function join(inviteObject) {
  try {
    await p2p.joinRoom(inviteObject);
    ui.showInvite(p2p.getInvite());
  } catch (e) { /* keep local workspace visible if available */ }
}
async function addItem(text) {
  try {
    const result = await p2p.send('demo.item.added', { text });
    ui.showDeliveryAttempt(result); // not a remote-delivery guarantee
  } catch (e) { /* error event already displayed */ }
}
async function leave() {
  await p2p.disconnect(); // listeners retained if UI will create another room
}
async function unmount() {
  try { await p2p.disconnect(); }
  finally { unsubs.forEach(off => off()); }
}
```

Render user text with safe text APIs (e.g. `textContent`), not raw HTML. A framework adapter may wrap subscriptions into its own state/store but must not reimplement networking. Avoid attaching listeners per render. For CRDT mode, freeze a revised domain-operation API (e.g. `applyOperation`, `getSharedState`, `stateChanged` event) before UI integration; don't leak raw Yjs internals or promise CRDT semantics through the append-only contract alone.

---

## G. Team responsibilities

### G.1 Ownership matrix

Actual names and headcount TBD. Roles may overlap, but each task has one accountable owner.

| Workstream | Owner | Dependencies / handoff |
|---|---|---|
| National subject, UX, domain feature and schema | Website developer | confirm operation types/validators with P2P developer |
| Room lifecycle, PeerJS transport, admission, sync, storage | P2P developer | uses contract and config only; independent playground |
| Mock and contract tests | P2P developer | website developer consumes same interface immediately |
| Main website integration | Website developer | P2P developer supports adapter/debug issues |
| Device/network test matrix | QA teammate (or designated developer) | needs live playground, then integrated build |
| Hosting, signaling configuration, reproducible deploy | Deployment teammate | works with P2P developer on ICE/WSS settings |
| README, compliance evidence and jury script | Documentation/demo teammate | collects actual diagnostics, cost data and limitations |
| Release and submission | Team lead (TBD) | final P0 evidence and official submission instructions |

### G.2 Parallel development workflow

1. First 20–30 minutes: agree actual collaborative use case, operation registry, room UX, public API, direct-only policy and file ownership. Commit contract and mock together. Do not wait for final UI design.
2. Website developer builds screens against `mock.js`: create/join, list, send/edit, loading, waiting, error, peer count. Mock simulates remote events and disconnected states; it is never production behavior.
3. P2P developer implements real adapter in independent playground. The mock must use the same validators, event names and method return shape; test both with a shared suite. No actual feature data goes to mock servers; use in-memory fake records.
4. Deployment teammate prepares static preview hosting and verifies WSS endpoint availability while QA prepares two devices and mobile hotspot.
5. At first green connection/message milestone, integrate using a factory swap; keep the playground as a diagnostic control. Re-run end-to-end tests with real adapter and disable mock via build-time configuration.
6. Freeze contract changes after integration unless both developers approve. Any breaking change requires updated types, mock, examples and contract tests in one pull request.

```mermaid
flowchart LR
    A[Agree contract and types] --> M[Mock adapter]
    A --> P[Real P2P module]
    M --> W[Website UI and feature]
    P --> T[Independent playground tests]
    W --> I[Integrate real adapter]
    T --> I
    D[Deployment and QA setup] --> I
    I --> Q[End-to-end and jury evidence]
```

Suggested branches: `feat/p2p-core`, `feat/website`, `feat/p2p-integration`; names adapt to existing Git workflow. Assign owners for `src/p2p/` and website paths, keep dependencies/lockfile changes coordinated, merge small tested commits, and keep `main` runnable. Use issue IDs P2P-01 etc.; record owner, done criteria, blockers and next action. Hold brief check-ins at transport, integration and release milestones rather than constant interruptions.

---

## H. Implementation roadmap

Time estimates are proposed engineering timeboxes, not promises; run website work and infrastructure setup in parallel. Adjust to remaining competition time and preserve a release buffer. Prioritize demonstrable behavior over broad feature scope.

| Step | Task / implementation details | Exit criterion | Priority / timebox |
|---|---|---|---|
| 0 | Confirm domain use case, schemas, contract and mock; choose direct-first policy | both developers can start independently | P0 / 25 min |
| 1 | Basic peer connection: create transport adapter and standalone playground; manual peer ID dial | peer instance registers; channel opens on two contexts | P0 / 30 min |
| 2 | Connection establishment/signaling: explicit ICE config, incoming events, deadlines, signaling errors | real WSS signaling + non-relay candidate pair inspected | P0 / 30 min |
| 3 | Direct messaging: schema, IDs, size limits, reliable channel, local/remote events | two-way messages, no app backend traffic | P0 / 40 min |
| 4 | Room management: invitation, proof handshake, admission, roster, duplicate links, leave | two authenticated room peers; third-peer mesh if time | P0 / 65 min |
| 5 | Sync: durable event union, inventory and requests, dedup; conditional CRDT only if feature requires | late join receives history; concurrent appends converge | P0 / 60 min |
| 6 | Persistence: IndexedDB schema, restore, transactional commit, memory-only warning | refresh retains history; offline edit + later sync | P0 / 45 min |
| 7 | Main website integration: swap mock for real adapter, map actual domain actions to agreed events | actual national-feature collaboration works | P0 / 45 min |
| 8 | Reconnection, timeouts, error UI, backpressure, cleanup | leave/rejoin, outage and invalid input tests | P0 / 45 min |
| 9 | Different browsers/devices/networks, three peers, direct verification, optional TURN comparison | signed-off test matrix and network evidence | P0 / 45 min |
| 10 | Final demo rehearsal, README, evidence capture, deployment freeze and submission | another teammate can demonstrate from clean start | P0 / 40 min |

Approximate serial baseline: 7 h 50 min, excluding conditional CRDT work and release buffer; compress the scope and distribute work if less time remains. Stop optional work at least 60 minutes before the team's submission cutoff (exact cutoff/process TBD). Deploy a working baseline early; do not leave hosting until the end.

### H.1 Practical prioritization

- **First checkpoint:** manual peer IDs and verified direct messages on two real devices. If this fails, fix network/signaling before building room or sync abstractions.
- **MVP gate:** two peers, private invite/admission, actual app action, durable event replica, refresh, status and proof of no backend forwarding. Keep simple bounded event-log sync.
- **Next gate:** three or four peers, robust late join, offline edits, creator departure, retry cleanup. Add these while QA tests the two-peer path.
- **Conditional gate:** CRDT only where required for meaningful collaboration. If text co-editing is the actual feature, treat it as core rather than optional and simplify elsewhere.
- **Stretch:** TURN fallback, offline app-shell service worker, polished diagnostics, export/import, directory or more sophisticated authorization. Do not jeopardize direct proof for these.

### H.2 If something fails

| Problem | Immediate action | Never do |
|---|---|---|
| Public signaling service unavailable | switch to tested alternate self-hosted PeerServer; update config/README | replace DataChannel with backend messaging |
| Campus NAT/firewall prevents direct connections | test hotspot or separate network; use verified direct LAN for demo; disclose network limits | claim relayed path is direct |
| Mesh complexity blocks progress | cap supported rooms at two temporarily; explicitly mark multi-peer target unmet | hide failed multi-peer tests |
| Persistence unstable | surface memory-only mode; fix transactions or scope demo; record failed persistence gate | claim successful save before commit |
| CRDT integration too large | choose a meaningful append-only feature if compatible with subject, or narrow editable scope | call naive overwrite conflict-free |

---

## I. Testing and validation

### I.1 Test setup

Use a standalone playground and then repeat critical tests on the integrated deployment. At least two independent devices or separate browser profiles, a third peer if possible, campus Wi-Fi and mobile hotspot, Chrome/Chromium and Firefox; Safari/mobile where available. Same-profile tabs can share storage and provider-specific BroadcastChannel paths; they are useful smoke tests, not sole proof of network P2P. Use non-sensitive synthetic payloads and a unique run marker. Record build/commit, browser versions, networks, relay policy, observed candidate types and pass/fail; do not record IPs, room secrets or private content in shared artifacts.

### I.2 Test matrix (all results pending until executed)

| ID | Scenario / action | Expected result |
|---|---|---|
| T01 | Two tabs on same machine; create, join, exchange 20 events each | no duplicate/missing IDs; inspect real channel, not shared-storage effects |
| T02 | Two independent browsers/profiles on one machine | both send/receive; ICE diagnostics recorded |
| T03 | Two computers on same LAN | direct pair, actual app updates, same durable record set |
| T04 | Two devices on different networks (Wi-Fi + cellular hotspot) | direct if reachable; otherwise explicit timeout/failure with no backend fallback; report outcome honestly |
| T05 | Three/four peers join, all publish operations | all converge, max one admitted link per pair, cap enforced best-effort |
| T06 | Late peer joins after 20 stored events | bidirectional inventory sync, all expected IDs present |
| T07 | Disconnect creator with at least two remaining peers | remaining peers exchange; stale original invite fails appropriately; new invite from remaining peer works |
| T08 | Abrupt close/tab sleep/network interruption | peer status changes, no duplicate link storm; durable data survives |
| T09 | Reconnect after adding different events on both offline peers | union converges; no duplicates; retries stop on explicit leave |
| T10 | Refresh same browser/profile with saved invite, peers still live | `historyReady` restores data; rejoin and catch up; routing-ID collision handled |
| T11 | Refresh with signaling blocked but website assets available | local records restored; degraded/local-only; no claim of fresh peer sync |
| T12 | All peers go offline, then one returns | returning replica retains saved records; fresh empty device cannot retrieve until a replica is reachable |
| T13 | Two peers append concurrently and exchange in different orders | same event IDs and deterministic sort; both contributions retained |
| T14 | If CRDT used: concurrently edit same text/field, offline then merge | final document state converges with documented conflict semantics; no forbidden invariants claimed |
| T15 | Send same event twice, same ID with different payload, wrong room/version | duplicate ignored; inconsistent/invalid frames rejected; no overwrite |
| T16 | Invalid invite/secret, unauthenticated peer, replay proof, self-join | admission fails or no duplicate self-link; no roster or history leak |
| T17 | Malformed/oversized JSON, unknown type, XSS string, rate flood | reject/drop/close as policy requires; safe rendering; UI remains responsive |
| T18 | Inspect selected candidate pairs and counters during collaboration | both endpoints non-relay on direct demo; counters increase; unknown explicitly labelled |
| T19 | Capture HTTP/WSS traffic and inspect app backend/signaling code/logs | no collaboration marker/payload/snapshot or forwarding API; only control/reference traffic |
| T20 | Stop/block signaling and app API after direct channel opens | existing viable peers exchange new marker; joining/recovery may fail |
| T21 | If TURN implemented: force `relay` with valid credentials | selected relay candidate, visible relay label; restore direct-first config afterward |
| T22 | If TURN implemented: deny/expire credentials or stop relay | clear connection failure/recovery; no alternative application relay |
| T23 | Simulate IDB unavailable/quota and room history cap | memory-only warning or explicit cap error; no false persisted ACK |
| T24 | Leave, switch rooms, repeated create/join, rapid double click | resources released; no stale callbacks, data bleed or listeners multiplying |
| T25 | Same device duplicated tab or ID already in use | new route ID when needed; no unintended disconnect of old session |
| T26 | Verify production build uses real adapter and HTTPS/WSS | no mock simulation or mixed content; actual P2P channel |

For performance: measure local monotonic-clock RTT using a test ping echoed over the admitted DataChannel (20+ samples; report p50/p95). If measuring one-way latency, use synchronized clocks and state clock uncertainty; do not present RTT/2 as an exact measurement. Use the actual feature as the functional test. Save a small test log with event counts, missing IDs, duplicate count and observed latency. Compare final canonical event IDs/values, not just UI counts.

### I.3 Programmatically verify direct vs TURN

Actual WebRTC `getStats()` through actual PeerJS `DataConnection.peerConnection`; this is a helper for the proposed `getDiagnostics()`. The selected pair may change, and browser stats support varies. Prefer transport `selectedCandidatePairId`; do not infer a selected path from any nominated candidate in the presence of ambiguity. [4, 5, 7]

```js
export async function inspectPath(conn) {
  const fallback = {
    peerId: conn.peer, path: 'unknown',
    localCandidateType: null, remoteCandidateType: null,
    bytesSent: null, bytesReceived: null, sampledAt: Date.now()
  };
  try {
    const report = await conn.peerConnection.getStats();
    const transports = [...report.values()].filter(s =>
      s.type === 'transport' && s.selectedCandidatePairId);
    const ids = [...new Set(transports.map(s => s.selectedCandidatePairId))];
    if (ids.length !== 1) return fallback; // ambiguous or not exposed
    const pair = report.get(ids[0]);
    if (!pair || pair.state !== 'succeeded') return fallback;
    const local = report.get(pair.localCandidateId)?.candidateType ?? null;
    const remote = report.get(pair.remoteCandidateId)?.candidateType ?? null;
    const directTypes = new Set(['host', 'srflx', 'prflx']);
    const path = local === 'relay' || remote === 'relay' ? 'relay' :
      directTypes.has(local) && directTypes.has(remote) ? 'direct' : 'unknown';
    return { ...fallback, path,
      localCandidateType: local, remoteCandidateType: remote,
      bytesSent: pair.bytesSent ?? null,
      bytesReceived: pair.bytesReceived ?? null, sampledAt: Date.now() };
  } catch { return fallback; }
}
```

Candidate-pair bytes include transport traffic and are not a pure application-payload measurement. Instrument encoded application frame bytes separately if needed; distinguish attempted/queued sends from acknowledgements. Refresh diagnostics on connection state/ICE changes and on demand. For browsers without a selected pair in stats, use browser-native inspection (`chrome://webrtc-internals`, `edge://webrtc-internals`, Firefox `about:webrtc`), or supported `RTCIceTransport.getSelectedCandidatePair()` as supplementary evidence; leave programmatic result unknown if unsupported.

### I.4 Prove that the application backend is not involved

1. Open DevTools Network on both browsers before joining; include HTTP/fetch/XHR, WS frames and other network requests. Keep signaling traffic visible, not just the app API.
2. Create/join the room and wait for admitted direct channels. Capture selected ICE candidate types and baseline bytes. Label browser network data as sensitive and redact addresses/credentials before publishing.
3. Clear or mark the network log. Send a distinctive synthetic marker (e.g. `NDI-P2P-RUN-17`) from A and observe it in B, then reverse direction.
4. Inspect app requests, signaling frames, analytics, service-worker behavior and any server request logs. Confirm no collaborative content, update encoding, snapshot, or corresponding store-and-forward API. Inspect code routes and the sending call path, since absence of a visible plaintext marker alone is not proof (payloads could be encoded/encrypted). Do not confuse normal signaling heartbeats with collaborative traffic.
5. Check actual selected pair and traffic counters at both ends; data-channel message counters if available. A direct label plus successful app action is strong evidence when combined with network and code inspection.
6. With the page and direct channel already open, stop a controlled self-hosted signaling service or block the signaling endpoint in both browsers, and disable the app API if present. Do not disable all networking. Send a fresh marker both ways. Confirm existing connections carry it; avoid new peer joins during this test unless explicitly showing the outage limitation.
7. Restore signaling. Show that new connections/reconnection may require it. If the existing peer connection breaks during the outage, record that result instead of claiming universal outage tolerance.

For external public signaling, logs may not be accessible; use client WS inspection, library/code audit and controlled self-hosted outage when possible. State evidence limitations explicitly. Never publish unsanitized WebRTC dumps or HAR files.

### I.5 Test report template

```text
Test ID: T__                 Result: PASS / FAIL / BLOCKED / NOT IMPLEMENTED
Build commit: TBD            Tester: TBD                Date: TBD
Devices/browsers: TBD        Networks: TBD              TURN enabled: yes/no
Expected: TBD                Observed: TBD
Selected ICE pair A: TBD     Selected ICE pair B: TBD
Sent / received / duplicate IDs: TBD
Evidence file (redacted): TBD
Known limitations / next action: TBD
```

---

## J. Deployment and infrastructure

### J.1 Deployment plan

1. Build and serve the website through its actual framework/tooling (TBD). Static output is preferred where compatible; if the website needs a backend, justify it separately. Example hosting candidates: GitHub Pages, Cloudflare Pages or a comparable HTTPS static host. Confirm plan limits, account access and build support before selection.
2. Configure public runtime/build settings for signaling and STUN URLs. For PeerJS Cloud, test service accessibility on venue networks. For self-hosting, use `peer` and a persistent WSS-capable runtime, not a static host or a short-lived HTTP function that cannot support long-lived WebSocket connections.
3. Verify HTTPS and WSS certificates, origin policy, firewall and browser compatibility. Use localhost/loopback for local development when appropriate; a phone browsing a laptop's insecure HTTP LAN address is not equivalent to localhost. Secure contexts matter for browser crypto and optional service-worker features. Do not disable browser security checks.
4. Deploy an independent playground URL or protected diagnostic route with synthetic data; document whether it is shipped in production. Run T03/T18/T19/T26 against deployed URLs, not just localhost.
5. Ensure deploy does not accidentally re-enable mock or relay mode; inspect build config and lock dependencies. Keep reproducible install/build commands in README.

Example self-hosted signaling (actual PeerServer API; optional, not mandatory): [8]

```bash
npm install peer
```

```js
// infra/peer-server.cjs, separate process if self-hosting is selected.
const { PeerServer } = require('peer');
PeerServer({
  port: Number(process.env.PORT || 9000),
  path: '/p2p',
  proxied: true, // only if actually behind a trusted reverse proxy
  allow_discovery: false
});
```

Terminate TLS at the chosen reverse proxy and forward WebSocket upgrade traffic; expose the expected `/p2p` path without mismatched rewrites. Protect administrative ports and configure connection/rate limits. Development without proxy should set `proxied: false`. Client settings must match the deployed hostname/path/port, for example:

```js
const options = {
  signaling: { host: 'SIGNALING_HOST_TBD', port: 443, path: '/p2p', secure: true },
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  allowRelay: false
};
// Pass alongside the required domain type registry to createP2P(options).
```

Public configuration is not secret. TURN credentials must be short-lived and issued via a justified secure mechanism if TURN is enabled. Never put long-lived TURN passwords, API secrets or private keys in browser code or Git history.

### J.2 ICE infrastructure choices

| Service | Baseline | Alternative / risk |
|---|---|---|
| PeerServer | PeerJS Cloud for initial spike if reachable | self-host if reliability/control needed; free public service may have quotas, outages or no SLA |
| STUN | explicit tested public STUN URL; Google example is not a guarantee of free unrestricted production service | self-host coturn as STUN or approved provider; UDP may be blocked |
| TURN | disabled for strict direct demo | optional managed/self-hosted TURN (e.g. coturn); bandwidth and credential management cost |
| Room directory | none | TTL signaling-only registry if product requires stable room lookup |
| Auth/reference | TBD, only if actual website needs it | no collaborative content or content-dependent routing |

Check actual host availability, provider terms, quotas and data handling. Public infrastructure may change or disappear. If deploying TURN, configure suitable UDP/TCP/TLS listeners and relay port range according to provider guidance, firewall and authentication. TURN over TCP/TLS can improve compatibility on restricted networks but adds latency/overhead; test actual network behavior. The optional relay mode remains WebRTC, not a plaintext application message server.

### J.3 Expected costs and evidence

These are illustrative planning scenarios, **not current vendor quotes or committed costs**. Actual pricing, quotas, currency, usage and account eligibility are TBD.

| Infrastructure | Hackathon expectation | Potential recurring cost driver |
|---|---|---|
| Static hosting | EUR 0 if eligible free tier suffices | asset bandwidth, custom domain, build quotas |
| Public signaling | EUR 0 if available under provider terms | availability/limits; optional VPS roughly EUR 5–15/month illustrative |
| Public STUN | EUR 0 if available under terms | optional hosted infrastructure |
| TURN | EUR 0 when disabled | egress/traffic, VPS or managed usage; varies with relay fraction |
| App collaboration server/database | EUR 0 for proposed P2P data plane | absent by design; other app services TBD |
| Browser resources | no direct cloud bill to team | client bandwidth, battery, CPU and storage shifted to users |

No promised zero cost for every network or deployment. Calculate actual server traffic using measured control bytes and relay traffic rather than just declaring P2P free. Illustrative fan-out comparison: 4 peers each send one 1 KiB event/s for 10 minutes. Total source events = 2,400; a traditional central broadcaster receives ~2.34 MiB and sends ~7.03 MiB to the other three peers, excluding protocol overhead. A direct full mesh shifts the ~7.03 MiB recipient-directed payload to peer uploads; the app backend handles zero collaborative payload bytes. TURN-relayed directed copies consume relay traffic proportional to their fraction; billing may count ingress/egress differently. Gossip duplicates, acknowledgements, sync and encryption overhead are additional in the real implementation. Measure them, do not present the toy model as a benchmark.

---

## K. Security, privacy and limitations

### K.1 Threat model and room access

Baseline target: a small invite-only prototype with honest collaborators and basic defenses against accidental or unauthenticated access. PeerJS routing IDs alone are public-addressing identifiers, not authentication. WebRTC DTLS encrypts transit, including when TURN is used, but does not by itself establish application user identity. A malicious admitted peer can read shared data, send deceptive edits, leak invites or refuse synchronization. Do not use sensitive personal data in the hackathon demo.

Proposed minimum admission protocol (implement and test before public use):

1. Generate room ID and independent secret using `crypto.getRandomValues` (at least 128 bits for the secret; encode base64url). No human-chosen short PIN as sole credential. Share only through the invite fragment or trusted copy action. Keep secret out of signaling metadata, analytics and logs.
2. On new DataChannel, exchange bounded `HELLO` frames with protocol version, room ID, routing ID and fresh random nonce (at least 128 bits). Verify the peer's claimed routing ID matches the actual connection's expected remote ID and room/version match. Reject self-connections.
3. Each side computes HMAC-SHA-256 with the room secret over a canonical, length-unambiguous transcript including protocol label/version, room ID, both IDs, both fresh nonces and the prover ID (and link ID if used). Sort peer IDs consistently and use fixed-order JSON array or length-prefixed encoding. Each side sends `PROOF` and verifies the counterpart using Web Crypto `subtle.verify`.
4. To protect against an active untrusted signaling intermediary rather than only unauthorized clients, bind proofs to the established DTLS certificate fingerprints as observed locally (local and remote SDP certificate fingerprints for the DataChannel transport, normalized with algorithm and paired to endpoint IDs). Require both sides' views to agree, reject absent/ambiguous fingerprints in a hardened build, and test against the pinned browser/library combination. If the baseline cannot implement this channel binding safely tonight, explicitly trust the configured signaling provider and disclose that an active signaling MITM is outside the prototype's protection; do not claim end-to-end peer identity authentication against malicious signaling. Use TLS to the signaling service.
5. Admit only after both local proof verification and local proof transmission, before any roster, app payload or history is accepted/sent. Reliable ordering ensures the proof precedes later data on each side; serialize asynchronous frame processing or hold later frames in a bounded queue until verification completes. Set a short handshake timeout (e.g. 5 s), cap pending unauthenticated links, rate-limit failures, and close malformed or replayed sessions. Fresh nonces prevent reuse across handshakes; proofs are role-bound to prevent reflection.
6. Optional account authentication is separate. If required, verify short-lived signed identity claims and explicitly bind them to room membership/peer identity; do not trust a name or an unverified `authorId`. Server authentication may be allowed, but it must not become the data plane. Robust authorization and revocation are TBD.

Illustrative actual Web Crypto helper, not the full handshake. The caller constructs a validated canonical transcript from authenticated-session context; do not accept a remote-supplied transcript as authoritative.

```js
const enc = new TextEncoder();
export async function hmacKey(secretBytes) {
  return crypto.subtle.importKey('raw', secretBytes,
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
export async function makeProof(key, canonicalFields) {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key,
    enc.encode(JSON.stringify(canonicalFields))));
}
export async function verifyProof(key, proofBytes, canonicalFields) {
  return crypto.subtle.verify('HMAC', key, proofBytes,
    enc.encode(JSON.stringify(canonicalFields)));
}
```

Serialize proof bytes as bounded base64url in the JSON wire protocol; validate encoding/length before verification. This proves possession of a shared capability, not a unique person's identity or role. Anyone with the secret can create a new peer and invite others. Do not invent custom encryption or promise forward secrecy for stored data. If stronger identity, confidentiality or group key rotation is required, use a reviewed protocol and revise scope.

### K.2 Security controls and privacy considerations

| Risk | Minimum control / limitation |
|---|---|
| Unauthorized room access | strong invite secret, admission proof, no data before admission, explicit failure |
| Leaked invitation | avoid URL query/logs/third-party scripts; new room/secret for revocation; old holders can retain existing data |
| Forged author or forwarded history | treat actor ID as unverified; validate each frame; signatures would be required for verifiable attribution across peers |
| Malicious peers / resource abuse | size, rate, history, queue, pending connection limits; disconnect abusive peers; CRDT updates remain untrusted |
| Cross-room injection / replay | exact room/version check, fresh handshake nonces, durable IDs, duplicate validation |
| XSS / prototype pollution | strict shape/type validation, safe rendering, avoid unsafe merges/eval; CSP where feasible |
| Transport privacy | DTLS protects content in transit; peer and infrastructure may see IP/connection metadata; no anonymity guarantee |
| Local storage privacy | IndexedDB not encrypted by this module; same-origin scripts and device access matter; opt-in remember-room secret or session-only policy |
| Moderation | local mute/block and ignore abusive content; no guaranteed global deletion/ban without additional trusted policy |
| Third-party telemetry | do not log room secrets, payloads, SDP, candidate addresses or full invites; audit trackers and network calls |
| Dependency / deployment | pin lockfile, review dependencies, HTTPS/WSS, avoid long-lived credentials, security headers |

**Secret persistence decision:** default to session-scoped storage for invite secrets where possible (refresh survives; closing browser may not). Persist room records and non-secret peer metadata in IndexedDB. Reopening later may require re-pasting the invite unless the user explicitly enables remembering it. If remember-room is enabled, store the secret locally only with a visible warning and a clear-room action. Local saved history can be read without a live connection, subject to the website's local access policy; don't promise account-level confidentiality from browser storage alone.

### K.3 Limitations to explain explicitly

- No always-online replica: if nobody holding data is online, a fresh device cannot retrieve it. Losing all browser replicas can permanently lose history. Browser data can be cleared/evicted; no centralized backup in baseline.
- No global authoritative user roster or moderation service: a local peer can leave/block others but cannot force deletion on other devices. Rotating the capability requires a new room or explicitly implemented key rotation.
- NAT/firewall/captive portals, browser throttling, mobile suspend and UDP filtering may block or interrupt direct connections. STUN does not guarantee success; TURN trades directness and cost for reachability.
- Mesh increases connections and per-user upload as rooms grow. Avoid claims of unlimited scaling or automatic robustness as users increase. The bootstrap invitation, static hosting and signaling remain availability dependencies for joining/new loads.
- Replicas are eventually consistent, not globally transactional. Clock ordering is logical, not wall-clock. A peer may be missing updates while offline; ACKs are not global delivery guarantees.
- DataChannels provide transport encryption, but trusted room peers can read plaintext and local storage is not encrypted by default. No anonymity, identity assurance or absolute security is implied.
- Moving server work to browsers can reduce centralized operational costs but increases client resources; environmental benefits require actual measurement, not inference from architecture alone.

---

## L. Jury demonstration

### L.1 Preparation checklist

- [ ] Deployed HTTPS site and independent playground both reachable.
- [ ] Two devices ready; third peer optional but valuable. Backup network tested.
- [ ] Fresh synthetic test room and known-good direct-only configuration.
- [ ] Connection diagnostics panel shows peer count, sync, persistence and selected candidate types.
- [ ] DevTools / browser WebRTC inspection ready; secrets and addresses redacted in recorded artifacts.
- [ ] Controlled signaling/app API outage method prepared and rehearsed; do not disrupt shared public services.
- [ ] Actual domain feature selected, not just transport demo; test records persisted.
- [ ] README, tested build commit, test matrix, known failures and cost comparison ready.

### L.2 Four-to-five minute demo script

| Time | Action | What to say / show |
|---|---|---|
| 0:00–0:30 | Show actual national-subject use case and architecture diagram | "Our collaborative operations travel over browser DataChannels. Signaling helps establish connections only." |
| 0:30–1:15 | A creates room, B joins from another device, optional C joins | Show admitted peer count and direct non-relay selected ICE pair; don't expose secret in recording |
| 1:15–2:00 | Each user performs actual feature action; observe all UI replicas | Real-time two-way updates; show event IDs or ACKs; concurrent append/CRDT example if supported |
| 2:00–2:45 | Stop/block signaling and app API after direct channel exists; send a fresh marker | Show no forwarding request, increasing transport counters and successful remote update; note new joins may fail |
| 2:45–3:30 | Restore infrastructure; disconnect one peer, then refresh and rejoin | Others continue if at least two remain; if only two peers, show local-only operation. Show saved history from IndexedDB before remote sync and catch-up after rejoin |
| 3:30–4:15 | Show backend inventory, cost table and limitations | No collaboration message server/database. Explain remaining hosting/signaling, network limits and optional TURN accurately |
| 4:15–5:00 | Optional forced TURN comparison or test report | Relay label changes; show allowed infrastructure but distinguish direct path; answer jury questions |

If live direct networking fails, use a verified earlier recording/test log and state that it is recorded evidence, not a live success. Keep a standalone playground to separate website integration faults from connectivity faults. Do not switch to fake/mocked data and describe it as P2P.

### L.3 Demonstrating savings credibly

Show the actual repository structure, list any backend routes, and compare with a hypothetical client/server design for the same feature. Count omitted components such as collaborative message routing, persistence API/database, server-side fan-out, and synchronization endpoints. Note that client-side merge, security, retries and persistence still require code and testing. If comparing lines of code or hours, measure actual implementation or clearly label the counterfactual estimate. Report actual hosting invoices or plan limits, network traffic observations and the illustrative model in J.3. Avoid claiming guaranteed cost savings at every scale or that P2P is always more energy efficient.

### L.4 Likely jury questions

| Question | Answer to substantiate with your actual build |
|---|---|
| Is there still a server? | Static hosting and signaling/STUN; optional auth/reference only if implemented. The application server does not forward collaborative data. |
| Is TURN still P2P? | WebRTC peers remain the endpoints, but the network path is relayed and consumes infrastructure bandwidth. Show which path is used and disclose the fallback. |
| What if the room creator leaves? | Existing mesh links do not depend on it. A new invitation from another live peer allows joining; old bootstrap invites can become stale. |
| How do users find each other? | Invite contains a routing ID and room capability; PeerServer negotiates, peers exchange admitted roster directly. |
| What if all users go offline? | Existing local replicas persist where available; new peers have no always-online source. |
| How do concurrent edits work? | Baseline event union for append-only operations; conditional Yjs CRDT for actual shared mutable state. Explain which is implemented. |
| Can malicious peers be trusted? | No; validate and limit traffic, use admission proofs, disclose identity/moderation limits. |
| Does data ever reach your backend? | Show code path, traffic inspection, outage test and stats. Explain any non-collaboration service separately. |

---

## M. README requirements

The submission README must reflect **the shipped implementation**, not all proposed features in this plan. Mark incomplete items plainly. Include the official AXOPEN challenge link, repository URL, live demo URL, tested commit and exact reproduction steps. The rules require justification of any backend [1].

### M.1 Required sections

- [ ] Actual national-subject feature and why P2P is meaningful for it.
- [ ] Architecture and sequence diagram distinguishing control and collaborative data paths.
- [ ] Complete centralized service inventory using the template below, including external dependencies, telemetry and static host.
- [ ] Exact dependency versions and installation/build/deploy commands; configuration variable names and safe examples (never secrets).
- [ ] Room discovery, invite lifecycle, admission and connection topology/capacity.
- [ ] Sync algorithm, conflict behavior, offline/late join/reconnect semantics, storage strategy and retention/clear policy.
- [ ] Direct/relay/unknown detection method; whether TURN is disabled/enabled and when it is selected.
- [ ] Privacy/security threat model, auth rules, trust assumptions and limits of moderation.
- [ ] Test matrix with actual results, tested browser/device/network combinations, redacted evidence, known failures.
- [ ] Jury demonstration instructions, network outage test, observed cost/complexity comparison and remaining dependencies.
- [ ] Explicit limitations and unimplemented roadmap items; team owners and contribution information.
- [ ] Submission requirements/links as published by event organizers, confirmed by team lead.

### M.2 Centralized service disclosure template

Replace every TBD; add a row for every actual service and remove unused examples or mark `not deployed`.

| Service / provider / endpoint | Deployed? | Exact purpose | Data transmitted/stored | Does it carry collaboration? | Outage impact / justification | Cost/terms |
|---|---|---|---|---|---|---|
| Static host / TBD | TBD | HTML, CSS, JS, assets | ordinary asset requests | no | uncached new loads depend on it | TBD |
| PeerServer / TBD | TBD | routing and signaling | routing IDs, offers/answers/candidates, heartbeats | no application payload | new connections may fail | TBD |
| STUN / TBD | TBD | ICE candidate discovery/checks | connection metadata | no | NAT traversal may be impaired | TBD |
| TURN / TBD | default no | encrypted relay fallback | encrypted WebRTC packets, connection metadata | yes, encrypted if selected | relayed paths depend on it | TBD |
| Auth / TBD | TBD | identity only if needed | auth metadata/claims, no collaborative payload | no | TBD | TBD |
| Reference API / TBD | TBD | non-collaborative reference data | TBD | no | TBD | TBD |
| Analytics/CDN/error reporting / TBD | TBD | justify or disable | strictly no collaborative payload or secrets | no | TBD | TBD |
| Optional directory / TBD | default no | room discovery only | TTL room ID and peer IDs | no | fresh lookup depends on it | TBD |

### M.3 Final release checklist

- [ ] Actual collaborative feature exchanges data over WebRTC.
- [ ] At least two independent browsers/devices prove a non-relayed path.
- [ ] No app backend, signaling service, cloud DB or analytics acts as a collaboration intermediary.
- [ ] TURN behavior accurately disclosed if implemented; no relay path labelled direct.
- [ ] Room access and validation tested; no secrets exposed in repository or logs.
- [ ] Local persistence and refresh tested; memory-only mode honestly indicated.
- [ ] Reconnection, peer leave, late join and concurrent operations tested where applicable.
- [ ] Existing direct-channel outage demonstration executed and outcome documented.
- [ ] Mock disabled in deployment; HTTPS/WSS and actual browser compatibility verified.
- [ ] Actual dependencies, costs, known limitations, all centralized services justified in README.
- [ ] Another teammate reproduced setup/demo; team lead checked official submission requirements.

---

## Decision register

The following defaults are recommendations made for this plan, not facts supplied by the team. Confirm or change them in the first coordination meeting; keep the register in Git.

| ID | Decision / unknown | Proposed default / current status | Owner / due |
|---|---|---|---|
| D01 | Actual national subject and collaborative feature | TBD; examples use neutral append-only contributions | website developer / before schema freeze |
| D02 | Website framework, repo paths, build tooling | TBD; framework-neutral ES module contract | website developer / kickoff |
| D03 | Domain event types, payloads, validators, mutable semantics | TBD; agree registry, use append-only where appropriate | both developers / kickoff |
| D04 | Transport and CRDT choice | PeerJS; add Yjs only if feature requires; alternative y-webrtc branch not baseline | P2P developer / before implementation |
| D05 | Room membership and topology | random capability invite, bootstrap peer, 4-user cap; no central directory | both / before room coding |
| D06 | Direct/relay policy | STUN only default; optional approved TURN separately tested | P2P + deployment / before network test |
| D07 | Signaling/STUN providers and credentials | actual providers TBD; PeerJS Cloud/public STUN for initial spike only | deployment / early smoke test |
| D08 | Local persistence, invite remember policy, sensitive data | IndexedDB events; session-scoped secret by default; no sensitive demo data | both / before integration |
| D09 | Auth, account roles, moderation and active signaling threat | capability-based admission baseline; account roles and hardened channel binding TBD | P2P + website / before public demo |
| D10 | Deployment origin, cost/free-tier eligibility, offline shell | TBD; HTTPS static preferred; service worker optional | deployment / early |
| D11 | Team member names and actual test device/network matrix | TBD; role ownership in G | lead / kickoff |
| D12 | Actual test results and limitations | unexecuted; record pass/fail evidence | QA / before release |
| D13 | Submission cutoff, required files and links | TBD; verify organizer instructions | lead / immediately |
| D14 | Numerical caps/timeouts and target latency | prototype defaults in A/D/F; tune after tests | P2P + QA / before release |

**Immediate first actions:** agree D01–D03; commit public interface and mock; run the PeerJS smoke test on two devices; confirm direct ICE diagnostics; then build room admission and integrate the first real website operation. If only one thing is demonstrated to the jury, make it genuine collaboration in the national application, not a generic chat disconnected from the subject.

---

## References

Official challenge and key library and browser documentation checked on 3 December 2026; additional standards and API references are included for implementation. Links are for implementation guidance; provider availability and compatibility must be tested in the real environment. Examples and thresholds in this plan are original proposed engineering specifications, not copied official requirements.

1. [La Nuit de l'Info 2026 — AXOPEN, Débranchez le serveur!](https://www.nuitdelinfo.com/defis/01a1ef0c-f62a-700e-ba82-d70f0da6c70f) — official requirements, allowed infrastructure, expected decentralization benefits and trade-offs.
2. [MDN — WebRTC connectivity](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Connectivity) — ICE, signaling and candidate selection.
3. [MDN — RTCDataChannel](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel) — data channel, ordering, buffering and lifecycle.
4. [MDN — RTCIceCandidatePairStats](https://developer.mozilla.org/en-US/docs/Web/API/RTCIceCandidatePairStats) — selected candidate pair and transport statistics.
5. [W3C — WebRTC Statistics API](https://www.w3.org/TR/webrtc-stats/) — candidate and transport stats definitions.
6. [PeerJS — Peer API](https://peerjs.com/client/api/peer) — registration, connection, signaling and configuration.
7. [PeerJS — DataConnection API](https://peerjs.com/client/api/data-connection) — send, receive, native DataChannel/PeerConnection references.
8. [PeerJS — PeerServer setup](https://peerjs.com/server/getting-started) — hosted and self-hosted signaling.
9. [Yjs — Document updates](https://docs.yjs.dev/api/document-updates) — update application, state vectors and synchronization.
10. [y-webrtc — official repository](https://github.com/yjs/y-webrtc) — provider, signaling, topology and same-browser behavior.
11. [Yjs — y-indexeddb](https://docs.yjs.dev/ecosystem/database-provider/y-indexeddb) — local persistence and lifecycle.
12. [MDN — IndexedDB API](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) — browser database and transactions.
13. [MDN — Storage quotas and eviction criteria](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria) — persistence, origin scope and storage limits.
14. [MDN — Web Crypto API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API) — browser cryptographic primitives and secure-context considerations.
15. [IETF RFC 8831 — WebRTC Data Channels](https://www.rfc-editor.org/rfc/rfc8831) — SCTP over DTLS and data channel protocol.
