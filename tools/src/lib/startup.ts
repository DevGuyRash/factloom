// Only Node built-ins and the lock before an update. The updater runs in its own process so the
// activation loads the new modules, even when dependencies changed or another worker went first.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireLock } from "./lock.ts";

export const INSTALL_MARKER = "factloom-install.pending";

export const sameCheckout = (root: string, engine: string) => realpathSync.native(root) === realpathSync.native(engine);

export function enter([name, sub, ...args]: string[]): (() => void) | undefined {
  const start = (name === "run" || name === "onboarding") && sub === "start";
  const refresh = name === "template" && ["batch-prompt", "automation-prompt"].includes(sub) && args.includes("--refresh");
  if ((!start && !refresh && name !== "update") || [sub, ...args].some(a => a === "--help" || a === "-h")) return;
  const engine = fileURLToPath(new URL("../../../", import.meta.url));
  const root = resolve(process.env.RESUMES_ROOT || engine);
  if (!existsSync(join(root, ".git")) || (name !== "update" && !sameCheckout(root, engine))) return;
  const path = spawnSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, encoding: "utf8" });
  if (path.status !== 0) throw new Error("Could not locate the update lock: " + path.stderr);
  const directory = path.stdout.trim();
  const release = acquireLock(join(directory, "factloom-update.lock"), () => "Another worker is starting or updating. Retry shortly.", 120_000);
  try {
    const pending = join(directory, INSTALL_MARKER);
    if (existsSync(pending)) throw new Error(`An engine installation was interrupted. Inspect Git status and ${pending} before continuing (docs/repository.md).`);
    if (start || refresh) {
      const result = spawnSync(process.execPath, [...process.execArgv, join(engine, "tools/src/refresh.ts")], {
        cwd: root, stdio: ["ignore", 2, 2], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
      if (result.status !== 0) throw new Error("Update interrupted. Check Git status before starting another batch.");
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
