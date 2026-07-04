# Archon — Weekly Task Files

One file per roadmap week (Phase 0–3). Each file is a self-contained execution plan a fresh engineer can pick up cold.

Every file follows the same structure:

1. **Tasks & Acceptance Criteria** — what to build, and the objective, testable bar for "done".
2. **Out of scope (this week)** — explicit boundaries so scope does not creep.
3. **Risk register**, using the four-quadrant model:
   - **Known knowns** — facts/requirements we rely on and have verified.
   - **Known unknowns** — questions we know are open; must be resolved (or explicitly deferred) this week.
   - **Unknown knowns** — tacit assumptions and "things the team knows but hasn't written down" that bite if left implicit. Surfaced here so they become explicit.
   - **Unknown unknowns** — by definition unlistable; instead each week names **probes** (spikes, red-team exercises, canaries, telemetry) designed to *surface* the unknown before it becomes an incident.
4. **Exit checklist** — the gate to close the week.

> Risk quadrants are cumulative context, not one-offs: an "unknown known" surfaced in Week 2 becomes a "known known" input to later weeks.

## Index

| Phase | Weeks | Files |
|---|---|---|
| 0 — Production-grade vertical | 1–4 | `week-01…week-04` |
| 1 — Hardening & depth | 5–10 | `week-05…week-10` |
| 2 — Enterprise | 11–18 | `week-11…week-18` |
| 3 — Platform | 19–26 | `week-19-20`, `week-21-22`, `week-23-24`, `week-25-26` |

Traceability: task IDs reference PRD requirements (`P0-*`, `P1-*`), security risks (`AR-*`), and ADRs where relevant.
