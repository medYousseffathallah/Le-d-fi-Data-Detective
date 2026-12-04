# Musée des Réussites — Official Project Plan

**Event:** Nuit de l'Info 2026 · AXOPEN challenge, “Débranchez le serveur !”  
**Project:** Static museum of humanity’s successes (2006–2046) with a peer-to-peer “Mur des Souvenirs”  
**Status:** Working baseline for implementation; see [`progress.md`](progress.md) for verified progress.  
**Last consolidated:** 3 December 2026

This document is the team’s consolidated project plan and implementation reference. It brings together the project instructions, phase plan, architecture, quality criteria, and the detailed P2P implementation proposal. Where those sources conflict, the project constraints in `AGENTS.md` and the architecture in this document take precedence.

## 1. Product and goals

Build an accessible, French-first static museum presenting humanity’s successes from 2006 to 2046. Its collaborative feature, the “Mur des Souvenirs,” lets visitors share signed memories and chat through a serverless peer-to-peer network.

The museum is the primary experience. Visitors must be able to browse rooms and exhibits even when no peers are available or the network is offline. P2P features must not delay or degrade the museum.

### Product goals

- Deliver a complete, navigable museum with rooms, exhibit stories, credits, and accessible controls.
- Let visitors join a room and exchange memories and chat directly with peers.
- Apply writes locally first and persist shared state in browser IndexedDB.
- Be clear about what is decentralized, what infrastructure is used, and what limitations remain.

### Non-goals

- No application server, database, account provider, or paid service.
- No server-controlled backup, message forwarding, or storage of user content.
- No claim of guaranteed delivery, permanent availability, strong moderation, or unlimited room size.
- No use of unlicensed media, text, fonts, or third-party APIs that receive user content.

## 2. Binding technical and privacy rules

1. **Static hosting only.** The deployed museum is static. Signaling and STUN may support peer discovery; they must not carry or store application content. Any TURN use must be disclosed as encrypted transport relay infrastructure if introduced.
2. **User content stays peer-to-peer.** Memories, chat, presence, and shared Yjs updates never pass through a server controlled by the team. Public signaling/STUN services are for connection setup only. One exception, decided by the team: when a visitor clicks "Vérifier ce compteur", a pseudonymous presence snapshot (`recordId`, `participantHash`, `value`, `gallery`, relabelled per snapshot) may be sent to the Data Detective service. It is never automatic or periodic.
3. **One shared-state model.** Shared state is a Yjs CRDT persisted locally in IndexedDB. Writes apply locally before network synchronization.
4. **Authenticate records before display.** Every memory and chat message is signed. Verify signatures and validate size/schema before content reaches the UI; drop invalid records.
5. **Keep private keys on device.** Generate and store identity material locally. Never transmit or log private keys.
6. **Render safely.** Treat user-authored strings as text, never as HTML. Validate inputs and apply size and rate limits.
7. **Protect the museum experience.** Museum navigation, content, and accessibility outrank P2P polish. P2P initialization must be optional and failure-tolerant.
8. **Report evidence honestly.** A planned item is not a completed item. Do not claim measured performance, security, interoperability, or deployment until verified and recorded.

## 3. Technology and system design

### Required stack

- Svelte and TypeScript for the static website.
- Yjs for shared CRDT state.
- Trystero for peer discovery and WebRTC transport.
- `y-indexeddb` for local Yjs persistence.
- Web Crypto for local key generation and signing/verification.
- Vite, pnpm, ESLint, Vitest, and Playwright as configured by the project.

The detailed proposal in `P2P_IMPLEMENTATION_PLAN.md` explored a PeerJS-first design and made Yjs conditional. That proposal is **not the selected implementation**: it conflicts with the binding project architecture above. Do not add PeerJS or a second CRDT/transport stack unless the project’s binding instructions are deliberately revised by the team.

### Boundaries

| Area                             | Owns                                                                                     | Must not do                                                          |
| -------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `src/museum/`                    | Room and exhibit data, museum domain content                                             | Import P2P modules                                                   |
| `src/p2p/`                       | Yjs, persistence, transport, identity, signing, validation, presence, fading, moderation | Import UI components or render content                               |
| `src/routes/`, `src/components/` | User interface and integration between museum and P2P                                    | Implement transport or trust logic                                   |
| Static host                      | Deliver built HTML, CSS, JS, and media                                                   | Receive, forward, or persist collaborative content                   |
| Signaling/STUN                   | Help peers discover and establish connections                                            | Act as a shared-state source or content relay controlled by the team |

### Shared-state flow

```mermaid
flowchart LR
  UI[UI action] --> Local[Local validation and signature]
  Local --> YDoc[Yjs document]
  YDoc --> IDB[(IndexedDB persistence)]
  YDoc <--> Trystero[Trystero peer transport]
  Trystero <--> Peers[Other browsers and Yjs replicas]
  Peers --> Verify[Signature and schema verification]
  Verify --> View[Filtered UI view model]
  Static[Static host] -. website assets only .-> UI
  Signal[Public signaling and STUN] -. peer discovery only .-> Trystero
```

