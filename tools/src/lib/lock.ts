import { closeSync, mkdirSync, openSync, readFileSync, readlinkSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";

/** Which set of process ids this one belongs to: a sandbox with its own numbers cannot tell whether a process outside it runs. */
const pidSpace = (): { pids?: string } => {
  try {
    return { pids: readlinkSync("/proc/self/ns/pid") };
  } catch {
    return {};
  }
};

/** Whether a command was killed between creating this file and what it does at once after: a minute is far past that. */
const leftEmpty = (path: string): boolean => {
  const stat = statSync(path, { throwIfNoEntry: false });
  return !!stat && stat.size === 0 && Date.now() - stat.mtimeMs > 60000;
};

/** Whether the lock was left by a process of this computer that is gone, and is now cleared. */
function clearAbandoned(lock: string, mayClear: (started: number) => boolean = () => true): boolean {
  const abandoned = () => {
    if (leftEmpty(lock)) return true;
    try {
      const owner = JSON.parse(readFileSync(lock, "utf8")) as { host?: string; pid?: number; pids?: string; started?: string };
      if (owner.host !== hostname() || !owner.pid || !owner.started || (owner.pids && owner.pids !== pidSpace().pids)) return false;
      try {
        process.kill(owner.pid, 0);
        return false;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ESRCH" && mayClear(Date.parse(owner.started));
      }
    } catch {
      return false; // released meanwhile, or being written
    }
  };
  if (!abandoned()) return false;
  // One command clears at a time and looks again first, so nobody removes the lock the next one has just taken.
  const clearing = `${lock}.clearing`;
  if (leftEmpty(clearing)) rmSync(clearing, { force: true });
  try {
    closeSync(openSync(clearing, "wx", 0o600));
  } catch {
    return false;
  }
  try {
    if (!abandoned()) return false;
    unlinkSync(lock);
    return true;
  } finally {
    unlinkSync(clearing);
  }
}

// Locks this process already holds, by path, so a locked operation can call another that takes the same lock.
const held = new Map<string, number>();

/**
 * Runs `work` while holding an exclusive lock file shared by every process that writes the same records (several
 * agents in different browsers working one person's queue and run logs). A busy lock is retried for five seconds,
 * then `busy(lock)` explains the failure. One left by a command that was killed is cleared: when the process named
 * inside it is gone, however old it is, and `mayClear` (given when that command started) agrees; or when it was
 * killed before it could name itself.
 */
export function withFileLock<T>(lockPath: string, busy: (lock: string) => string, work: () => T, mayClear?: (started: number) => boolean): T {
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
      if (clearAbandoned(lock, mayClear)) continue;
      if (performance.now() >= deadline) throw new Error(busy(lock));
      Atomics.wait(pause, 0, 0, 25);
    }
  }
  held.set(lock, 1);
  let failed = false;
  let failure: unknown;
  try {
    writeFileSync(fd, JSON.stringify({ host: hostname(), pid: process.pid, ...pidSpace(), started: new Date().toISOString() }) + "\n");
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
