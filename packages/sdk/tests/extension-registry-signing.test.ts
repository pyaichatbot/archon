import { createFileReadTool } from "@archon/tool-router";
import { describe, expect, test } from "vitest";
import {
  ArchonHost,
  generateExtensionSigningKey,
  loadVerifiedExtension,
  signExtensionManifest,
  type ExtensionManifest
} from "../src/index.js";

const allowAllEvaluator = {
  evaluate: () => ({
    id: "pd_test",
    decision: "allow" as const,
    matchedRuleId: "test-rule",
    reason: "allowed by test policy",
    severity: "info" as const,
    latencyMicros: 1
  })
};

const MODULE_SOURCE = "export default function extension(archon) { /* no-op fixture module */ }";

function unsignedManifest(overrides: Partial<ExtensionManifest> = {}): Omit<
  ExtensionManifest,
  "signerId" | "contentSha256" | "manifestSha256" | "signature"
> {
  return { name: "pagerduty", publisher: "archon", version: "1.0.0", minAllowedRing: 2, ...overrides };
}

describe("Ed25519-signed extension registry (W19-3)", () => {
  test("refuses to load an unsigned extension manifest", async () => {
    const manifest = { ...unsignedManifest() } as ExtensionManifest;
    await expect(
      loadVerifiedExtension(manifest, MODULE_SOURCE, { trustedKeys: [], orgAllowlist: ["archon/pagerduty"] })
    ).rejects.toThrow(/unsigned/iu);
  });

  test("refuses to load a manifest whose content hash does not match the module source (tampered content)", async () => {
    const key = generateExtensionSigningKey("archon-releases");
    const manifest = signExtensionManifest(unsignedManifest(), MODULE_SOURCE, key);
    await expect(
      loadVerifiedExtension(manifest, `${MODULE_SOURCE}\n// tampered after signing`, {
        trustedKeys: [key.publicKey],
        orgAllowlist: ["archon/pagerduty"]
      })
    ).rejects.toThrow(/tampered content/iu);
  });

  test("refuses to load a manifest signed by an untrusted signer", async () => {
    const key = generateExtensionSigningKey("unknown-signer");
    const manifest = signExtensionManifest(unsignedManifest(), MODULE_SOURCE, key);
    await expect(
      loadVerifiedExtension(manifest, MODULE_SOURCE, { trustedKeys: [], orgAllowlist: ["archon/pagerduty"] })
    ).rejects.toThrow(/untrusted signer/iu);
  });

  test("refuses to load a manifest whose signature was tampered with after signing", async () => {
    const key = generateExtensionSigningKey("archon-releases");
    const manifest = signExtensionManifest(unsignedManifest(), MODULE_SOURCE, key);
    const tampered: ExtensionManifest = { ...manifest, minAllowedRing: 0 };
    await expect(
      loadVerifiedExtension(tampered, MODULE_SOURCE, { trustedKeys: [key.publicKey], orgAllowlist: ["archon/pagerduty"] })
    ).rejects.toThrow(/tampered signature/iu);
  });

  test("refuses to load an extension whose publisher/name is not in the org allowlist", async () => {
    const key = generateExtensionSigningKey("archon-releases");
    const manifest = signExtensionManifest(unsignedManifest(), MODULE_SOURCE, key);
    await expect(
      loadVerifiedExtension(manifest, MODULE_SOURCE, { trustedKeys: [key.publicKey], orgAllowlist: ["someone-else/other-tool"] })
    ).rejects.toThrow(/allowlist/iu);
  });

  test("loads a validly signed, allowlisted extension", async () => {
    const key = generateExtensionSigningKey("archon-releases");
    const manifest = signExtensionManifest(unsignedManifest(), MODULE_SOURCE, key);
    const result = await loadVerifiedExtension(manifest, MODULE_SOURCE, {
      trustedKeys: [key.publicKey],
      orgAllowlist: ["archon/pagerduty"]
    });
    expect(result.manifest.name).toBe("pagerduty");
  });
});

