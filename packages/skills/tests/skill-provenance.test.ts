import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  approveSkill,
  classifySkillForCuration,
  generateSkillSigningKey,
  JsonSkillGovernanceStore,
  loadVerifiedSkillFromStore,
  loadVerifiedSkill,
  revokeSkill,
  signSkillContent,
  type SkillAuditSink
} from "../src/index.js";

const skillBody = `---
id: coding/typescript-review
version: 1.0.0
status: approved
capabilities:
  - coding/review
---
# TypeScript Review
`;

describe("skill provenance", () => {
  test("signs a skill over manifest and content hash with signer id", async () => {
    const key = generateSkillSigningKey("signer-1");
    const signed = signSkillContent(skillBody, key, {
      originSessionId: "sess_1",
      userId: "alice",
      createdAt: "2026-07-04T10:00:00.000Z"
    });

    expect(signed).toContain("signature:");
    expect(signed).toContain("signer_id: signer-1");

    const loaded = await loadVerifiedSkill(signed, {
      trustedKeys: [key.publicKey],
      approvedSkillIds: ["coding/typescript-review"],
      revocationList: { revokedSkillIds: [], fetchedAt: new Date(), maxStalenessMs: 86_400_000 }
    });
    expect(loaded.manifest).toMatchObject({ id: "coding/typescript-review", signerId: "signer-1" });
  });

  test("rejects unsigned, tampered, unapproved, revoked, and stale-revocation skills with audit events", async () => {
    const key = generateSkillSigningKey("signer-1");
    const signed = signSkillContent(skillBody, key, {
      originSessionId: "sess_1",
      userId: "alice",
      createdAt: "2026-07-04T10:00:00.000Z"
    });
    const audited: string[] = [];
    const audit: SkillAuditSink = {
      emit: (event) => {
        audited.push(`${event.eventType}:${String(event.payload.reason)}`);
        return Promise.resolve();
      }
    };

    await expect(
      loadVerifiedSkill(skillBody, {
        trustedKeys: [key.publicKey],
        approvedSkillIds: ["coding/typescript-review"],
        revocationList: { revokedSkillIds: [], fetchedAt: new Date(), maxStalenessMs: 86_400_000 },
        audit
      })
    ).rejects.toThrow(/unsigned/i);
    await expect(
      loadVerifiedSkill(signed.replace("TypeScript Review", "Tampered"), {
        trustedKeys: [key.publicKey],
        approvedSkillIds: ["coding/typescript-review"],
        revocationList: { revokedSkillIds: [], fetchedAt: new Date(), maxStalenessMs: 86_400_000 },
        audit
      })
    ).rejects.toThrow(/tampered/i);
    await expect(
      loadVerifiedSkill(signed, {
        trustedKeys: [key.publicKey],
        approvedSkillIds: [],
        revocationList: { revokedSkillIds: [], fetchedAt: new Date(), maxStalenessMs: 86_400_000 },
        audit
      })
    ).rejects.toThrow(/unapproved/i);
    await expect(
      loadVerifiedSkill(signed, {
        trustedKeys: [key.publicKey],
        approvedSkillIds: ["coding/typescript-review"],
        revocationList: { revokedSkillIds: ["coding/typescript-review"], fetchedAt: new Date(), maxStalenessMs: 86_400_000 },
        audit
      })
    ).rejects.toThrow(/revoked/i);
    await expect(
      loadVerifiedSkill(signed, {
        trustedKeys: [key.publicKey],
        approvedSkillIds: ["coding/typescript-review"],
        revocationList: { revokedSkillIds: [], fetchedAt: new Date("2026-07-01T00:00:00.000Z"), maxStalenessMs: 1 },
        now: () => new Date("2026-07-04T10:00:00.000Z"),
        audit
      })
    ).rejects.toThrow(/stale/i);

    expect(audited.every((entry) => entry.startsWith("skill_rejected:"))).toBe(true);
  });

  test("classifies curation risk and gates approve/revoke to curator role with audit", async () => {
    expect(classifySkillForCuration({ id: "coding/review", capabilities: ["coding/review"] })).toMatchObject({
      status: "approved",
      review: "auto"
    });
    expect(classifySkillForCuration({ id: "admin/policy", capabilities: ["admin/policy"] })).toMatchObject({
      status: "pending_human_review",
      review: "human"
    });

    const auditEvents: string[] = [];
    const audit: SkillAuditSink = {
      emit: (event) => {
        auditEvents.push(event.eventType);
        return Promise.resolve();
      }
    };
    const approvals = new Set<string>();
    await approveSkill("coding/review", { actorRole: "curator", actorId: "curator-1", approvals, audit });
    await revokeSkill("coding/review", { actorRole: "curator", actorId: "curator-1", revocations: new Set<string>(), audit });

    await expect(approveSkill("admin/policy", { actorRole: "developer", actorId: "dev-1", approvals, audit })).rejects.toThrow(
      /curator/
    );
    expect(approvals.has("coding/review")).toBe(true);
    expect(auditEvents).toEqual(["skill_loaded", "skill_rejected"]);
  });

  test("CLI-style signing output can be persisted and reloaded", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-skill-"));
    const skillPath = join(dir, "SKILL.md");
    const key = generateSkillSigningKey("signer-1");
    const signed = signSkillContent(skillBody, key, {
      originSessionId: "sess_1",
      userId: "alice",
      createdAt: "2026-07-04T10:00:00.000Z"
    });
    await writeFile(skillPath, signed, "utf8");

    await expect(readFile(skillPath, "utf8")).resolves.toContain("content_sha256");
  });

  test("persists local approvals and revocations for later session load checks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-skill-store-"));
    const store = await JsonSkillGovernanceStore.open(join(dir, "skills.json"));

    await store.approve("coding/typescript-review", "curator-1");
    await store.revoke("admin/policy", "curator-1");

    const reopened = await JsonSkillGovernanceStore.open(join(dir, "skills.json"));
    expect(await reopened.approvedSkillIds()).toEqual(["coding/typescript-review"]);
    await expect(reopened.revocationList({ maxStalenessMs: 1000 })).resolves.toMatchObject({
      revokedSkillIds: ["admin/policy"]
    });
  });

  test("loads session skills through persisted approvals and revocations", async () => {
    const dir = await mkdtemp(join(tmpdir(), "archon-skill-session-store-"));
    const key = generateSkillSigningKey("signer-1");
    const signed = signSkillContent(skillBody, key, {
      originSessionId: "sess_1",
      userId: "alice",
      createdAt: "2026-07-04T10:00:00.000Z"
    });
    const store = await JsonSkillGovernanceStore.open(join(dir, "skills.json"));
    await store.approve("coding/typescript-review", "curator-1");

    await expect(
      loadVerifiedSkillFromStore(signed, {
        trustedKeys: [key.publicKey],
        store,
        maxRevocationStalenessMs: 86_400_000
      })
    ).resolves.toMatchObject({ manifest: { id: "coding/typescript-review" } });

    await store.revoke("coding/typescript-review", "curator-1");
    await expect(
      loadVerifiedSkillFromStore(signed, {
        trustedKeys: [key.publicKey],
        store,
        maxRevocationStalenessMs: 86_400_000
      })
    ).rejects.toThrow(/revoked/i);
  });
});
