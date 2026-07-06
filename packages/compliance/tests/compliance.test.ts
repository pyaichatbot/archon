import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ed25519Signer, SQLiteAuditStore } from "@archon/audit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CryptoShreddingContentStore,
  PolicyVersionHistory,
  TransparencyLog,
  exportSiemEvents,
  generateComplianceReport,
  rotateSigningKeyWithCheckpoint,
  verifyKeyRotationCheckpoint,
  verifySiemExport
} from "../src/index.js";

describe("compliance module (W17)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "archon-compliance-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("generates reproducible HTML and PDF evidence reports with EU AI Act and AR/OWASP mappings", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    await auditStore.append({
      sessionId: "sess_compliance",
      eventType: "approval_granted",
      actorId: "approver-1",
      payload: { actionId: "act_1", diffHash: "a".repeat(64) },
      timestamp: new Date("2026-07-01T00:00:00.000Z")
    });

    const report = await generateComplianceReport({
      auditStore,
      from: new Date("2026-07-01T00:00:00.000Z"),
      to: new Date("2026-07-02T00:00:00.000Z"),
      generatedAt: new Date("2026-07-05T00:00:00.000Z")
    });

    expect(report.html).toContain("Compliance Evidence Report");
    expect(report.html).toContain("not an attestation");
    expect(report.html).toContain("as-of 2026-07-05");
    expect(report.html).toContain("Digital Omnibus");
    expect(report.html).toContain("Art. 13");
    expect(report.html).toContain("AR-09");
    expect(report.html).toContain("OWASP");
    expect(report.pdfBytes.subarray(0, 5).toString("utf8")).toBe("%PDF-");
  });

  it("exports SIEM events with hash-chain metadata that can be verified independently", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    await auditStore.append({
      sessionId: "sess_siem",
      eventType: "session_start",
      actorId: "user-1",
      payload: { workdir: dir },
      timestamp: new Date("2026-07-01T00:00:00.000Z")
    });
    const events = await auditStore.query({ sessionId: "sess_siem" });
    const event = events[0];
    expect(event).toBeDefined();
    if (!event) {
      throw new Error("expected audit event");
    }
    const publicKey = auditStore.resolvePublicKeyForExport(event.keyId);
    const exported = exportSiemEvents(events, "splunk", { publicKeys: { [event.keyId]: publicKey } });

    expect(exported[0]).toMatchObject({
      provider: "splunk",
      sessionId: "sess_siem",
      seq: 1,
      prevHash: "0".repeat(64),
      hash: event.hash,
      signature: event.signature
    });
    expect(verifySiemExport(exported)).toEqual({ ok: true, eventsVerified: 1, errors: [] });
    const exportedEvent = exported[0];
    expect(exportedEvent).toBeDefined();
    if (!exportedEvent) {
      throw new Error("expected one exported SIEM event");
    }
    const brokenResult = verifySiemExport([{ ...exportedEvent, seq: 3, prevHash: "broken" }]);
    expect(brokenResult.ok).toBe(false);
    expect(brokenResult.eventsVerified).toBe(1);
    expect(brokenResult.errors.some((error) => error.includes("Expected seq 1"))).toBe(true);
    expect(brokenResult.errors.some((error) => error.includes("Expected prevHash"))).toBe(true);

    const tamperedPayload = verifySiemExport([{ ...exportedEvent, payload: { workdir: "/tampered" } }]);
    expect(tamperedPayload.ok).toBe(false);
    expect(tamperedPayload.errors.some((error) => error.includes("Hash mismatch"))).toBe(true);
    expect(verifySiemExport([{ ...exportedEvent, publicKeyHex: undefined }]).ok).toBe(false);
  });

  it("preserves trace ids and verifies signatures when SIEM export includes public key material", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    const [event] = await Promise.all([
      auditStore.append({
        sessionId: "sess_siem_signed",
        eventType: "policy_decision",
        actorId: "agent-1",
        traceId: "trace-1",
        payload: { decision: { decision: "allow" } },
        timestamp: new Date("2026-07-01T00:00:00.000Z")
      })
    ]);
    const key = auditStore.resolvePublicKeyForExport(event.keyId);
    const exported = exportSiemEvents([event], "elastic", { publicKeys: { [event.keyId]: key } });

    expect(exported[0]?.traceId).toBe("trace-1");
    expect(verifySiemExport(exported)).toMatchObject({ ok: true, eventsVerified: 1 });
    const exportedEvent = exported[0];
    expect(exportedEvent).toBeDefined();
    if (!exportedEvent) {
      throw new Error("expected a signed SIEM event");
    }
    expect(verifySiemExport([{ ...exportedEvent, signature: "bad" }]).errors.some((error) => error.includes("Invalid signature"))).toBe(true);
  });

  it("crypto-shreds subject content while preserving stored ciphertext hashes for audit chains", () => {
    const store = new CryptoShreddingContentStore();
    const written = store.writeSubjectContent("subject-1", "plaintext PII");
    expect(store.readSubjectContent("subject-1", written.contentId)).toBe("plaintext PII");

    const erasure = store.eraseSubject("subject-1");

    expect(erasure.destroyedKey).toBe(true);
    expect(erasure.destroyedContentIds).toEqual([written.contentId]);
    expect(() => store.readSubjectContent("subject-1", written.contentId)).toThrow(/erased/i);
    expect(store.verifyCiphertextHash(written.contentId, written.ciphertextHash)).toBe(true);
  });

  it("records signed KEY_ROTATION checkpoints without invalidating historical verification", async () => {
    const auditStore = await SQLiteAuditStore.create(join(dir, "audit.db"));
    await auditStore.append({
      sessionId: "sess_rotation",
      eventType: "session_start",
      actorId: "user-1",
      payload: {},
      timestamp: new Date("2026-07-01T00:00:00.000Z")
    });

    const transparencyLog = new TransparencyLog();
    const nextSigner = Ed25519Signer.generate();
    const checkpoint = await rotateSigningKeyWithCheckpoint(auditStore, {
      sessionId: "sess_rotation",
      actorId: "security-admin",
      incomingKeyId: nextSigner.keyId,
      incomingPublicKey: nextSigner.publicKeyHex,
      revocationWindowStart: new Date("2026-07-01T00:00:00.000Z"),
      transparencyLogUrl: "https://transparency.example/log",
      transparencyLog,
      incomingSigner: nextSigner
    });

    expect(checkpoint.event.eventType).toBe("key_rotation");
    expect(checkpoint.transparencyLogEntry).toMatchObject({ eventHash: checkpoint.event.hash, incomingKeyId: nextSigner.keyId });
    expect(verifyKeyRotationCheckpoint(checkpoint.event, transparencyLog)).toEqual({ ok: true, errors: [] });
    expect(verifyKeyRotationCheckpoint({ ...checkpoint.event, hash: "bad" }, transparencyLog).ok).toBe(false);
    const notRotation = verifyKeyRotationCheckpoint({ ...checkpoint.event, eventType: "session_start", payload: { incomingKeyId: "wrong" } }, transparencyLog);
    expect(notRotation.errors).toEqual(
      expect.arrayContaining([
        "Event is not a KEY_ROTATION checkpoint.",
        "Transparency log incoming key does not match checkpoint payload."
      ])
    );
    const afterRotation = await auditStore.append({
      sessionId: "sess_rotation",
      eventType: "session_end",
      actorId: "user-1",
      payload: { status: "completed" },
      timestamp: new Date("2026-07-02T00:00:00.000Z")
    });
    expect(afterRotation.keyId).toBe(nextSigner.keyId);
    await expect(auditStore.verify("sess_rotation")).resolves.toMatchObject({ ok: true, eventsVerified: 3 });
  });

  it("answers which policy version was in force on a date", () => {
    const history = new PolicyVersionHistory([
      { policyVersion: "policy-2026-07-01", effectiveFrom: new Date("2026-07-01T00:00:00.000Z"), bundleHash: "a".repeat(64) },
      { policyVersion: "policy-2026-07-03", effectiveFrom: new Date("2026-07-03T00:00:00.000Z"), bundleHash: "b".repeat(64) }
    ]);

    expect(history.versionAt(new Date("2026-07-02T12:00:00.000Z"))?.policyVersion).toBe("policy-2026-07-01");
    expect(history.auditTrail()).toHaveLength(2);
  });
});
