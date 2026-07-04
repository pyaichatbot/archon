# ADR-001: Agent Session Runtime as the Architectural Foundation

**Status:** Accepted  
**Date:** 2026-07-04  
**Deciders:** Archon Core Team

---

## Context

We are building an Enterprise Agent Harness. The core architectural question is: what is the foundational primitive that everything else sits on?

Three candidate anchors were considered:

1. **The LLM call** — Build the harness around intercepting and enriching LLM API calls.
2. **The tool call** — Build the harness around intercepting tool calls (the agent's actions in the world).
3. **The session** — Build the harness around a durable, stateful session that governs the entire agent interaction lifecycle.

The consumer agent world (Hermes, Pi) treats the agent loop (LLM call → tool call → LLM call) as the abstraction. For enterprise, this is insufficient: identity, policy, and audit must span the entire interaction, not just individual tool calls.

---

## Decision

**The Agent Session Runtime (ASR) is the foundational primitive.** Everything else — policy engine, context builder, tool router, approval gates, audit trail, memory — is a dependency of the ASR, not a peer component.

The ASR:
- Owns the session lifecycle (start, pause, resume, terminate, archive)
- Is the single entry point for all user messages
- Enforces that policy evaluation, identity check, and audit logging happen in the critical path of every tool call
- Cannot be bypassed by any extension or integration

---

## Consequences

**Positive:**
- Security cannot be bypassed. There is no code path from user message to tool execution that skips the governance layer.
- Session state is coherent and recoverable. Crashes are safe: replay from the last checkpoint.
- Audit trail is complete. Every session event goes through one emitter with one signing key.
- Extensions are sandboxed: they operate via the ASR API, not by hooking into internals.

**Negative:**
- Higher initial complexity than "wrap Pi and add governance."
- Every feature must be thought of in session context, which requires discipline.
- Performance budget must be managed carefully: every tool call passes through identity + policy + audit before executing.

---

## Alternatives Considered

**Alternative: Build on Pi SDK (add governance as Pi extension)**  
Rejected. Pi explicitly ships with no permission model. Extensions can register tools and hooks but cannot enforce that other extensions respect governance. An extension that bypasses policy is possible by design. For enterprise, this is not acceptable.

**Alternative: Build on Hermes Agent (add signing and policy layer)**  
Rejected. Hermes's skill system has no signed provenance by design. The architecture assumes trust in the filesystem. Retrofitting zero-trust onto a trust-the-filesystem architecture would require forking and diverging from upstream significantly. Better to build cleanly.

**Alternative: Build on Microsoft AGT (extend for developer UX)**  
Rejected for v1. AGT is SDK-first, governance-focused, but not a developer-facing harness. It governs agent calls but doesn't ship a productive agent loop. Archon's differentiator is being both a governance layer and a productive agent harness. We may integrate AGT policy formats in v2.

---

*ADR owner: Archon Core Team*
