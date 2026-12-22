interface BackupStatus {
  last_attempt_at: number;
  last_attempt_status: "never_run" | "running" | "success" | "failed";
  last_success_at: number;
  copied_objects: number;
  skipped_objects: number;
  failed_objects: number;
}

const STATUS_KEY = "last-run";

const REQUIRED_STATE_KEY = "bootstrap/terraform.tfstate";

type StateObjectResult = { kind: "copied" } | { kind: "failed"; error: Error };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

async function readStatus(env: Env): Promise<BackupStatus | null> {
  return env.BACKUP_STATUS.get<BackupStatus>(STATUS_KEY, {
    type: "json",
    cacheTtl: 30,
  });
}

async function writeStatus(env: Env, status: BackupStatus): Promise<void> {
  await env.BACKUP_STATUS.put(STATUS_KEY, JSON.stringify(status));
}

function statusResponse(status: BackupStatus | null): BackupStatus {
  return {
    last_attempt_at: status?.last_attempt_at ?? 0,
    last_attempt_status: status?.last_attempt_status ?? "never_run",
    last_success_at: status?.last_success_at ?? 0,
    copied_objects: status?.copied_objects ?? 0,
    skipped_objects: status?.skipped_objects ?? 0,
    failed_objects: status?.failed_objects ?? 0,
  };
}

function snapshotKey(sourceKey: string, timestamp: number): string {
  const directory = sourceKey.slice(0, sourceKey.lastIndexOf("/"));
  const filename = sourceKey.slice(sourceKey.lastIndexOf("/") + 1);
  const sortableTimestamp = new Date(timestamp * 1000).toISOString().replaceAll(":", "-").replaceAll(".", "-");

  return `snapshots/${directory}/${filename}/${sortableTimestamp}-${crypto.randomUUID()}`;
}

function isTerraformStateKey(key: string): boolean {
  return key === "terraform.tfstate" || key.endsWith("/terraform.tfstate");
}

async function listStateKeys(env: Env): Promise<{ keys: string[]; skippedObjects: number }> {
  const keys: string[] = [];
  let skippedObjects = 0;
  let cursor: string | undefined;

  while (true) {
    const page = await env.SOURCE_BUCKET.list({
      limit: 1000,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const pageStateKeys = page.objects.filter((object) => isTerraformStateKey(object.key)).map((object) => object.key);

    keys.push(...pageStateKeys);
    skippedObjects += page.objects.length - pageStateKeys.length;

    if (!page.truncated) return { keys, skippedObjects };
    if (!page.cursor) {
      throw new Error("R2 truncated the source object listing without a continuation cursor.");
    }

    cursor = page.cursor;
  }
}

async function backupStateObject(env: Env, sourceKey: string, timestamp: number): Promise<StateObjectResult> {
  try {
    const object = await env.SOURCE_BUCKET.get(sourceKey);
    if (!object) {
      throw new Error(`Listed state object "${sourceKey}" was not found when read.`);
    }

    const destinationKey = snapshotKey(sourceKey, timestamp);
    await env.BACKUP_BUCKET.put(destinationKey, object.body, {
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
    });

    return { kind: "copied" };
  } catch (cause) {
    const error = new Error(`Failed to back up state object "${sourceKey}".`, { cause });
    console.error("Terraform state object backup failed.", error);
    return { kind: "failed", error };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }
    if (url.pathname !== "/healthz") {
      return jsonResponse({ error: "not_found" }, 404);
    }

    try {
      return jsonResponse(statusResponse(await readStatus(env)));
    } catch (error) {
      console.error("Failed to read Terraform state backup status.", error);
      return jsonResponse({ error: "status_unavailable" }, 503);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const startedAt = Math.floor(Date.now() / 1000);
    let previousStatus: BackupStatus | null = null;
    try {
      previousStatus = await readStatus(env);
    } catch (error) {
      // Continue the backup even when status storage is temporarily unavailable.
      console.warn("Could not read the previous backup status; continuing the backup.", error);
    }

    const runningStatus: BackupStatus = {
      last_attempt_at: startedAt,
      last_attempt_status: "running",
      last_success_at: previousStatus?.last_success_at ?? 0,
      copied_objects: 0,
      skipped_objects: 0,
      failed_objects: 0,
    };
    try {
      await writeStatus(env, runningStatus);
    } catch (error) {
      // Try to persist the final result after the state copies complete.
      console.warn("Could not persist the running backup status.", error);
    }

    let stateKeys: string[] = [];
    let skippedObjects = 0;
    const operationErrors: Error[] = [];
    try {
      const result = await listStateKeys(env);
      stateKeys = result.keys;
      skippedObjects = result.skippedObjects;
    } catch (cause) {
      const error = new Error("Failed to list Terraform state objects from the source bucket.", {
        cause,
      });
      operationErrors.push(error);
      console.error("Terraform state object listing failed.", error);
    }

    if (operationErrors.length === 0 && !stateKeys.includes(REQUIRED_STATE_KEY)) {
      const error = new Error(`Required state object "${REQUIRED_STATE_KEY}" was not found.`);
      operationErrors.push(error);
      console.error("Required Terraform state object is missing.", error);
    }

    const results = await Promise.all(stateKeys.map((sourceKey) => backupStateObject(env, sourceKey, startedAt)));
    const copiedObjects = results.filter((result) => result.kind === "copied").length;
    const failedResults = results.filter((result) => result.kind === "failed");
    const objectErrors = failedResults.map((result) => result.error);
    const errors = [...operationErrors, ...objectErrors];
    const failedObjects = errors.length;

    const completedAt = Math.floor(Date.now() / 1000);
    const succeeded = failedObjects === 0 && copiedObjects > 0;
    const completedStatus: BackupStatus = {
      last_attempt_at: startedAt,
      last_attempt_status: succeeded ? "success" : "failed",
      last_success_at: succeeded ? completedAt : (previousStatus?.last_success_at ?? 0),
      copied_objects: copiedObjects,
      skipped_objects: skippedObjects,
      failed_objects: failedObjects,
    };

    try {
      await writeStatus(env, completedStatus);
    } catch (cause) {
      const error = new Error("Failed to persist the Terraform state backup status.", { cause });
      console.error("Could not persist the completed backup status.", error);
      throw error;
    }

    if (!succeeded) {
      throw new AggregateError(
        errors,
        `Terraform state backup failed: ${failedObjects} operation(s) failed; ${copiedObjects} copied and ${skippedObjects} skipped.`,
      );
    }
  },
} satisfies ExportedHandler<Env>;
