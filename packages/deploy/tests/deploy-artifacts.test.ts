import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

describe("Kubernetes, Helm, and DR artifacts (W16)", () => {
  it("Dockerfile uses Node 22 alpine, runs as non-root, and does not bake secrets", async () => {
    const dockerfile = await readFile("Dockerfile", "utf8");
    expect(dockerfile).toMatch(/^FROM node:22-alpine/m);
    expect(dockerfile).toMatch(/^USER archon$/m);
    expect(dockerfile).not.toMatch(/ARCHON_SIGNING_KEY|PRIVATE_KEY|secret:/i);
  });

  it("Helm values default to 3 replicas, HPA, Redis, pgvector dimension, and sealed/KMS signing key reference", async () => {
    const values = parse(await readFile("helm/archon-runtime/values.yaml", "utf8")) as Record<string, unknown>;
    expect(values).toMatchObject({
      replicaCount: 3,
      autoscaling: { enabled: true, minReplicas: 3 },
      redis: { enabled: true },
      postgresql: { enabled: true, pgvector: { enabled: true, dimensions: 1536 } },
      failClosed: { enabled: true },
      disasterRecovery: { rpoMinutes: 5, rtoMinutes: 30 }
    });
    expect(JSON.stringify(values)).toContain("kms://");
    expect(JSON.stringify(values)).not.toContain("base64SigningKey");
  });

  it("deployment readiness blocks traffic on dependency loss and includes DR runbook targets", async () => {
    const deployment = await readFile("helm/archon-runtime/templates/deployment.yaml", "utf8");
    const service = await readFile("helm/archon-runtime/templates/service.yaml", "utf8");
    const pvc = await readFile("helm/archon-runtime/templates/approval-pvc.yaml", "utf8");
    const chart = parse(await readFile("helm/archon-runtime/Chart.yaml", "utf8")) as { dependencies?: Array<{ name: string }> };
    const runbook = await readFile("docs/runbooks/week-16-dr.md", "utf8");
    expect(deployment).toContain("replicas: {{ .Values.replicaCount }}");
    expect(deployment).toContain("containerPort: {{ .Values.service.port }}");
    expect(deployment).toContain("/readyz");
    expect(deployment).toContain("ARCHON_FAIL_CLOSED");
    expect(deployment).toContain("REDIS_URL");
    expect(deployment).toContain("ARCHON_APPROVAL_STORE_PATH");
    expect(deployment).toContain("SLACK_APPROVAL_WEBHOOK_URL");
    expect(deployment).toContain("TEAMS_APPROVAL_WEBHOOK_URL");
    expect(deployment).toContain("ARCHON_WEBHOOK_SIGNING_SECRET");
    expect(deployment).toContain("approval-store");
    expect(pvc).toContain("ReadWriteMany");
    expect(service).toContain("kind: Service");
    expect(chart.dependencies?.map((dependency) => dependency.name)).toEqual(expect.arrayContaining(["postgresql", "redis"]));
    expect(runbook).toContain("RPO <= 5 minutes");
    expect(runbook).toContain("RTO <= 30 minutes");
    expect(runbook).toContain("transparency log");
    expect(runbook).toContain("audit verify");
  });
});
