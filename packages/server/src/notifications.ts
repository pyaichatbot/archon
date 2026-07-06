import { createHmac } from "node:crypto";
import type { PendingApproval } from "./approvalGate.js";

export type ApprovalNotificationChannel = "slack" | "teams";

export interface ApprovalNotificationOptions {
  baseUrl: string;
  signingSecret: string;
  channel: ApprovalNotificationChannel;
}

export interface ApprovalNotificationPayload {
  channel: ApprovalNotificationChannel;
  reviewUrl: string;
  text: string;
  signature: string;
}

export function createApprovalNotificationPayload(
  approval: PendingApproval,
  options: ApprovalNotificationOptions
): ApprovalNotificationPayload {
  const reviewUrl = `${options.baseUrl.replace(/\/$/u, "")}/approvals/${encodeURIComponent(approval.actionId)}`;
  const text = `Archon approval requested for ${approval.toolName}: ${approval.description} (${approval.diffHash.slice(0, 8)}) ${reviewUrl}`;
  const signature = createHmac("sha256", options.signingSecret)
    .update(JSON.stringify({ actionId: approval.actionId, diffHash: approval.diffHash, reviewUrl }))
    .digest("hex");
  return { channel: options.channel, reviewUrl, text, signature };
}

export function createWebhookNotificationSink(options: ApprovalNotificationOptions & { webhookUrl: string; fetchImpl?: typeof fetch }) {
  return async (approval: PendingApproval): Promise<void> => {
    const payload = createApprovalNotificationPayload(approval, options);
    const fetcher = options.fetchImpl ?? fetch;
    await fetcher(options.webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-archon-signature": payload.signature },
      body: JSON.stringify({ text: payload.text, reviewUrl: payload.reviewUrl, channel: payload.channel })
    });
  };
}
