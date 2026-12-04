# AGENTS.md: P2P presence and soul-check library (Musée des Réussites)

Browser library used by the museum website (another repository). It provides the
serverless P2P Mur des Souvenirs, peer-to-peer presence ("Compteur d'âmes"), and
the Data Detective check of the presence count. TypeScript, Yjs, Trystero, Vite.
The visitor-facing UI lives in the website, not here. The idea sheet and the
owner's instructions outrank this file.

## Rules
1. Static hosting only. No application server, database, auth provider, or paid service in this library.
2. Memories, chat, and presence travel peer to peer. Public signaling/STUN is for peer discovery only.
   One exception, by the team's decision: when the visitor clicks "Vérifier ce compteur",
   `verifySouls` may send a pseudonymous snapshot to the Data Detective service.
   Never automatic, never periodic, never anything else.
3. All shared state is a Yjs CRDT, persisted locally in IndexedDB. Writes apply locally first.
4. Every memory, chat message, and presence announcement is signed. Verify before it reaches the UI; drop invalid ones.
5. User text is rendered as text, never `innerHTML`. Private keys never leave the device.
6. The snapshot sent to the service contains only `recordId`, `participantHash`, `value`, `gallery`,
   re-labelled per snapshot (`sess-a`, `p1`). Never keys, text, or transport ids.
7. The museum outranks P2P polish. Never starve it.

## Commands
- Install: `pnpm install`
- Dev diagnostic screen (`/?p2p-test`): `pnpm dev`
- Typecheck / lint / unit tests: `pnpm typecheck`, `pnpm lint`, `pnpm test`
- Build app: `pnpm build`. Build the library: `pnpm build:lib`. Tarball for the website: `pnpm pack`
- E2E: `pnpm test:e2e` (needs Playwright Chromium and public relays)
- Before every commit: `pnpm typecheck && pnpm lint && pnpm test`

## Layout (`src/p2p/`, public API in `index.ts`)
- `room.ts`, `wall.ts`: sync room and the wall API (`openWall`).
- `presence.ts`: `openPresence`, signed ephemeral announcements.
- `souls.ts`: snapshot, local duplicate check, replay helper.
- `detective.ts`: `verifySouls`, service call with 4 s timeout and local fallback.
- `decision.ts`: the visitor's decision, stored on the device.
- `identity.ts`, `signing.ts`, `canonical.ts`, `validation.ts`, `rate.ts`, `fading.ts`.
- `src/routes/`, `src/components/`: dev diagnostic only. The website has the real UI.

## Conventions
- TypeScript strict. No `any` without a one-line reason.
- Pure functions with unit tests; side effects stay in `src/p2p/`.
- Tests use the in-memory transport in `tests/helpers/loopback.ts`.
- Commits: `feat:`, `fix:`, `docs:`, `test:`, `chore:`; one logical change each.
- Update `README.md` (network inventory, limits) and `docs/progress.md` when behavior changes.
- Report only what was run. The service call and real WebRTC are not yet verified.

## Never
- Log keys or message content. Edit `.env*`. Force-push.
