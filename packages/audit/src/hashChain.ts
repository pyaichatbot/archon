import { createHash } from "node:crypto";

/**
 * Deterministic canonical JSON used for both the SQLite and Postgres audit
 * stores so a hash chain computed by one backend is byte-for-byte reproducible
 * by the other (object keys sorted, `undefined` normalized to `null`).
 */
export function canonicalize(value: unknown): string {
  if (value === undefined) {
    return "null";
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalize(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(",")}}`;
}

export interface HashableEventFields {
  sessionId: string;
  seq: number;
  eventType: string;
  actorId: string;
  traceId: string | null;
  payload: Record<string, unknown>;
  prevHash: string;
  timestamp: string;
}

export function hashEvent(fields: HashableEventFields): string {
  return createHash("sha256").update(canonicalize(fields)).digest("hex");
}
