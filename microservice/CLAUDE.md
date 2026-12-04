@AGENTS.md

## Claude Code specifics
- Use plan mode for Phase boundaries and any change touching `src/p2p/`.
- Delegate to subagents instead of loading everything in the main context:
  P2P work -> `p2p-engineer`, copy and rooms -> `museum-content`,
  audits -> `a11y-reviewer`, two-browser tests -> `e2e-tester`.
- Run `/phase-check` at the end of every phase and `/demo-check` before the freeze.
- Keep this file and AGENTS.md short. Put detail in `docs/` and link it.
- Do not read or print `.env*`.
