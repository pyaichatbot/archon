# Week 15 — Web Approval UI (Phase 2)

**Depends on:** Weeks 12–14
**Primary packages:** `@archon/web`, `@archon/server`
**Deliverable:** Minimal Next.js approval interface — pending list, GitHub-style diff viewer, approve/reject in browser, session replay viewer.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W15-1 | Pending-approvals inbox (per approver, RBAC-scoped) | Approver sees only what their role permits. |
| W15-2 | GitHub-style diff viewer; approve/reject with reason | Diff shown == diff applied (hash equality) — same guarantee as CLI (AR-09). |
| W15-3 | Notification hooks (Slack/Teams webhook) → review link | Approver notified out-of-band; link deep-links to the request. |
| W15-4 | Web session replay viewer | Renders the signed chain read-only; no mutation path. |
| W15-5 | AuthN via SSO; all actions audited with approver identity | Browser approval == CLI approval in audit weight. |

## 2. Out of scope
- Full admin console (policy editor, dashboards) — later/Phase 3.
- Real-time collaborative review.
- Mobile-native app.

## 3. Risk register
### 3.1 Known knowns
- Diff-first, hash-verified approval must hold in the browser exactly as in CLI (AR-09).
- The UI is a governance surface, not just convenience — it must be as trustworthy as the CLI path.

### 3.2 Known unknowns
- Rendering very large/binary diffs safely in-browser.
- Notification reliability/dedup across Slack/Teams.
- Session/CSRF model for approve/reject POSTs.

### 3.3 Unknown knowns (surface now)
- We assume the browser shows the true diff; XSS or a spoofed render could deceive the approver — sanitize and verify hash client-and-server side.
- We assume approvers are on trusted devices; a compromised browser can auto-approve — consider step-up auth for sensitive actions.
- We assume webhooks are private; webhook URLs leak — sign payloads and don't put secrets in links.

### 3.4 Unknown unknowns (probes)
- **Probe:** XSS/CSRF pen-test of the approval flow (the highest-value target in the app).
- **Probe:** render adversarial diffs (huge, RTL/unicode, hidden whitespace) to expose deception vectors.
- **Probe:** clickjacking test on the approve button.

## 4. Exit checklist
- [ ] Web approval hash-verified == CLI (test).
- [ ] Approval flow passes XSS/CSRF/clickjacking review.
- [ ] Replay viewer is strictly read-only.
