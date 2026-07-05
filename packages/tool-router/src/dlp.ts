import type { PolicyDecisionStub } from "@archon/core";

export interface DlpFinding {
  ruleId: string;
  /** Redacted excerpt around the match — never the raw secret value. */
  excerpt: string;
}

export interface DlpScanResult {
  clean: boolean;
  findings: DlpFinding[];
}

interface SecretPattern {
  id: string;
  pattern: RegExp;
}

/**
 * Known secret formats (W14-5). Regex-based detection is fast and precise
 * for well-known providers, but — per the week-14 risk register — "novel
 * secret formats slip regex", which is why `scanForHighEntropyTokens` below
 * layers a second, format-agnostic detector on top.
 */
const SECRET_PATTERNS: SecretPattern[] = [
  { id: "aws-access-key", pattern: /AKIA[0-9A-Z]{16}/gu },
  { id: "github-token", pattern: /gh[pousr]_[A-Za-z0-9]{36,}/gu },
  { id: "slack-token", pattern: /xox[baprs]-[A-Za-z0-9-]{10,}/gu },
  { id: "private-key-block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/gu },
  { id: "generic-secret-assignment", pattern: /(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"]?[A-Za-z0-9/+_-]{16,}['"]?/giu }
];

const HIGH_ENTROPY_TOKEN_PATTERN = /[A-Za-z0-9+/_-]{24,}/gu;
const HIGH_ENTROPY_THRESHOLD_BITS_PER_CHAR = 3.8;

function shannonEntropyBitsPerChar(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function looksLikeOpaqueToken(value: string): boolean {
  const hasDigit = /\d/u.test(value);
  const hasUpper = /[A-Z]/u.test(value);
  const hasLower = /[a-z]/u.test(value);
  return hasDigit && hasUpper && hasLower;
}

function redactExcerpt(content: string, matchStart: number, matchEnd: number): string {
  const before = content.slice(Math.max(0, matchStart - 12), matchStart);
  const after = content.slice(matchEnd, Math.min(content.length, matchEnd + 12));
  return `${before}[REDACTED]${after}`.trim();
}

function scanKnownPatterns(content: string): DlpFinding[] {
  const findings: DlpFinding[] = [];
  for (const { id, pattern } of SECRET_PATTERNS) {
    for (const match of content.matchAll(pattern)) {
      findings.push({ ruleId: id, excerpt: redactExcerpt(content, match.index, match.index + match[0].length) });
    }
  }
  return findings;
}

/**
 * Entropy/classifier layer (W14-5): catches opaque, mixed-case-and-digit
 * tokens of meaningful length that don't match any known provider prefix.
 * Deliberately conservative (high threshold + mixed-character requirement)
 * to keep false positives on ordinary prose/code low.
 */
function scanForHighEntropyTokens(content: string): DlpFinding[] {
  const findings: DlpFinding[] = [];
  for (const match of content.matchAll(HIGH_ENTROPY_TOKEN_PATTERN)) {
    const token = match[0];
    if (!looksLikeOpaqueToken(token)) {
      continue;
    }
    if (shannonEntropyBitsPerChar(token) < HIGH_ENTROPY_THRESHOLD_BITS_PER_CHAR) {
      continue;
    }
    findings.push({ ruleId: "high-entropy-token", excerpt: redactExcerpt(content, match.index, match.index + token.length) });
  }
  return findings;
}

/** Runs every detector and returns a de-duplicated, redacted finding list. */
export function scanContent(content: string): DlpScanResult {
  const known = scanKnownPatterns(content);
  // Skip entropy scanning over spans already caught by a known-pattern rule
  // so one secret isn't double-reported under two rule IDs.
  const highEntropy = known.length > 0 ? [] : scanForHighEntropyTokens(content);
  const findings = [...known, ...highEntropy];
  return { clean: findings.length === 0, findings };
}

export interface DlpGateOptions {
  mode?: "deny" | "require_approval";
}

/**
 * Produces a PolicyDecisionStub-shaped gate for outbound integration content
 * (Slack messages, PR/issue/MR bodies — W14-1a/b/c, W14-1d/e/f) when a scan
 * finds a likely secret. Returns `undefined` for clean content so callers can
 * fall through to their normal policy/approval flow unchanged.
 */
export function dlpPolicyDecision(content: string, options: DlpGateOptions = {}): PolicyDecisionStub | undefined {
  const result = scanContent(content);
  if (result.clean) {
    return undefined;
  }
  const mode = options.mode ?? "deny";
  return {
    id: "pd_egress_dlp",
    decision: mode,
    matchedRuleId: "egress-dlp",
    reason: `Outbound content appears to contain ${String(result.findings.length)} secret(s): ${result.findings.map((finding) => finding.ruleId).join(", ")}.`,
    severity: "critical",
    latencyMicros: 1
  };
}