Local user actions should update the local document immediately. Incoming replicated state must be checked before it is exposed through the view model. Because CRDT updates merge before application-level filtering, validation at the UI boundary does not undo malicious or invalid bytes already present in a local Y.Doc; the P2P layer must also constrain update/frame size, rate, and schema, and it must never treat unverified records as displayable.

### Data model and behavior

- Store memories in a Yjs map and chat entries in a Yjs array, or use an equivalent typed layout with documented migration/version rules.
- A memory includes a stable ID, room ID, text (maximum 280 characters), author public key, signature, creation time, and last-touched time.
- The signature covers canonicalized immutable fields, including ID, room ID, text, and creation time. Mutable restoration/freshness metadata must not be falsely presented as author-signed unless the protocol signs it.
- Chat messages are signed and bounded; the architecture baseline caps retained chat history at 500 entries.
- Define explicit schema, maximum encoded sizes, and per-key rate limits before accepting remote data.
- Presence is ephemeral and is not durable Yjs history. It uses its own signed Trystero room (`openPresence`); the local duplicate check is `checkSouls`, and the optional service check is `verifySouls`.
- Fading hides old memories without deleting them. A visitor can restore a memory by updating its freshness metadata; freshness calculations clamp negative ages to zero to tolerate clock skew.
- Moderation is best-effort and local (for example, mute/block). Explain that one visitor’s mute does not remove content for everyone.

### Room API and lifecycle

The P2P module should expose a small typed API around room joining, local actions, subscriptions, connection status, and teardown. Keep raw Yjs and transport objects inside `src/p2p/` unless a concrete integration need is documented. Room teardown must remove listeners, leave the Trystero room, and release persistence handles. Reconnection and late-join synchronization must be exercised with two independent browser contexts.

## 4. Museum quality requirements

### Content and interaction

- French is the default; provide English where planned content is available.
- Include a home page, room index, and 4–5 rooms. Initial room themes: Énergie, Santé, Espace, IA & éthique, and Océans.
- Exhibits use typed data with title, year, story, image, alt text, and credit. Alt text is required by the type.
- Include an `/about` page with image and content credits.
- Do not use placeholder lorem ipsum. Proofread French text.

### Accessibility

- All routes and controls work by keyboard, with visible focus and a skip link.
- Use semantic landmarks and labels; maintain WCAG AA text contrast and never convey meaning through color alone.
- Respect `prefers-reduced-motion`; provide a text-only mode for the wall.
- Make layouts mobile-first. The wall must remain usable with assistive technology.
- Target Lighthouse accessibility 95+ for the museum experience..

### Performance

- Prefer WebP/AVIF, useful dimensions, and lazy loading for non-critical images.
- Target Lighthouse Performance 90+ and Best Practices 95+.
- P2P connection attempts must not block initial museum rendering or navigation.

## 5. Phased roadmap and acceptance evidence

Phases overlap only where the team explicitly has parallel ownership. Finish a phase’s acceptance checks before treating the next phase as complete. Record actual results in [`progress.md`](progress.md).

| Phase                            | Scope                                                                                                                                                                                   | Acceptance evidence                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **0 · Setup (h0–1)**             | Scaffold Svelte + TypeScript, Vite, linting, formatting, Vitest, Playwright; publish a static hello page; check challenge registration deadline.                                        | Public URL loads; `pnpm test` runs.                                                                                                              |
| **1 · Museum shell (h1–5)**      | Home, room index, 4–5 rooms and typed exhibits; FR/EN, dark/light, keyboard navigation, credits page. No P2P integration yet.                                                           | Every room is keyboard-reachable; accessibility target checked; museum is usable independently of P2P.                                           |
| **2 · P2P core (h3–8)**          | `joinSalle(roomId)` lifecycle using Yjs + IndexedDB + Trystero; wall list/add/restore, presence, and room chat.                                                                         | Playwright opens two independent contexts in one room; a memory added in A appears in B within 5 seconds; A’s local memory remains after reload. |
| **3 · Trust and fading (h8–11)** | Local identity and signing; validation; fading UI and restore action; local mute/block and rate limiting; optional guided visit synchronization with an always-available leave control. | Tampered memory/chat is rejected by unit tests and not rendered; fading and restore behavior verified; mute works.                               |
| **4 · Hardening (h11–13)**       | Test across two real networks where possible; explain NAT/TURN limits; status UI for visitor count, peer search, and offline/local state; failure-tolerant signaling.                   | Museum remains usable offline; wall shows local data without peers; observed connection limitations are documented.                              |
| **5 · Docs and demo (h13–15)**   | README, architecture diagram, cost/LOC comparison, and two-minute `docs/demo.md`; capture acceptance evidence.                                                                          | Required docs are complete; demo script matches implemented behavior; unverified claims are removed.                                             |

