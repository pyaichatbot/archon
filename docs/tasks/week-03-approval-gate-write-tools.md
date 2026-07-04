# Week 3 — Approval Gate + Write Tools (Phase 0)

**Depends on:** Weeks 1–2
**Primary packages:** `@archon/approval`, `@archon/tool-router`, `@archon/audit`
**Deliverable:** `file_write`/`file_edit` (ring 2) exist; a `require_approval` decision pauses the run and shows a diff; approve→execute, reject→re-plan; approval logged with diff hash. **MVP baseline `v0.1.0` ships end of week.**

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W3-1 | `@archon/approval`: `ApprovalGate` CLI inline-diff mode; timeout→deny | Pending approval blocks the executor; default 30-min timeout resolves to deny; approver identity + timestamp recorded (P0-4). |
| W3-2 | `file_write` + `file_edit` (ring 2), workspace-scoped | Writes outside `/workspace` denied by policy before reaching the tool. |
| W3-3 | Diff-first UX: gate shows the exact diff, not the model's description | Approval screen renders unified diff; hash of shown diff == hash of applied diff (AR-09). |
| W3-4 | Approval scoped to the specific action, not the session | Approving one write does not pre-approve the next; each write re-gates. |
| W3-5 | Approval record (approver, action, diff hash, latency) logged | `archon audit events` shows approval linked to its policy decision. |
| W3-6 | `archon audit events` CLI | Lists events for a session in order with types. |

## 2. Out of scope (this week)
- Web/Slack approval (Phase 2); CLI inline only.
- Signing/hash-chain (Week 4) — records exist but are not yet tamper-evident.
- Cooling-period and manipulation-pattern fingerprinting (Phase 2 hardening of AR-09).

## 3. Risk register
### 3.1 Known knowns
- Write-class actions must gate by default (PRD P0-4); rings 2 = policy + approval.
- Diff-first (approve the action, not the description) is the anti-manipulation control (AR-09).

### 3.2 Known unknowns
- Diff rendering for binary files, very large files, and new-file vs edit cases.
- What "edit" atomicity means if the file changed on disk between plan and apply (TOCTOU).
- Whether a rejected action should return structured feedback to the agent to enable a better re-plan.

### 3.3 Unknown knowns (surface now)
- We assume the diff shown equals the diff applied — **must be enforced by hash equality**, or the whole approval story is theater.
- We assume approvers read diffs; large diffs invite rubber-stamping — note this as a UX debt for the cooling-period control later.
- We assume single approver; multi-approver / segregation-of-duties will be needed for regulated buyers — don't hard-code single-approver assumptions.

### 3.4 Unknown unknowns (probes)
- **Probe:** TOCTOU test — mutate the target file between approval and apply; the apply must detect the drift and re-gate, not blindly write.
- **Probe:** usability test the gate with a real developer on a 300-line diff to expose approval-fatigue behavior.
- **Probe:** attempt approval-replay (reuse an approval token for a different action) to confirm scoping holds.

## 4. Exit checklist
- [ ] `v0.1.0` tag: governed read+write with policy + approval + audit.
- [ ] Shown-diff hash == applied-diff hash (test).
- [ ] Timeout → deny; rejection → agent re-plans.
- [ ] Approvals are per-action, not per-session.
