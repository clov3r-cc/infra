import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import worker from "../src/state_backup_worker";

interface BackupStatus {
  last_attempt_at: number;
  last_attempt_status: "never_run" | "running" | "success" | "failed";
  last_success_at: number;
  copied_objects: number;
  skipped_objects: number;
  failed_objects: number;
}

const bootstrapStateKey = "bootstrap/terraform.tfstate";
const normalStateKey = "terraform/terraform.tfstate";
const personalStateKey = "personal-secrets/prd/terraform.tfstate";
const lockFileKey = `${bootstrapStateKey}.tflock`;
const snapshotsPrefix = "snapshots/";

async function resetBindings(): Promise<void> {
  await env.SOURCE_BUCKET.delete(bootstrapStateKey);
  await env.SOURCE_BUCKET.delete(normalStateKey);
  await env.SOURCE_BUCKET.delete(personalStateKey);
  await env.SOURCE_BUCKET.delete(lockFileKey);

  const snapshots = await env.BACKUP_BUCKET.list({ prefix: snapshotsPrefix });
  await Promise.all(snapshots.objects.map(({ key }) => env.BACKUP_BUCKET.delete(key)));
  await env.BACKUP_STATUS.delete("last-run");
}

async function runScheduled(): Promise<void> {
  await worker.scheduled(
    {
      cron: "0 3 * * *",
      scheduledTime: Date.now(),
      noRetry() {},
    },
    env,
  );
}

beforeEach(resetBindings);
afterEach(() => vi.restoreAllMocks());

it("backs up all present Terraform state keys and skips lock files", async () => {
  await env.SOURCE_BUCKET.put(bootstrapStateKey, "bootstrap-state", {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { source: "test" },
  });
  await env.SOURCE_BUCKET.put(personalStateKey, "personal-state");
  await env.SOURCE_BUCKET.put(lockFileKey, "lock-data");

  await runScheduled();

  const snapshots = await env.BACKUP_BUCKET.list({
    prefix: "snapshots/bootstrap/terraform.tfstate/",
  });
  expect(snapshots.objects).toHaveLength(1);

  const snapshotKey = snapshots.objects[0]?.key;
  expect(snapshotKey).toBeDefined();
  if (!snapshotKey) throw new Error("Expected a bootstrap state snapshot.");

  const snapshot = await env.BACKUP_BUCKET.get(snapshotKey);
  expect(await snapshot?.text()).toBe("bootstrap-state");
  expect(snapshot?.httpMetadata?.contentType).toBe("application/json");
  expect(snapshot?.customMetadata).toEqual({ source: "test" });

  const allSnapshots = await env.BACKUP_BUCKET.list({ prefix: snapshotsPrefix });
  expect(allSnapshots.objects).toHaveLength(2);

  const status = await env.BACKUP_STATUS.get<BackupStatus>("last-run", { type: "json" });
  expect(status).toMatchObject({
    last_attempt_status: "success",
    copied_objects: 2,
    skipped_objects: 1,
    failed_objects: 0,
  });
  expect(status?.last_success_at).toBeGreaterThan(0);
});

it("records a failed run when the required bootstrap state is missing", async () => {
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  await env.SOURCE_BUCKET.put(normalStateKey, "terraform-state");

  await expect(runScheduled()).rejects.toThrow(/backup failed/i);
  expect(errorLog).toHaveBeenCalledWith(
    "Required Terraform state object is missing.",
    expect.objectContaining({ message: expect.stringContaining(bootstrapStateKey) }),
  );

  const status = await env.BACKUP_STATUS.get<BackupStatus>("last-run", { type: "json" });
  expect(status).toMatchObject({
    last_attempt_status: "failed",
    copied_objects: 1,
    failed_objects: 1,
    last_success_at: 0,
  });
});

it("records an R2 write failure without losing the previous success time", async () => {
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  await env.SOURCE_BUCKET.put(bootstrapStateKey, "bootstrap-state");
  await env.BACKUP_STATUS.put("last-run", JSON.stringify({ last_success_at: 123 }));
  vi.spyOn(env.BACKUP_BUCKET, "put").mockRejectedValueOnce(new Error("simulated R2 write failure"));

  await expect(runScheduled()).rejects.toThrow(/backup failed/i);
  expect(errorLog).toHaveBeenCalledWith(
    "Terraform state object backup failed.",
    expect.objectContaining({ cause: expect.objectContaining({ message: "simulated R2 write failure" }) }),
  );

  const status = await env.BACKUP_STATUS.get<BackupStatus>("last-run", { type: "json" });
  expect(status).toMatchObject({
    last_attempt_status: "failed",
    failed_objects: 1,
    last_success_at: 123,
  });
});

it("returns status metadata without exposing state contents from the health endpoint", async () => {
  await env.SOURCE_BUCKET.put(bootstrapStateKey, "sensitive-state-content");
  await runScheduled();

  const response = await worker.fetch(new Request("https://example.workers.dev/healthz"), env);
  const body = await response.text();

  expect(response.status).toBe(200);
  expect(body).toContain('"last_attempt_status":"success"');
  expect(body).not.toContain("sensitive-state-content");
});
