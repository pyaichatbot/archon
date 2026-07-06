import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuditEvent, AuditStore } from "@archon/core";
import { hashEvent, verifyEd25519 } from "@archon/audit";

export interface ComplianceReportOptions {
  auditStore: AuditStore;
  from: Date;
  to: Date;
  generatedAt?: Date;
}

export interface ComplianceReport {
  html: string;
  pdfBytes: Buffer;
}

const controls = [
  { article: "Art. 12", feature: "Signed audit trail", archon: "AR-06", owasp: "Logging and Monitoring" },
  { article: "Art. 13", feature: "Session replay and diff-first approval UI", archon: "AR-09", owasp: "Human-in-the-Loop / Trust Exploitation" },
  { article: "Art. 14", feature: "Approval gates and kill switch", archon: "AR-10", owasp: "Excessive Agency" },
  { article: "Art. 16", feature: "Evidence generation", archon: "AR-01", owasp: "Governance and Accountability" }
] as const;

export async function generateComplianceReport(options: ComplianceReportOptions): Promise<ComplianceReport> {
  const generatedAt = options.generatedAt ?? new Date();
  const events = (await options.auditStore.query({})).filter(
    (event) => event.timestamp.getTime() >= options.from.getTime() && event.timestamp.getTime() <= options.to.getTime()
  );
  const rows = controls
    .map(
      (control) =>
        `<tr><td>${escapeHtml(control.article)}</td><td>${escapeHtml(control.feature)}</td><td>${escapeHtml(control.archon)}</td><td>${escapeHtml(control.owasp)}</td></tr>`
    )
    .join("");
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Archon Compliance Evidence Report</title></head>
<body>
<h1>Compliance Evidence Report</h1>
<p>This report is evidence support, not an attestation or legal conclusion.</p>
<p>Generated as-of ${generatedAt.toISOString().slice(0, 10)}. EU AI Act Digital Omnibus dates are provisional until formally adopted and published.</p>
<p>Window: ${options.from.toISOString()} to ${options.to.toISOString()}</p>
<p>Evidence events: ${String(events.length)}</p>
<table><thead><tr><th>EU AI Act</th><th>Archon feature</th><th>Archon control</th><th>OWASP crosswalk</th></tr></thead><tbody>${rows}</tbody></table>
</body>
</html>`;
  return { html, pdfBytes: renderMinimalPdf(html) };
}

/**
 * Doc-vs-code drift check (W18-1 probe): docs/compliance/owasp-ar-crosswalk.md
 * makes a testable claim per Evidence line in the form:
 *   - Evidence: `<path/to/file.test.ts>` — "<substring of a test name>"
 * `parseCrosswalkEvidence` extracts those claims so `verifyCrosswalkEvidence`
 * can confirm each one resolves to a real file containing that test name,
 * rather than trusting that documentation and code stay in sync by hand.
 */
export interface CrosswalkEvidenceEntry {
  arId: string;
  file: string;
  testNameContains: string;
}

const EVIDENCE_LINE_PATTERN = /^-\s*Evidence:\s*`([^`]+)`\s*—\s*"([^"]*)"\s*$/u;
const AR_HEADING_PATTERN = /^#{1,4}\s*(AR-\d{2})\b/u;

export function parseCrosswalkEvidence(markdown: string): CrosswalkEvidenceEntry[] {
  const entries: CrosswalkEvidenceEntry[] = [];
  let currentArId = "";
  let insideFence = false;
  for (const rawLine of markdown.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      insideFence = !insideFence;
      continue;
    }
    if (insideFence) {
      continue;
    }
    const heading = AR_HEADING_PATTERN.exec(line);
    if (heading?.[1]) {
      currentArId = heading[1];
      continue;
    }
    const evidence = EVIDENCE_LINE_PATTERN.exec(line);
    if (evidence?.[1] !== undefined && evidence[2] !== undefined) {
      entries.push({ arId: currentArId, file: evidence[1], testNameContains: evidence[2] });
    }
  }
  return entries;
}

export interface VerifyCrosswalkEvidenceOptions {
  rootDir: string;
}

export interface VerifyCrosswalkEvidenceResult {
  ok: boolean;
  checked: number;
  errors: string[];
}

