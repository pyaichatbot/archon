import { createHash, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import type { ExecutionRing } from "@archon/core";

/**
 * Ed25519-signed, allowlisted extension registry (W19-3). Deliberately
 * mirrors the skill-provenance signing pattern in `@archon/skills`
 * (unsigned -> reject, tampered content -> reject, untrusted signer ->
 * reject, tampered signature -> reject) so the two "signed artifact loaded
 * into a governed runtime" flows in this codebase behave identically and are
 * reviewed the same way. Extensions add one more check skills don't need:
 * an org allowlist keyed by `publisher/name`, since extensions are
 * distributed via npm rather than curated in-repo.
 */
export interface ExtensionManifest {
  name: string;
  publisher: string;
  version: string;
  /**
   * Least-privilege ring cap (W19-3 "unknown known": a signed extension with
   * over-broad tools is still dangerous). Every tool the extension registers
   * must declare `defaultRing >= minAllowedRing` — remember ring 0 is the
   * *most* privileged and ring 3 the *least* (TECH-SPEC §2.2), so this is a
   * floor on ring number, i.e. a ceiling on privilege.
   */
  minAllowedRing: ExecutionRing;
  signerId?: string;
  contentSha256?: string;
  manifestSha256?: string;
  signature?: string;
}

export interface ExtensionTrustedKey {
  signerId: string;
  publicKeyPem: string;
}

export interface ExtensionSigningKey {
  signerId: string;
  privateKeyPem: string;
  publicKey: ExtensionTrustedKey;
}

export function generateExtensionSigningKey(signerId: string): ExtensionSigningKey {
  const pair = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" }
  });
  return { signerId, privateKeyPem: pair.privateKey, publicKey: { signerId, publicKeyPem: pair.publicKey } };
}

export function signExtensionManifest(
  manifest: Omit<ExtensionManifest, "signerId" | "contentSha256" | "manifestSha256" | "signature">,
  moduleSource: string,
  key: ExtensionSigningKey
): ExtensionManifest {
  const base = { ...manifest, signerId: key.signerId, contentSha256: sha256(moduleSource) };
  const manifestSha256 = sha256(canonicalize(base));
  const withHash = { ...base, manifestSha256 };
  const signature = cryptoSign(null, Buffer.from(canonicalize(withHash), "utf8"), key.privateKeyPem).toString("base64");
  return { ...withHash, signature };
}

export interface LoadExtensionRegistryOptions {
  trustedKeys: readonly ExtensionTrustedKey[];
  /** Entries of the form `${publisher}/${name}`. */
  orgAllowlist: readonly string[];
  now?: () => Date;
}

export interface VerifiedExtension {
  manifest: ExtensionManifest;
}

export async function loadVerifiedExtension(
  manifest: ExtensionManifest,
  moduleSource: string,
  options: LoadExtensionRegistryOptions
): Promise<VerifiedExtension> {
  if (typeof manifest.signature !== "string" || typeof manifest.signerId !== "string") {
    return Promise.reject(new Error("Extension rejected: unsigned extension manifest."));
  }
  if (typeof manifest.contentSha256 !== "string" || manifest.contentSha256 !== sha256(moduleSource)) {
    return Promise.reject(new Error("Extension rejected: tampered content (module source does not match the signed content hash)."));
  }
  const trustedKey = options.trustedKeys.find((entry) => entry.signerId === manifest.signerId);
  if (!trustedKey) {
    return Promise.reject(new Error(`Extension rejected: untrusted signer '${manifest.signerId}'.`));
  }
  const { signature, ...unsigned } = manifest;
  const valid = cryptoVerify(null, Buffer.from(canonicalize(unsigned), "utf8"), trustedKey.publicKeyPem, Buffer.from(signature, "base64"));
  if (!valid) {
    return Promise.reject(new Error("Extension rejected: tampered signature."));
  }
  const allowlistKey = `${manifest.publisher}/${manifest.name}`;
  if (!options.orgAllowlist.includes(allowlistKey)) {
    return Promise.reject(new Error(`Extension rejected: '${allowlistKey}' is not in the org allowlist.`));
  }
  return Promise.resolve({ manifest });
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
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
