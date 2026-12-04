# PLAN: phased build (about 15 hours)

Rule: finish a phase's acceptance test before starting the next. Parallel work is
allowed only where marked. Log each phase in `docs/progress.md`.

## Phase 0: Setup (h0-1)
- Scaffold Vite + TS + Svelte, ESLint, Prettier, Vitest, Playwright.
- Cloudflare Pages deploy of a hello page.
- Check the AXOPEN challenge registration deadline on nuitdelinfo.com.
- Accept: public URL loads; `pnpm test` runs.

## Phase 1: Museum shell (h1-5)
- Home, room index, 4-5 rooms (Énergie, Santé, Espace, IA & éthique, Océans).
- Typed exhibit data (title, year, story, image, alt, credit). Alt is required by the type.
- FR/EN, dark/light, keyboard navigation, `/about` with all credits.
- Accept: every room reachable by keyboard; Lighthouse accessibility 95+; no P2P code yet.

## Phase 2: P2P core (h3-8, may overlap Phase 1 with a second dev)
- `joinSalle(roomId)`: Y.Doc + IndexedDB + Trystero action channel (see ARCHITECTURE.md).
- Wall UI (list, add, restore), presence cursors, room chat.
- Accept: e2e opens two contexts in one room; memory added in A shows in B within 5 s;
  reload A and it persists locally.

## Phase 3: Trust and fading (h8-11)
- Identity and signing; reject tampered records (unit tests).
- Fading math + UI, "restaurer" action, local mute/block, rate limit.
- Synchronized guided visit (leader broadcasts current exhibit; followers can leave anytime).
- Accept: tampered record dropped (test); fading visible; mute works.

## Phase 4: Hardening (h11-13)
- Test across two real networks. Document TURN limits.
- Status UI ("N visiteurs", "recherche de pairs", offline).
- Fallback signaling strategies if one relay is down.
- Accept: museum fully usable offline; wall shows local data.

## Phase 5: Docs and demo (h13-15)
- README per QUALITY.md, architecture diagram, cost/LOC comparison, `docs/demo.md` (2 min).
- Freeze features at h13.