export async function verifyCrosswalkEvidence(
  markdown: string,
  options: VerifyCrosswalkEvidenceOptions
): Promise<VerifyCrosswalkEvidenceResult> {
  const entries = parseCrosswalkEvidence(markdown);
  const errors: string[] = [];
  for (const entry of entries) {
    let contents: string;
    try {
      contents = await readFile(join(options.rootDir, entry.file), "utf8");
    } catch {
      errors.push(`${entry.arId}: evidence file does not exist: ${entry.file}`);
      continue;
    }
    if (!contents.includes(entry.testNameContains)) {
      errors.push(`${entry.arId}: test name "${entry.testNameContains}" not found in ${entry.file}`);
    }
  }
  return { ok: errors.length === 0, checked: entries.length, errors };
}

export type SiemProvider = "splunk" | "sentinel" | "elastic";

export interface SiemEvent {
  provider: SiemProvider;
  sessionId: string;
  seq: number;
  eventType: string;
  actorId: string;
  traceId?: string;
  payload: Record<string, unknown>;
  prevHash: string;
  hash: string;
  keyId: string;
  alg: string;
  signature: string;
  timestamp: string;
  publicKeyHex?: string;
}

export function exportSiemEvents(
  events: readonly AuditEvent[],
  provider: SiemProvider,
  options: { publicKeys?: Record<string, string> } = {}
): SiemEvent[] {
  return events.map((event) => ({
    provider,
    sessionId: event.sessionId,
    seq: event.seq,
    eventType: event.eventType,
    actorId: event.actorId,
    ...(event.traceId ? { traceId: event.traceId } : {}),
    payload: event.payload,
    prevHash: event.prevHash,
    hash: event.hash,
    keyId: event.keyId,
    alg: event.alg,
    signature: event.signature,
    timestamp: event.timestamp.toISOString(),
    ...(options.publicKeys?.[event.keyId] ? { publicKeyHex: options.publicKeys[event.keyId] } : {})
  }));
}

export function verifySiemExport(events: readonly SiemEvent[]): { ok: boolean; eventsVerified: number; errors: string[] } {
  const errors: string[] = [];
  let previousHash = "0".repeat(64);
  let expectedSeq = 1;
  for (const event of events) {
    if (event.seq !== expectedSeq) {
      errors.push(`Expected seq ${String(expectedSeq)}, found ${String(event.seq)}`);
    }
    if (event.prevHash !== previousHash) {
      errors.push(`Expected prevHash ${previousHash}, found ${event.prevHash}`);
    }
    const recomputed = hashEvent({
      sessionId: event.sessionId,
      seq: event.seq,
      eventType: event.eventType,
      actorId: event.actorId,
      traceId: event.traceId ?? null,
      payload: event.payload,
      prevHash: event.prevHash,
      timestamp: event.timestamp
    });
    if (event.hash !== recomputed) {
      errors.push(`Hash mismatch at seq ${String(event.seq)}`);
    }
    if (!event.publicKeyHex) {
      errors.push(`Missing public key material at seq ${String(event.seq)}`);
    } else if (!verifyEd25519(event.publicKeyHex, event.hash, event.signature)) {
      errors.push(`Invalid signature at seq ${String(event.seq)}`);
    }
    previousHash = event.hash;
    expectedSeq += 1;
  }
  return { ok: errors.length === 0, eventsVerified: events.length, errors };
}

export interface TransparencyLogEntry {
  eventHash: string;
  incomingKeyId: string;
  incomingPublicKey: string;
  revocationWindowStart: string;
  transparencyLogUrl: string;
  inclusionHash: string;
}

export class TransparencyLog {
  private readonly entries = new Map<string, TransparencyLogEntry>();

  public append(entry: Omit<TransparencyLogEntry, "inclusionHash">): TransparencyLogEntry {
    const inclusionHash = createHash("sha256").update(JSON.stringify(entry)).digest("hex");
    const stored = { ...entry, inclusionHash };
    this.entries.set(entry.eventHash, stored);
    return stored;
  }

  public get(eventHash: string): TransparencyLogEntry | undefined {
    return this.entries.get(eventHash);
  }
}

interface StoredContent {
  subjectId: string;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
  ciphertextHash: string;
}

export class CryptoShreddingContentStore {
  private readonly keys = new Map<string, Buffer>();
  private readonly content = new Map<string, StoredContent>();
  private nextContentId = 1;

  public writeSubjectContent(subjectId: string, plaintext: string): { contentId: string; ciphertextHash: string } {
    const key = this.keys.get(subjectId) ?? randomBytes(32);
    this.keys.set(subjectId, key);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const contentId = `content_${String(this.nextContentId++)}`;
    const ciphertextHash = sha256(ciphertext);
    this.content.set(contentId, { subjectId, iv, tag, ciphertext, ciphertextHash });
    return { contentId, ciphertextHash };
  }

