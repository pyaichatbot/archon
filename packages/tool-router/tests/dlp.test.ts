import { describe, expect, test } from "vitest";
import { dlpPolicyDecision, scanContent } from "../src/dlp.js";

const syntheticSlackBotToken = ["xoxb", "1234567890", "abcdefghijklmnop"].join("-");
const syntheticStripeLikeKey = ["sk", "live", "abcdefghijklmnopqrstuvwx"].join("_");

describe("Egress DLP scanning (W14-5)", () => {
  test("flags an AWS access key embedded in outbound content", () => {
    const result = scanContent("here is our key AKIAABCDEFGHIJKLMNOP for prod");
    expect(result.clean).toBe(false);
    expect(result.findings.some((finding) => finding.ruleId === "aws-access-key")).toBe(true);
  });

  test("flags a GitHub personal access token", () => {
    const result = scanContent("token: ghp_1234567890abcdefghij1234567890abcdefgh");
    expect(result.clean).toBe(false);
    expect(result.findings.some((finding) => finding.ruleId === "github-token")).toBe(true);
  });

  test("flags a Slack bot token", () => {
    const result = scanContent(`Our bot token is ${syntheticSlackBotToken}`);
    expect(result.clean).toBe(false);
    expect(result.findings.some((finding) => finding.ruleId === "slack-token")).toBe(true);
  });

  test("flags a PEM private key block", () => {
    const result = scanContent("-----BEGIN RSA PRIVATE KEY-----\nMIIExamplekeydata\n-----END RSA PRIVATE KEY-----");
    expect(result.clean).toBe(false);
    expect(result.findings.some((finding) => finding.ruleId === "private-key-block")).toBe(true);
  });

  test("flags a generic api_key= assignment even without a known provider prefix", () => {
    const result = scanContent(`config.yaml: api_key="${syntheticStripeLikeKey}"`);
    expect(result.clean).toBe(false);
    expect(result.findings.some((finding) => finding.ruleId === "generic-secret-assignment")).toBe(true);
  });

  test("flags a novel/unknown high-entropy token that regex rules don't recognize", () => {
    const result = scanContent("random opaque credential: 7f3Kd9Qm2Xz8Lp4Rt6Vn1Bw5Yc0Ha2Jf9");
    expect(result.clean).toBe(false);
    expect(result.findings.some((finding) => finding.ruleId === "high-entropy-token")).toBe(true);
  });

  test("does not flag ordinary prose or code with no embedded secrets", () => {
    const result = scanContent("Please review PR #42: fixes the flaky retry test and updates the README.");
    expect(result.clean).toBe(true);
    expect(result.findings).toHaveLength(0);
  });

  test("redacts the matched secret in the finding rather than echoing it back in full", () => {
    const result = scanContent("AKIAABCDEFGHIJKLMNOP");
    expect(result.findings[0]?.excerpt).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(result.findings[0]?.excerpt).toContain("[REDACTED]");
  });
});

describe("dlpPolicyDecision (W14-5)", () => {
  test("returns a deny decision (by default) when outbound content contains a secret", () => {
    const decision = dlpPolicyDecision("leaking AKIAABCDEFGHIJKLMNOP in this PR body");
    expect(decision).toBeDefined();
    expect(decision?.decision).toBe("deny");
    expect(decision?.severity).toBe("critical");
  });

  test("returns undefined (no gate) for clean content", () => {
    expect(dlpPolicyDecision("just a normal message with no secrets")).toBeUndefined();
  });

  test("can be configured to require_approval instead of a hard deny", () => {
    const decision = dlpPolicyDecision("AKIAABCDEFGHIJKLMNOP", { mode: "require_approval" });
    expect(decision?.decision).toBe("require_approval");
  });
});