Feature freeze is at hour 13. After the freeze, make fixes only. Time windows are planning estimates, not evidence that a phase is done.

## 6. Verification and release rules

### Required project commands

Run commands exactly as defined by the repository instructions:

```text
pnpm install
pnpm dev
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm test -- tests/unit/fading.test.ts
pnpm test:e2e
```

Before a commit: `pnpm typecheck && pnpm lint && pnpm test`. Before declaring a phase complete, also run `pnpm build`. Do not report a command as passed unless it was run and its result observed.

### Test focus

- Unit-test pure validation, signing, canonicalization, and fading logic.
- Check invalid signatures, malformed schema, oversized records, and rate-limit behavior.
- Exercise P2P in two independent browser contexts, including late join, local persistence after reload, disconnect/rejoin, and no-peer/offline behavior.
- Test keyboard operation and museum accessibility independently of network availability.
- For network claims, distinguish direct WebRTC paths from TURN-relayed paths and report the actual test setup. A transport smoke test alone does not prove the full feature or its privacy properties.

### Definition of done per feature

- Works in Chrome and Firefox (Safari if time allows).
- Keyboard accessible and properly labelled.
- Pure logic has unit tests; peer interactions have end-to-end coverage where practical.
- Relevant typecheck, lint, unit tests, build, and documentation updates are complete.
- Any known limitation or skipped verification is recorded in `progress.md`.

## 7. Deployment, privacy, and honest limitations

- Deploy only static build artifacts to an HTTPS static host.
- Inventory signaling, STUN, any TURN, static hosting, CDN, analytics, and error-reporting services in the README. Disable analytics/error reporting that could receive user content or secrets.
- No application data endpoint or cloud database is part of the selected design.
- Browser IndexedDB is local to the browser profile; it is not a guaranteed backup and may be cleared or evicted.
- Visitors may not find peers when signaling is unavailable, network policy blocks WebRTC, or NAT traversal fails. Existing peer connections may continue while new joins fail.
- TURN, if used, relays encrypted WebRTC packets and is not a direct network path. Do not claim a direct peer connection without evidence.
- Signatures establish that a record was signed by the associated key; they do not make its content truthful or prevent spam.
- Local moderation is not global moderation. Clock skew, peer churn, malicious clients, and limited browser storage remain real constraints.
- Do not put sensitive personal information in the demonstration.

## 8. README and jury evidence

The public README should include:

1. Project pitch and live URL.
2. Architecture diagram marking P2P and non-P2P components.
3. Why the site is statically hosted and what signaling/STUN/TURN do.
4. A credible cost and implementation-size comparison with a conventional REST/database/WebSocket approach; identify estimates as estimates.
5. How visitors retain control: no accounts, local data, and locally held identity keys.
6. Honest limits: moderation, persistence, peer trust, NAT/TURN, clock skew, and spam.
7. How to run, test, and deploy the project.

For the demo, show the museum first, then join one room in two independent browsers, add a signed memory, show it on the other browser, reload to demonstrate local persistence, and explain connection status and limitations. Do not substitute a generic chat disconnected from the project for the implemented wall.

## 9. Decision register and source precedence

| Topic          | Official decision                                                                             |
| -------------- | --------------------------------------------------------------------------------------------- |
| Website        | Static Svelte + TypeScript site; no application backend.                                      |
| Shared data    | Yjs CRDT persisted with IndexedDB; local-first writes.                                        |
| Peer transport | Trystero/WebRTC for peer discovery and exchange. No PeerJS in the selected baseline.          |
| Trust          | Every memory and chat message is signed and verified before display; private keys stay local. |
| Scope priority | Museum usability and accessibility before P2P refinements.                                    |
| Current phase  | Phase 0 according to `progress.md`; no implementation completion is asserted here.            |

If documents disagree, apply this order: **`AGENTS.md` binding constraints → this official consolidated plan → detailed implementation notes → progress log for actual status.** The progress log records what has happened; it does not alter architecture decisions. Update this document when the team intentionally changes an architectural decision, and update `progress.md` at the end of each work session with done, next, and known issues/trade-offs.

## 10. Original documents

This consolidated plan is informed by:

- [`AGENTS.md`](../AGENTS.md) — binding project constraints, commands, layout, conventions, and workflow.
- [`PLAN.md`](PLAN.md) — time-boxed phase roadmap and phase acceptance checks.
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — local-first Yjs, IndexedDB, Trystero, data model, and trust baseline.
- [`QUALITY.md`](QUALITY.md) — accessibility, performance, README, and definition-of-done requirements.
- [`P2P_IMPLEMENTATION_PLAN.md`](../P2P_IMPLEMENTATION_PLAN.md) — detailed P2P research, integration considerations, testing ideas, threat model, and demo guidance. Its PeerJS-first/optional-Yjs architecture is superseded for this project by the binding decisions above.
