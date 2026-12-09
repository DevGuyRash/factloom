import { closeSync, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";

// Locks this process already holds, by path, so a locked operation can call another that takes the same lock.
const held = new Map<string, number>();

/**
 * Runs `work` while holding an exclusive lock file shared by every process that writes the same records (several
 * agents in different browsers working one person's queue and run logs). A busy lock is retried for five seconds,
 * then `busy(lock)` explains the failure. Never infer that a lock is abandoned from its age: an interrupted owner
 * needs an explicit check of the host and pid written inside it.
 */
export function withFileLock<T>(lockPath: string, busy: (lock: string) => string, work: () => T): T {
  const lock = resolve(lockPath);
  const depth = held.get(lock) ?? 0;
  if (depth > 0) {
    held.set(lock, depth + 1);
    try { return work(); } finally { held.set(lock, depth); }
  }
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = performance.now() + 5000;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let fd: number;
  for (;;) {
    try {
      fd = openSync(lock, "wx", 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (performance.now() >= deadline) throw new Error(busy(lock));
      Atomics.wait(pause, 0, 0, 25);
    }
  }
  held.set(lock, 1);
  let failed = false;
  let failure: unknown;
  try {
    writeFileSync(fd, JSON.stringify({ host: hostname(), pid: process.pid, started: new Date().toISOString() }) + "\n");
    return work();
  } catch (error) {
    failed = true;
    failure = error;
    throw error;
  } finally {
    held.delete(lock);
    try {
      try { closeSync(fd); } finally { unlinkSync(lock); }
    } catch (cleanup) {
      if (failed) {
        const detail = (error: unknown) => error instanceof Error ? error.message : String(error);
        throw new AggregateError([failure, cleanup], `locked operation failed: ${detail(failure)}; lock cleanup failed: ${detail(cleanup)}`);
      }
      throw cleanup;
    }
  }
}
