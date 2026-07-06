import { ScopedCredentialBroker, type IntegrationTokenProvider } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import { ArchonHost, generateExtensionSigningKey, signExtensionManifest } from "../src/index.js";
import { FIRST_PARTY_EXTENSIONS } from "../src/extensions.js";

function fakeCredentialBroker(): ScopedCredentialBroker {
  const provider: IntegrationTokenProvider = {
    mint: (namespace, sessionId) => Promise.resolve({ value: `token-${namespace}-${sessionId}`, ttlSeconds: 300 })
  };
  return new ScopedCredentialBroker(provider);
}

/**
 * Every provider needs a `credentialBroker`; some also need a base URL,
 * webhook endpoint, or sender identity that has no safe default (mirrors
 * the "No sane default exists" comments on the underlying tool-router
 * options types). This mirrors what a real deployment's extension config
 * would supply per provider.
 */
function optionsFor(name: string, credentialBroker: ScopedCredentialBroker): Record<string, unknown> {
  switch (name) {
    case "jira":
    case "gitlab":
    case "confluence":
      return { credentialBroker, baseUrl: "https://acme.example.test" };
    case "mattermost":
    case "rocketchat":
    case "discord":
      return { credentialBroker, endpoint: "https://chat.acme.example.test" };
    case "pagerduty":
      return { credentialBroker, fromEmail: "oncall@acme.example.test" };
    default:
      return { credentialBroker };
  }
}

describe("First-party extensions (W19-4): 10+ signed, allowlisted, ring-capped extensions", () => {
  test("ships at least 10 first-party extensions", () => {
    expect(FIRST_PARTY_EXTENSIONS.length).toBeGreaterThanOrEqual(10);
  });

  test("every first-party extension loads as a signed, allowlisted extension and registers only ring>=2 (least-privilege) tools", async () => {
    const key = generateExtensionSigningKey("archon-releases");
    const broker = fakeCredentialBroker();

    for (const descriptor of FIRST_PARTY_EXTENSIONS) {
      const host = new ArchonHost({ policyEvaluator: { evaluate: () => ({ id: "pd", decision: "allow", matchedRuleId: undefined, reason: "allow", severity: "info", latencyMicros: 1 }) } });
      // Sign over the *actual* factory this extension will load — not a
      // placeholder string — so this test would catch a regression of the
      // "signed content is never what actually executes" bug (see
      // extension-registry-signing.test.ts). The factory's source text is
      // identical across calls regardless of the specific `options` closed
      // over (only captured values differ, not the printed source), so a
      // real release can sign once per extension version.
      const factory = descriptor.createFactory(optionsFor(descriptor.name, broker));
      const manifest = signExtensionManifest(
        { name: descriptor.name, publisher: "archon", version: "1.0.0", minAllowedRing: descriptor.minAllowedRing },
        factory.toString(),
        key
      );

      await host.loadExtension({
        manifest,
        trustedKeys: [key.publicKey],
        orgAllowlist: [`archon/${descriptor.name}`],
        factory
      });

      const session = host.createSession({ sessionId: `s-${descriptor.name}`, userId: "u1", workdir: "/tmp", auditEmitter: { emit: () => Promise.resolve() } });
      const tools = session.listTools();
      expect(tools.length, `${descriptor.name} should register at least one tool`).toBeGreaterThan(0);
      for (const tool of tools) {
        expect(tool.ring, `${descriptor.name}/${tool.name} ring`).toBeGreaterThanOrEqual(descriptor.minAllowedRing);
      }
    }
  });

  test("the extension list documents each of GitHub, Jira, Slack, GitLab, MS Teams, Mattermost, RocketChat, Discord, PagerDuty, Datadog, and Confluence", () => {
    const names = FIRST_PARTY_EXTENSIONS.map((entry) => entry.name).sort();
    expect(names).toEqual(
      [
        "confluence",
        "datadog",
        "discord",
        "github",
        "gitlab",
        "jira",
        "mattermost",
        "ms_teams",
        "pagerduty",
        "rocketchat",
        "slack"
      ].sort()
    );
  });
});