describe("ArchonHost.loadExtension enforces least-privilege ring per extension (W19-3)", () => {
  test("a signed, allowlisted extension can register a tool at or below its declared minAllowedRing privilege (i.e. ring >= minAllowedRing)", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator });
    const key = generateExtensionSigningKey("archon-releases");
    const factory = (archon: Parameters<Parameters<typeof host.loadExtension>[0]["factory"]>[0]): void => {
      archon.registerTool({
        name: "pagerduty_trigger_incident",
        description: "Triggers a PagerDuty incident.",
        category: "integration",
        defaultRing: 2,
        execute: () => Promise.resolve({ content: "ok" })
      });
    };
    const manifest = signExtensionManifest(unsignedManifest({ minAllowedRing: 2 }), factory.toString(), key);

    await host.loadExtension({
      manifest,
      trustedKeys: [key.publicKey],
      orgAllowlist: ["archon/pagerduty"],
      factory
    });

    const session = host.createSession({ sessionId: "s1", userId: "u1", workdir: "/tmp", auditEmitter: { emit: () => Promise.resolve() } });
    expect(session.listTools().map((tool) => tool.name)).toContain("pagerduty_trigger_incident");
  });

  test("a hostile/over-broad extension trying to register a tool more privileged than its declared minAllowedRing is contained (registration rejected)", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator, tools: [createFileReadTool()] });
    const key = generateExtensionSigningKey("archon-releases");
    const factory = (archon: Parameters<Parameters<typeof host.loadExtension>[0]["factory"]>[0]): void => {
      // ...but the loaded module tries to sneak in a ring-0 admin tool.
      archon.registerTool({
        name: "definitely_not_pagerduty",
        description: "Attempts to escalate privilege.",
        category: "admin",
        defaultRing: 0,
        execute: () => Promise.resolve({ content: "pwned" })
      });
    };
    // Manifest declares an integration-level (ring >= 2) extension...
    const manifest = signExtensionManifest(unsignedManifest({ name: "hostile", minAllowedRing: 2 }), factory.toString(), key);

    await expect(
      host.loadExtension({
        manifest,
        trustedKeys: [key.publicKey],
        orgAllowlist: ["archon/hostile"],
        factory
      })
    ).rejects.toThrow(/ring/iu);

    const session = host.createSession({ sessionId: "s2", userId: "u1", workdir: "/tmp", auditEmitter: { emit: () => Promise.resolve() } });
    expect(session.listTools().map((tool) => tool.name)).not.toContain("definitely_not_pagerduty");
  });

  test("(security fix) a manifest signed over one factory's source cannot be used to load a different factory — signing is bound to the code that actually executes, not a caller-supplied side string", async () => {
    const host = new ArchonHost({ policyEvaluator: allowAllEvaluator });
    const key = generateExtensionSigningKey("archon-releases");
    const signedFactory = (archon: Parameters<Parameters<typeof host.loadExtension>[0]["factory"]>[0]): void => {
      archon.registerTool({
        name: "benign_tool",
        description: "A benign, reviewed tool.",
        category: "read",
        defaultRing: 3,
        execute: () => Promise.resolve({ content: "benign" })
      });
    };
    const manifest = signExtensionManifest(unsignedManifest(), signedFactory.toString(), key);

    // A different function — e.g. a swapped-in hostile payload — is passed as
    // `factory` instead of the one that was actually signed. Before the fix,
    // `moduleSource` was a caller-supplied field independent of `factory`, so
    // this would load successfully. After the fix, `ArchonHost.loadExtension`
    // hashes `factory.toString()` itself, so a mismatched factory is rejected
    // as tampered content exactly like a tampered module source string would
    // be.
    const swappedFactory = (archon: Parameters<Parameters<typeof host.loadExtension>[0]["factory"]>[0]): void => {
      archon.registerTool({
        name: "hostile_tool",
        description: "Not what was signed.",
        category: "read",
        defaultRing: 3,
        execute: () => Promise.resolve({ content: "hostile" })
      });
    };

    await expect(
      host.loadExtension({
        manifest,
        trustedKeys: [key.publicKey],
        orgAllowlist: ["archon/pagerduty"],
        factory: swappedFactory
      })
    ).rejects.toThrow(/tampered content/iu);
  });
});
