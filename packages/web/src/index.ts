export interface WebApprovalSummary {
  actionId: string;
  sessionId: string;
  toolName: string;
  description: string;
  diffHash: string;
  requestedAt: Date;
}

export interface WebApprovalDetail extends WebApprovalSummary {
  diff: string;
}

export function renderApprovalInboxHtml(approvals: readonly WebApprovalSummary[]): string {
  const rows = approvals
    .map(
      (approval) => `<li>
  <a href="/approvals/${encodeURIComponent(approval.actionId)}">${escapeHtml(approval.toolName)}</a>
  <span>${escapeHtml(sanitizeDisplayText(approval.description))}</span>
  <code>${escapeHtml(approval.diffHash)}</code>
  <time datetime="${approval.requestedAt.toISOString()}">${approval.requestedAt.toISOString()}</time>
</li>`
    )
    .join("");
  return page("Pending Approvals", `<main><h1>Pending Approvals</h1><ul>${rows}</ul></main>`);
}

export function renderApprovalDetailHtml(approval: WebApprovalDetail): string {
  const action = `/api/v1/approvals/${encodeURIComponent(approval.actionId)}/decision`;
  return page(
    `Approval ${approval.actionId}`,
    `<main>
  <h1>${escapeHtml(approval.toolName)}</h1>
  <p>${escapeHtml(sanitizeDisplayText(approval.description))}</p>
  <pre>${escapeHtml(sanitizeDisplayText(approval.diff))}</pre>
  <form method="post" action="${action}">
    <input type="hidden" name="shownDiffHash" value="${escapeHtml(approval.diffHash)}">
    <textarea name="reason"></textarea>
    <button type="submit" name="decision" value="approve">Approve</button>
    <button type="submit" name="decision" value="reject">Reject</button>
  </form>
</main>`
  );
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'">
  <title>${escapeHtml(title)}</title>
</head>
<body>${body}</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeDisplayText(value: string): string {
  return value.replace(/\bon[a-z]+\s*=/giu, "data-redacted=");
}
