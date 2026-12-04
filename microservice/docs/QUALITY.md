# QUALITY: accessibility, performance, README

## Accessibility (graded on the museum)
- Keyboard navigation, visible focus, skip link, landmarks.
- Alt text on every image, contrast AA, no color-only meaning.
- Respect `prefers-reduced-motion`; text-only mode for the wall.
- FR default, EN available; mobile first.

## Performance
- Images webp/avif, lazy-loaded. Lighthouse: Performance 90+, Accessibility 95+, Best Practices 95+.

## README must contain (jury reads this)
1. Pitch and live URL.
2. Architecture diagram, each component labeled P2P or not P2P.
3. Justification of static host, signaling relay (discovery only), STUN.
4. Savings vs a classic REST + DB + WebSocket build: estimated LOC and hosting cost.
5. How users gain power: no accounts, data on their device, exportable identity.
6. Honest limits: moderation, persistence, peer trust, TURN/NAT, clock skew, spam.
7. How to run, test, deploy.

## Definition of done (per feature)
- Works in Chrome and Firefox (Safari if time allows).
- Keyboard accessible and labelled.
- Unit tests for pure logic; e2e if two peers are involved.
- typecheck, lint, test, build all pass.
- Docs updated if behavior or architecture changed.
