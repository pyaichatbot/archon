import { verifyEd25519 } from "@archon/audit";

/**
 * Trust levels a server can declare (W14-2/W14-3). `untrusted` always fails
 * `verifyServerTrust` — it exists as an explicit, auditable declaration
 * rather than an implicit default, so a misconfigured server config reads as
 * "intentionally untrusted" rather than "someone forgot a field."
 */
export type McpServerDeclaredTrust = "org_signed" | "allowlisted" | "untrusted";

/** The two trust levels a connection can actually be established under. */
export type McpTrustLevel = "org_signed" | "allowlisted";

export interface McpServerConfig {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  url?: string;
  trust: McpServerDeclaredTrust;
  toolAllowlist?: string[];
  /** Org's Ed25519 public key (hex), required when trust === "org_signed". */
  publicKeyHex?: string;
  /** Ed25519 signature (hex) over `canonicalServerPayload(config)`, required when trust === "org_signed". */
  signatureHex?: string;
}

export interface McpTrustOptions {
  /** Server names permitted when trust === "allowlisted". */
  allowlist?: readonly string[];
}

export interface McpTrustResult {
  trusted: boolean;
  reason: string;
}

/** Deterministic payload an org signs over — excludes trust/allowlist/keys so the signature only vouches for identity+launch config. */
export function canonicalServerPayload(config: Pick<McpServerConfig, "name" | "transport" | "command" | "url">): string {
  return JSON.stringify({
    name: config.name,
    transport: config.transport,
    command: config.command ?? null,
    url: config.url ?? null
  });
}

function toHex(value: string): string {
  return Buffer.from(value, "utf8").toString("hex");
}

/**
 * Default-deny trust bootstrap for MCP servers (W14-2/W14-3): a server is
 * only ever connectable if it is `org_signed` (Ed25519 signature over its
 * canonical config, verified against a known org public key) or
 * `allowlisted` (name present in a caller-supplied allowlist). Anything
 * else — including a declared `trust: "untrusted"`, a missing signature, or
 * an allowlisted-but-unlisted name — is rejected. There is no code path that
 * connects a server this function has not blessed.
 */
export function verifyServerTrust(config: McpServerConfig, options: McpTrustOptions = {}): McpTrustResult {
  if (config.trust === "org_signed") {
    if (!config.publicKeyHex || !config.signatureHex) {
      return { trusted: false, reason: "org_signed server is missing a publicKeyHex or signatureHex" };
    }
    const verified = verifyEd25519(config.publicKeyHex, toHex(canonicalServerPayload(config)), config.signatureHex);
    return verified
      ? { trusted: true, reason: "org Ed25519 signature verified" }
      : { trusted: false, reason: "org Ed25519 signature is invalid or the config was tampered with" };
  }
  if (config.trust === "allowlisted") {
    const allowlist = options.allowlist ?? [];
    return allowlist.includes(config.name)
      ? { trusted: true, reason: "server name present on the policy allowlist" }
      : { trusted: false, reason: `server '${config.name}' is not present on the policy allowlist` };
  }
  return { trusted: false, reason: "untrusted server rejected by default (fail-closed)" };
}