  public readSubjectContent(subjectId: string, contentId: string): string {
    const entry = this.content.get(contentId);
    const key = this.keys.get(subjectId);
    if (!entry || entry.subjectId !== subjectId || !key) {
      throw new Error("Subject content has been erased or is unavailable.");
    }
    const decipher = createDecipheriv("aes-256-gcm", key, entry.iv);
    decipher.setAuthTag(entry.tag);
    return Buffer.concat([decipher.update(entry.ciphertext), decipher.final()]).toString("utf8");
  }

  public eraseSubject(subjectId: string): { destroyedKey: boolean; destroyedContentIds: string[] } {
    const destroyedKey = this.keys.delete(subjectId);
    const destroyedContentIds = [...this.content.entries()]
      .filter(([, entry]) => entry.subjectId === subjectId)
      .map(([contentId]) => contentId);
    return { destroyedKey, destroyedContentIds };
  }

  public verifyCiphertextHash(contentId: string, expectedHash: string): boolean {
    const entry = this.content.get(contentId);
    return entry ? entry.ciphertextHash === expectedHash && sha256(entry.ciphertext) === expectedHash : false;
  }
}

export interface KeyRotationOptions {
  sessionId: string;
  actorId: string;
  incomingKeyId: string;
  incomingPublicKey: string;
  revocationWindowStart: Date;
  transparencyLogUrl: string;
  transparencyLog?: TransparencyLog;
  incomingSigner?: { keyId: string; publicKeyHex: string };
}

export async function rotateSigningKeyWithCheckpoint(auditStore: AuditStore, options: KeyRotationOptions): Promise<{
  event: AuditEvent;
  transparencyLogEntry: TransparencyLogEntry;
}> {
  const event = await auditStore.append({
    sessionId: options.sessionId,
    eventType: "key_rotation",
    actorId: options.actorId,
    payload: {
      type: "KEY_ROTATION",
      incomingKeyId: options.incomingKeyId,
      incomingPublicKey: options.incomingPublicKey,
      revocationWindowStart: options.revocationWindowStart.toISOString(),
      transparencyLogUrl: options.transparencyLogUrl
    },
    timestamp: new Date()
  });
  if (options.incomingSigner && "rotateSignerForExport" in auditStore) {
    await (auditStore as { rotateSignerForExport(nextSigner: unknown): void | Promise<void> }).rotateSignerForExport(options.incomingSigner);
  }
  const log = options.transparencyLog ?? new TransparencyLog();
  const transparencyLogEntry = log.append({
    eventHash: event.hash,
    incomingKeyId: options.incomingKeyId,
    incomingPublicKey: options.incomingPublicKey,
    revocationWindowStart: options.revocationWindowStart.toISOString(),
    transparencyLogUrl: options.transparencyLogUrl
  });
  return { event, transparencyLogEntry };
}

export function verifyKeyRotationCheckpoint(event: AuditEvent, transparencyLog: TransparencyLog): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const entry = transparencyLog.get(event.hash);
  if (!entry) {
    errors.push("KEY_ROTATION checkpoint is missing from the transparency log.");
  }
  if (event.eventType !== "key_rotation") {
    errors.push("Event is not a KEY_ROTATION checkpoint.");
  }
  if (entry && entry.incomingKeyId !== event.payload.incomingKeyId) {
    errors.push("Transparency log incoming key does not match checkpoint payload.");
  }
  return { ok: errors.length === 0, errors };
}

export interface PolicyVersionRecord {
  policyVersion: string;
  effectiveFrom: Date;
  bundleHash: string;
}

export class PolicyVersionHistory {
  private readonly records: PolicyVersionRecord[];

  public constructor(records: readonly PolicyVersionRecord[]) {
    this.records = [...records].sort((left, right) => left.effectiveFrom.getTime() - right.effectiveFrom.getTime());
  }

  public versionAt(date: Date): PolicyVersionRecord | undefined {
    return this.records.filter((record) => record.effectiveFrom.getTime() <= date.getTime()).at(-1);
  }

  public auditTrail(): PolicyVersionRecord[] {
    return [...this.records];
  }
}

function renderMinimalPdf(text: string): Buffer {
  const stripped = text.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim();
  return Buffer.from(`%PDF-1.4\n% Archon compliance evidence\n1 0 obj << /Type /Catalog >> endobj\n% ${stripped}\n%%EOF\n`, "utf8");
}

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
