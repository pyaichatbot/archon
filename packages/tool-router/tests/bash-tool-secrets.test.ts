import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StaticSecretBroker } from "@archon/secrets";
import { describe, expect, test } from "vitest";
import { createBashTool } from "../src/index.js";

function context(workdir: string) {
  return {
    sessionId: "sess_bash_secrets",
    userId: "user-1",
    workdir,
    auditEmitter: {
      emit: () => Promise.resolve()
    }
  };
}

describe("createBashTool secret injection", () => {
  test("resolves secret:// handles into the child process env without mutating the real process env", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-secrets-"));
    const broker = new StaticSecretBroker({ "secret://github/token": "ghp_super_secret" });
    const tool = createBashTool({ secretBroker: broker });

    const result = await tool.execute(
      { command: 'echo "token=$ARCHON_SECRET_GITHUB_TOKEN"', secrets: ["secret://github/token"] },
      context(workdir)
    );

    expect(result.error).toBeUndefined();
    expect(result.content).toMatchObject({ stdout: "token=ghp_super_secret\n", exitCode: 0 });
    expect(process.env.ARCHON_SECRET_GITHUB_TOKEN).toBeUndefined();
  });

  test("fails clearly when secrets are requested but no broker is configured", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-secrets-"));
    const tool = createBashTool();

    const result = await tool.execute({ command: "echo hi", secrets: ["secret://github/token"] }, context(workdir));

    expect(result.error).toMatchObject({ code: "SECRET_BROKER_UNAVAILABLE" });
  });

  test("propagates a clear error for an unknown secret handle", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "archon-bash-secrets-"));
    const broker = new StaticSecretBroker({});
    const tool = createBashTool({ secretBroker: broker });

    const result = await tool.execute({ command: "echo hi", secrets: ["secret://github/token"] }, context(workdir));

    expect(result.error).toMatchObject({ code: "SECRET_NOT_FOUND" });
  });
});
