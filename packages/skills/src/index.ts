import { createHash, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { load as loadYaml, dump as dumpYaml } from "js-yaml";
import type { AuditAppendInput, AuditEmitter } from "@archon/core";

export interface SkillSigningKey {
  signerId: string;
  privateKeyPem: string;
  publicKey: SkillTrustedKey;
}

export interface SkillTrustedKey {
  signerId: string;
  publicKeyPem: string;
}

export interface SkillProvenanceInput {
  originSessionId: string;
  userId: string;
  createdAt: string;
}

export interface SkillManifest {
  id: string;
  version: string;
  status: string;
  capabilities: string[];
  signerId?: string;
  contentSha256?: string;
  manifestSha256?: string;
  signature?: string;
}

export interface RevocationList {
  revokedSkillIds: string[];
  fetchedAt: Date;
  maxStalenessMs: number;
}

export type SkillAuditSink = Pick<AuditEmitter, "emit">;

export interface LoadSkillOptions {
  trustedKeys: SkillTrustedKey[];
  approvedSkillIds: string[];
  revocationList: RevocationList;
  now?: () => Date;
  audit?: SkillAuditSink;
}

export interface LoadedSkill {
  manifest: SkillManifest;
  body: string;
}

interface GovernanceState {
  approvedSkillIds: string[];
  revokedSkillIds: string[];
  updatedAt: string;
}

export function generateSkillSigningKey(signerId: string): SkillSigningKey {
  const pair = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" }
  });
  return {
    signerId,
    privateKeyPem: pair.privateKey,
    publicKey: { signerId, publicKeyPem: pair.publicKey }
  };
}

export function signSkillContent(
  source: string,
  key: SkillSigningKey,
  provenance: SkillProvenanceInput
): string {
  const parsed = parseSkill(source);
  const baseManifest = {
    ...parsed.manifest,
    signer_id: key.signerId,
    provenance,
    content_sha256: sha256(parsed.body),
    manifest_sha256: sha256(canonicalize(parsed.manifest))
  };
  const signature = cryptoSign(null, Buffer.from(signingPayload(baseManifest), "utf8"), key.privateKeyPem).toString("base64");
  return renderSkill({ ...baseManifest, signature }, parsed.body);
}

export async function loadVerifiedSkill(source: string, options: LoadSkillOptions): Promise<LoadedSkill> {
  const reject = async (reason: string): Promise<never> => {
    await auditSkill(options.audit, "skill_rejected", reason);
    throw new Error(`Skill rejected: ${reason}`);
  };
  const parsed = parseSkill(source);
  const raw = parsed.rawManifest;
  if (typeof raw.signature !== "string" || typeof raw.signer_id !== "string") {
    return reject("unsigned skill");
  }
  const signature = raw.signature;
  const signerId = raw.signer_id;
  if (typeof raw.content_sha256 !== "string" || raw.content_sha256 !== sha256(parsed.body)) {
    return reject("tampered content");
  }
  const contentSha256 = raw.content_sha256;
  const unsigned = { ...raw };
  delete unsigned.signature;
  const trustedKey = options.trustedKeys.find((entry) => entry.signerId === signerId);
  if (!trustedKey) {
    return reject("untrusted signer");
  }
  const valid = cryptoVerify(
    null,
    Buffer.from(signingPayload(unsigned), "utf8"),
    trustedKey.publicKeyPem,
    Buffer.from(signature, "base64")
  );
  if (!valid) {
    return reject("tampered signature");
  }
  const now = options.now ? options.now() : new Date();
  if (now.getTime() - options.revocationList.fetchedAt.getTime() > options.revocationList.maxStalenessMs) {
    return reject("stale revocation list");
  }
  if (options.revocationList.revokedSkillIds.includes(parsed.manifest.id)) {
    return reject("revoked skill");
  }
  if (!options.approvedSkillIds.includes(parsed.manifest.id) || parsed.manifest.status !== "approved") {
    return reject("unapproved skill");
  }
  await auditSkill(options.audit, "skill_loaded", "verified");
  return {
    manifest: {
      ...parsed.manifest,
      signerId,
      contentSha256,
      signature,
      ...(typeof raw.manifest_sha256 === "string" ? { manifestSha256: raw.manifest_sha256 } : {})
    },
    body: parsed.body
  };
}

export async function loadVerifiedSkillFromStore(
  source: string,
  options: Omit<LoadSkillOptions, "approvedSkillIds" | "revocationList"> & {
    store: JsonSkillGovernanceStore;
    maxRevocationStalenessMs: number;
  }
): Promise<LoadedSkill> {
  return await loadVerifiedSkill(source, {
    ...options,
    approvedSkillIds: await options.store.approvedSkillIds(),
    revocationList: await options.store.revocationList({ maxStalenessMs: options.maxRevocationStalenessMs })
  });
}

export function classifySkillForCuration(skill: {
  id: string;
  capabilities: string[];
}): { status: "approved" | "pending_human_review"; review: "auto" | "human"; reason: string } {
  const capabilityExpanding = skill.id.startsWith("admin/") || skill.id.startsWith("exec/") || skill.capabilities.some((capability) => capability.startsWith("admin/") || capability.startsWith("exec/"));
  if (capabilityExpanding) {
    return { status: "pending_human_review", review: "human", reason: "Capability-expanding skills require curator review." };
  }
  return { status: "approved", review: "auto", reason: "Low-risk coding skill matched auto-approval policy." };
}

