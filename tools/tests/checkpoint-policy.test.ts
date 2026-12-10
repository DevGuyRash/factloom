import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { autoCheckpoint } from "../src/lib/checkpoint.ts";

test("app history skips checkpointing while app note and submit still consider it", async ({ mock }) => {
  // No fixture directory is created. The stub intercepts every child and exits before any record work.
  const root = join(tmpdir(), `factloom-checkpoint-policy-${randomUUID()}`);
  const probes: unknown[][] = [];
  const subprocess = mock.method(childProcess, "spawnSync", (command: string, ...args: unknown[]) => {
    probes.push([command, args[0]]);
    return { pid: 0, status: 1, signal: null, output: [null, "", ""], stdout: "", stderr: "" };
  });
  try {
    syncBuiltinESMExports();
    await autoCheckpoint("app", ["note", "fictional-application", "A fictional note"], root);
    await autoCheckpoint("app", ["submit", "fictional-application"], root);
    assert.deepEqual(probes, [
      ["git", ["rev-parse", "--show-toplevel"]],
      ["git", ["rev-parse", "--show-toplevel"]],
    ], "app writes still ask whether records can be saved");
    probes.length = 0;

    await autoCheckpoint("app", ["history", "fictional-application", "--format", "json"], root);
    assert.deepEqual(probes, [], "reading history never probes Git to save records");
  } finally {
    subprocess.mock.restore();
    syncBuiltinESMExports();
  }
});
