# Week 13 — SSO + RBAC (Phase 2)

**Depends on:** Week 12
**Primary packages:** `@archon/identity`, `@archon/server`
**Deliverable:** OIDC/SSO (Okta/Entra), `archon login`, roles (developer/lead/readonly/curator/admin), role→policy mapping, token refresh.

## 1. Tasks & Acceptance Criteria

| ID | Task | Acceptance criteria |
|---|---|---|
| W13-1 | OIDC via `@fastify/oauth2`; `archon login` SSO redirect | Login yields a scoped session bound to the SSO identity (P1-4). |
| W13-2 | RBAC roles + role→policy mapping | A `readonly` user cannot trigger write/exec even if policy would otherwise allow (AR-03). |
| W13-3 | Role-based tool allowlist in policy | Tool visibility differs by role; enforced server-side. |
| W13-4 | Session token refresh + expiry | Expired token → re-auth; refresh does not widen scope. |
| W13-5 | Agent identity distinct from user identity in every audit record | Actions attributed to both user and agent (AR-03). |

## 2. Out of scope
- SCIM provisioning / group sync (later).
- Fine-grained ABAC beyond role→policy (Cedar optional, later).
- Delegated/service-account agents (Phase 3 consideration).

## 3. Risk register
### 3.1 Known knowns
- Per-session identity binding prevents impersonation (AR-03).
- Agents have their own identity; both are logged.

### 3.2 Known unknowns
- Mapping IdP groups → Archon roles across Okta/Entra differences.
- Token lifetime vs long-running sessions (refresh mid-session).
- Where role→policy resolution happens (login vs per-request) for revocation freshness.

### 3.3 Unknown knowns (surface now)
- We assume SSO = authorization; SSO only authenticates — authorization is still policy/RBAC, don't conflate.
- We assume tokens are short-lived; a leaked long-lived refresh token is a full compromise — bind refresh to device/mTLS.
- We assume role changes take effect immediately; cached role→policy can lag — define max staleness for de-provisioning.

### 3.4 Unknown unknowns (probes)
- **Probe:** de-provision a user mid-session and measure how long their access persists.
- **Probe:** token-theft simulation — replay a stolen token from another host/network.
- **Probe:** privilege-escalation attempt via role/scope confusion between IdP claims and Archon roles.

## 4. Exit checklist
- [ ] `readonly` cannot write/exec (test).
- [ ] De-provisioning revokes access within the documented window.
- [ ] User + agent identity in every audit record.
