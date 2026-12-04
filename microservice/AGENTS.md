# AGENTS.md: Musée des Réussites (Nuit de l'Info 2026)

Static web museum of humanity's successes (2006–2046) plus a serverless P2P
"Mur des Souvenirs" for the AXOPEN challenge. Svelte + TypeScript + Yjs + Trystero.
Details live in `docs/`. Read the file named in each section before touching that area.

## Non-negotiables
1. Static hosting only. No application server, database, auth provider, or paid service.
2. User content (memories, chat, presence) never passes through a server we control.
   Public signaling/STUN is for peer discovery only.
3. All shared state is a Yjs CRDT, persisted locally in IndexedDB. Writes apply locally first.
4. Every memory and chat message is signed. Verify before it reaches the UI; drop invalid ones.
5. User text is rendered as text, never `innerHTML`. Private keys never leave the device.
6. The museum (rooms, content, accessibility) outranks P2P polish. Never starve it.
7. If a task conflicts with this list, this list wins. Say so and stop.

## Commands (run exactly these)
- Install: `pnpm install`
- Dev: `pnpm dev`
- Build: `pnpm build`
- Typecheck: `pnpm typecheck`
- Lint: `pnpm lint`
- Unit tests: `pnpm test` (one file: `pnpm test -- tests/unit/fading.test.ts`)
- E2E (two browsers, one room): `pnpm test:e2e`
- Before every commit: `pnpm typecheck && pnpm lint && pnpm test`
- Before declaring a phase done: also `pnpm build`

## Layout
- `src/museum/`: rooms and exhibit data. No P2P imports.
- `src/p2p/`: sync, identity, signing, presence, fading, moderation. No UI imports.
- `src/routes/`, `src/components/`: the only place museum and p2p meet.
- `docs/`: PLAN.md (phases), ARCHITECTURE.md, QUALITY.md, progress.md.

## Conventions
- TypeScript strict. No `any` without a one-line reason.
- Logic in small pure functions with unit tests (fading, signing, validation).
- Side effects live in `src/p2p/`. Components stay presentational.
- Commits: `feat:`, `fix:`, `docs:`, `test:`, `chore:`; one logical change each.
- New dependency needs a one-line reason in the commit message.
- French content is proofread; no lorem ipsum; every image has alt text and a credit.

## Workflow
1. Read `docs/progress.md` and the current phase in `docs/PLAN.md`.
2. For changes touching more than 3 files, state a short plan first.
3. Work in small verified steps; run the relevant command after each.
4. Stuck for 15 minutes: simplify, use the fallback, note the trade-off in `docs/progress.md`.
5. End of session: update `docs/progress.md` (done, next, known issues).
6. Feature freeze at hour 13 of the night. Only fixes after that.

## Never
- Add a backend, send user content to a third-party API, log keys or message content.
- Use unlicensed images, fonts, or text.
- Switch frameworks or rewrite the stack mid-night.
- Edit `.env*` files or force-push.

## Agents and commands available
- Subagents in `.claude/agents/`: `p2p-engineer`, `museum-content`, `a11y-reviewer`, `e2e-tester`.
- Commands in `.claude/commands/`: `/phase-check`, `/demo-check`, `/readme-audit`.