export async function approveSkill(
  skillId: string,
  options: { actorRole: string; actorId: string; approvals: Set<string>; audit?: SkillAuditSink }
): Promise<void> {
  requireCurator(options.actorRole);
  options.approvals.add(skillId);
  await auditSkill(options.audit, "skill_loaded", "approved", options.actorId, skillId);
}

export async function revokeSkill(
  skillId: string,
  options: { actorRole: string; actorId: string; revocations: Set<string>; audit?: SkillAuditSink }
): Promise<void> {
  requireCurator(options.actorRole);
  options.revocations.add(skillId);
  await auditSkill(options.audit, "skill_rejected", "revoked", options.actorId, skillId);
}

export class JsonSkillGovernanceStore {
  private constructor(
    private readonly path: string,
    private state: GovernanceState
  ) {}

  public static async open(path: string): Promise<JsonSkillGovernanceStore> {
    await mkdir(dirname(path), { recursive: true });
    try {
      const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
      if (isGovernanceState(parsed)) {
        return new JsonSkillGovernanceStore(path, parsed);
      }
    } catch {
      // Missing or unreadable local state starts empty and fail-closed loaders
      // still require explicit approval lists from this store.
    }
    const state: GovernanceState = { approvedSkillIds: [], revokedSkillIds: [], updatedAt: new Date().toISOString() };
    const store = new JsonSkillGovernanceStore(path, state);
    await store.persist();
    return store;
  }

  public async approve(skillId: string, actorId: string): Promise<void> {
    void actorId;
    this.state.approvedSkillIds = sortedUnion(this.state.approvedSkillIds, skillId);
    this.state.revokedSkillIds = this.state.revokedSkillIds.filter((entry) => entry !== skillId);
    await this.persist();
  }

  public async revoke(skillId: string, actorId: string): Promise<void> {
    void actorId;
    this.state.revokedSkillIds = sortedUnion(this.state.revokedSkillIds, skillId);
    this.state.approvedSkillIds = this.state.approvedSkillIds.filter((entry) => entry !== skillId);
    await this.persist();
  }

  public approvedSkillIds(): Promise<string[]> {
    return Promise.resolve([...this.state.approvedSkillIds]);
  }

  public revocationList(options: { maxStalenessMs: number }): Promise<RevocationList> {
    return Promise.resolve({
      revokedSkillIds: [...this.state.revokedSkillIds],
      fetchedAt: new Date(this.state.updatedAt),
      maxStalenessMs: options.maxStalenessMs
    });
  }

  private async persist(): Promise<void> {
    this.state = { ...this.state, updatedAt: new Date().toISOString() };
    await writeFile(this.path, `${JSON.stringify(this.state, null, 2)}\n`, "utf8");
  }
}

function requireCurator(role: string): void {
  if (role !== "curator" && role !== "admin") {
    throw new Error("Only curator role can approve or revoke skills.");
  }
}

function sortedUnion(values: string[], value: string): string[] {
  return [...new Set([...values, value])].sort();
}

function isGovernanceState(value: unknown): value is GovernanceState {
  return (
    isRecord(value) &&
    Array.isArray(value.approvedSkillIds) &&
    value.approvedSkillIds.every((entry) => typeof entry === "string") &&
    Array.isArray(value.revokedSkillIds) &&
    value.revokedSkillIds.every((entry) => typeof entry === "string") &&
    typeof value.updatedAt === "string"
  );
}

function parseSkill(source: string): { rawManifest: Record<string, unknown>; manifest: SkillManifest; body: string } {
  const match = /^---\n(?<frontmatter>[\s\S]*?)\n---\n?(?<body>[\s\S]*)$/u.exec(source);
  if (!match?.groups) {
    throw new Error("Skill must start with YAML frontmatter.");
  }
  const frontmatter = match.groups.frontmatter ?? "";
  const rawManifest = loadYaml(frontmatter) as Record<string, unknown>;
  const id = typeof rawManifest.id === "string" ? rawManifest.id : "";
  const version =
    typeof rawManifest.version === "string"
      ? rawManifest.version
      : typeof rawManifest.version === "number"
        ? String(rawManifest.version)
        : "";
  const status = typeof rawManifest.status === "string" ? rawManifest.status : "";
  const capabilities = Array.isArray(rawManifest.capabilities)
    ? rawManifest.capabilities.filter((entry): entry is string => typeof entry === "string")
    : [];
  if (!id || !version || !status) {
    throw new Error("Skill manifest requires id, version, and status.");
  }
  return { rawManifest, manifest: { id, version, status, capabilities }, body: match.groups.body ?? "" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function renderSkill(manifest: Record<string, unknown>, body: string): string {
  return `---\n${dumpYaml(manifest)}---\n${body}`;
}

function signingPayload(manifest: Record<string, unknown>): string {
  return canonicalize(manifest);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalize(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(",")}}`;
}

async function auditSkill(
  audit: SkillAuditSink | undefined,
  eventType: Extract<AuditAppendInput["eventType"], "skill_loaded" | "skill_rejected">,
  reason: string,
  actorId = "system",
  skillId?: string
): Promise<void> {
  await audit?.emit({
    sessionId: "skill-provenance",
    eventType,
    actorId,
    payload: { reason, ...(skillId ? { skillId } : {}) },
    timestamp: new Date()
  });
}
