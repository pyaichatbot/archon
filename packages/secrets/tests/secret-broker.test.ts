import { describe, expect, test } from "vitest";
import { InvalidSecretHandleError, SecretNotFoundError, StaticSecretBroker } from "../src/index.js";

const ctx = { sessionId: "sess_1" };

describe("StaticSecretBroker", () => {
  test("resolve() returns a handle descriptor without exposing the secret value", async () => {
    const broker = new StaticSecretBroker({ "secret://github/token": "ghp_super_secret" });

    const descriptor = await broker.resolve("secret://github/token", ctx);

    expect(descriptor.envVar).toBe("ARCHON_SECRET_GITHUB_TOKEN");
    expect(descriptor.ttlSeconds).toBeGreaterThan(0);
    expect(descriptor).not.toHaveProperty("value");
    expect(JSON.stringify(descriptor)).not.toContain("ghp_super_secret");
  });

  test("injectInto() writes the resolved value into the given env object only", async () => {
    const broker = new StaticSecretBroker({ "secret://github/token": "ghp_super_secret" });
    const env: Record<string, string> = {};

    const descriptor = await broker.injectInto("secret://github/token", ctx, env);

    expect(env[descriptor.envVar]).toBe("ghp_super_secret");
    expect(descriptor).not.toHaveProperty("value");
    expect(JSON.stringify(descriptor)).not.toContain("ghp_super_secret");
  });

  test("throws SecretNotFoundError for an unregistered handle", async () => {
    const broker = new StaticSecretBroker({});

    await expect(broker.resolve("secret://github/token", ctx)).rejects.toBeInstanceOf(SecretNotFoundError);
    await expect(broker.injectInto("secret://github/token", ctx, {})).rejects.toBeInstanceOf(SecretNotFoundError);
  });

  test("throws InvalidSecretHandleError for a malformed handle", async () => {
    const broker = new StaticSecretBroker({ "secret://github/token": "value" });

    await expect(broker.resolve("not-a-handle", ctx)).rejects.toBeInstanceOf(InvalidSecretHandleError);
    await expect(broker.resolve("secret://github", ctx)).rejects.toBeInstanceOf(InvalidSecretHandleError);
  });

  test("derives distinct env var names per namespace and key", async () => {
    const broker = new StaticSecretBroker({
      "secret://github/token": "a",
      "secret://slack/bot-token": "b"
    });

    const github = await broker.resolve("secret://github/token", ctx);
    const slack = await broker.resolve("secret://slack/bot-token", ctx);

    expect(github.envVar).toBe("ARCHON_SECRET_GITHUB_TOKEN");
    expect(slack.envVar).toBe("ARCHON_SECRET_SLACK_BOT_TOKEN");
  });
});
