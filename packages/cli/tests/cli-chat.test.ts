import { Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { renderLaunchIntro, runCli } from "../src/index.js";

function writableChunks(): { output: Writable; chunks: string[] } {
  const chunks: string[] = [];
  const output = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    }
  });
  return { output, chunks };
}

describe("archon chat CLI", () => {
  it("renders a color-coded launch intro when color is enabled", () => {
    const intro = renderLaunchIntro({ color: true });

    expect(intro).toContain("\u001B[");
    expect(intro).toContain("ARCHON");
    expect(intro).toContain("governed agent runtime");
  });

  it("renders a plain launch intro when color is disabled", () => {
    const intro = renderLaunchIntro({ color: false });

    expect(intro).not.toContain("\u001B[");
    expect(intro).toContain("ARCHON");
  });

  it("refuses interactive chat in CI mode", async () => {
    const writes: string[] = [];

    const exitCode = await runCli(
      ["chat", "--gateway-endpoint", "https://llm.example.com", "--gateway-api-key", "real-key"],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      { env: { CI: "true" } }
    );

    expect(exitCode).toBe(2);
    expect(writes.join("\n")).toContain("disabled in CI/autonomous mode");
  });

  it("requires real gateway configuration for chat unless a test dependency is injected", async () => {
    const writes: string[] = [];

    const exitCode = await runCli(["chat"], {
      stdout: (line) => writes.push(line),
      stderr: (line) => writes.push(`ERR:${line}`)
    });

    expect(exitCode).toBe(2);
    expect(writes.join("\n")).toContain("--gateway-endpoint and --gateway-api-key are required");
  });

  it("runs an interactive chat loop in non-CI mode", async () => {
    const writes: string[] = [];
    const { output, chunks } = writableChunks();
    const input = Readable.from(["hello\n/exit\n"]);

    const exitCode = await runCli(
      ["chat", "--gateway-endpoint", "https://llm.example.com", "--gateway-api-key", "real-key", "--model", "test-model"],
      { stdout: (line) => writes.push(line), stderr: (line) => writes.push(`ERR:${line}`) },
      {
        stdin: input,
        stdout: output,
        env: { FORCE_COLOR: "1" },
        chatComplete: async (messages) => {
          await Promise.resolve();
          return `reply:${messages.at(-1)?.content ?? ""}`;
        }
      }
    );

    expect(exitCode).toBe(0);
    expect(writes.join("\n")).toContain("ARCHON");
    expect(writes.join("\n")).toContain("reply:hello");
    expect(chunks.join("")).toContain("archon>");
  });
});
