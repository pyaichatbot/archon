# Week 16 DR Runbook

Targets:

- RPO <= 5 minutes using PostgreSQL PITR/WAL archiving.
- RTO <= 30 minutes using managed database restore or warm standby promotion.
- The transparency log is replicated separately from the audit store.

Restore drill:

1. Restore PostgreSQL to a clean cluster at the selected PITR timestamp.
2. Restore Redis from signed policy source of truth instead of treating cache as source data.
3. Restore or reconnect the replicated transparency log.
4. Run `archon audit verify --session <session>` for restored sessions and confirm signatures and hash chains verify.
5. Kill one runtime replica during a pending approval and confirm the approval is visible through another replica because state is in Postgres/git, not pod memory.

Signing keys:

- Production deployments reference signing keys through KMS or sealed secret material.
- Do not store a plain base64 signing key in Helm values.
