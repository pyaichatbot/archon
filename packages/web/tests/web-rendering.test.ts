import { describe, expect, it } from "vitest";
import { renderApprovalDetailHtml, renderApprovalInboxHtml } from "../src/index.js";

describe("@archon/web approval rendering (W15)", () => {
  it("renders an approval inbox with deep links and no out-of-scope actions", () => {
    const html = renderApprovalInboxHtml([
      {
        actionId: "act_1",
        sessionId: "sess_1",
        toolName: "file_write",
        description: "Write file",
        diffHash: "a".repeat(64),
        requestedAt: new Date("2026-07-05T00:00:00.000Z")
      }
    ]);

    expect(html).toContain("/approvals/act_1");
    expect(html).toContain("file_write");
    expect(html).not.toContain("<script");
  });

  it("escapes adversarial diff HTML and binds approve/reject controls to the shown diff hash", () => {
    const html = renderApprovalDetailHtml({
      actionId: "act_2",
      sessionId: "sess_2",
      toolName: "file_write",
      description: "<img src=x onerror=alert(1)>",
      diff: "diff --git a/a b/a\n+<script>alert(1)</script>",
      diffHash: "b".repeat(64),
      requestedAt: new Date("2026-07-05T00:00:00.000Z")
    });

    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('name="shownDiffHash" value="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"');
    expect(html).toContain('name="decision" value="approve"');
    expect(html).toContain('name="decision" value="reject"');
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("onerror=");
  });
});
