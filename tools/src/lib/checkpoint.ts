// Records save themselves: after a command changes them, every uncommitted record file is committed together, whichever
// worker wrote it, so a failed commit is made good by the next one instead of piling up.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { has, parseArgs } from "./args.ts";
import { ENGINE_OWNED_DATA, git, pushGuardReadiness, ROLE_KEY } from "./git.ts";
import { withFileLock } from "./lock.ts";
import { loadAllowlist, scanFile } from "./pii.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { repoRoot } from "./repo.ts";

/** How long git may take, hooks and a signing prompt included: short enough that an agent host's own limit on a command is not met first. */
const COMMIT_TIMEOUT_MS = 60_000;
const PUSH_TIMEOUT_MS = 45_000;
/** How long to wait before asking a signing agent that failed once more. */
const SIGNING_RETRY_MS = 2_000;
/** A lock Git left behind is only ours to clear once no save of ours could still be at work. */
const ABANDONED_MS = 10 * 60_000;
/** Resume files touched more recently than this may be half-edited. */
const SETTLED_MS = 30 * 60_000;
/** Set in a checkout whose owner lets runs push its records (`checkpoint --auto-push on`). */
const AUTO_PUSH_KEY = "factloom.pushRecords";

/** A file that stayed out of a commit, and why. */
export type Kept = { file: string; why: string };
export type CheckpointResult =
  | { state: "none"; why: string }
  | { state: "clean"; kept: Kept[] }
  | { state: "committed"; commit: string; files: number; kept: Kept[] }
  | { state: "failed"; why: string; files: number; kept: Kept[]; first: boolean };

type Cause = "signing" | "git";
/** What the last attempts came to, kept in the Git directory: when, since when and at which commit they failed, and what they left out. */
type Memory = { attempted: string; failing?: { since: string; cause: Cause; why: string; head: string }; kept?: Kept[] };

const gitPath = (name: string, root: string) => {
  const path = git(["rev-parse", "--git-path", name], root).out;
  return isAbsolute(path) ? path : join(root, path);
};
const headOf = (root: string) => git(["rev-parse", "-q", "--verify", "HEAD"], root).out;

export function checkpointMemory(root = repoRoot()): Memory | null {
  try {
    return JSON.parse(readFileSync(gitPath("factloom-checkpoint.json", root), "utf8")) as Memory;
  } catch {
    return null;
  }
}
const remember = (root: string, m: Omit<Memory, "attempted">) =>
  writeFileSync(gitPath("factloom-checkpoint.json", root), `${JSON.stringify({ attempted: new Date().toISOString(), ...m })}\n`);

/** Why this checkout saves no records, or null when it does. `expected`: it never keeps any (no repository of its own, the engine). */
export function notSaving(root: string): { why: string; expected: boolean } | null {
  const top = git(["rev-parse", "--show-toplevel"], root);
  if (!top.ok || realpathSync(top.out) !== realpathSync(root)) return { why: "not the root of a Git repository", expected: true };
  if (git(["config", "--get", ROLE_KEY], root).out === "engine") return { why: "an engine checkout keeps no records", expected: true };
  if (!git(["symbolic-ref", "-q", "HEAD"], root).ok) return { why: "no branch is checked out here, so a commit could be lost: switch to one (git switch <branch>)", expected: false };
  for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]) {
    if (existsSync(gitPath(name, root))) return { why: "a merge, rebase, or cherry-pick is unfinished here: finish or abort it", expected: false };
  }
  return null;
}

/** Uncommitted files under people/ and custom/, with whether they are new to the last commit. Throws when Git cannot say. */
export function uncommittedRecords(root = repoRoot()): { path: string; fresh: boolean }[] {
  const r = spawnSync("git", ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", "people", "custom"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`Git could not say what is uncommitted: ${(r.stderr || r.error?.message || "no reason given").trim().split("\n")[0]}`);
  return r.stdout.split("\0").filter(Boolean).map((e) => ({ path: e.slice(3), fresh: e.startsWith("??") || e.startsWith("A") })).filter((f) => !ENGINE_OWNED_DATA.has(f.path));
}

const RESUME_FILES = /^people\/[^/]+\/resumes\//;
const touched = (root: string, path: string) => { try { return statSync(join(root, path)).mtimeMs; } catch { return 0; } };

const describe = (paths: string[]) => {
  const counts = new Map<string, number>();
  for (const p of paths) {
    const who = p.startsWith("people/") ? p.split("/")[1] : "shared notes";
    counts.set(who, (counts.get(who) ?? 0) + 1);
  }
  return [...counts].map(([who, n]) => `${who} ${n}`).join(", ");
};

/** What stopped a commit, from Git's own words; Git ends a commit it could not sign with one known line. */
function explain(err: string, timedOut: boolean): { cause: Cause; why: string } {
  const lines = err.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("hint:") && !l.startsWith("not in this commit:"));
  const telling = lines.filter((l) => /^(?:error|fatal)\b/i.test(l));
  const said = (telling.length ? telling : lines).slice(0, 3).join("; ").slice(0, 400) || "git gave no reason";
  if (timedOut) return { cause: "signing", why: "the commit got no answer within a minute, usually from a locked signing key: the person unlocks it (1Password, or the SSH agent), and the next save takes everything" };
  if (/failed to write commit object|gpg failed to sign/i.test(err)) return { cause: "signing", why: `the commit could not be signed (${said}): the person unlocks their signing key (1Password, or the SSH agent), and the next save takes everything` };
  return { cause: "git", why: said };
}

/**
 * Clears what a save of ours that was killed left behind: its lock, when the process that took it is gone, and Git's
 * index lock, when that save made it and has long been over. Locks of anyone else are never touched.
 */
function clearAbandoned(lock: string, root: string): void {
  let owner: { host?: string; pid?: number; started?: string };
  try {
    owner = JSON.parse(readFileSync(lock, "utf8"));
  } catch {
    return;
  }
  if (owner.host !== hostname() || !owner.pid || !owner.started) return;
  try {
    process.kill(owner.pid, 0);
    return; // still running
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") return;
  }
  const started = Date.parse(owner.started);
  const index = gitPath("index.lock", root);
  if (existsSync(index)) {
    const made = statSync(index).mtimeMs;
    // Git may outlive the command that started it, waiting for a signature: leave both locks until it cannot be.
    if (made < started - 1000 || made > started + COMMIT_TIMEOUT_MS || Date.now() - made < ABANDONED_MS) return;
    rmSync(index, { force: true });
  }
  // Moved aside first, so of two commands clearing it only one can.
  const aside = `${lock}.${process.pid}`;
  try {
    renameSync(lock, aside);
    rmSync(aside, { force: true });
  } catch { /* another command cleared it */ }
}

/**
 * Commits every uncommitted record file. One the privacy scan or the repository check objects to stays behind, named,
 * and the rest go ahead; the hooks and signing run as for any commit and are never skipped. A commit that fails leaves
 * nothing of its own staged. `resumes`: also the resume files, `settled` only those nobody is editing.
 */
export async function checkpoint(opts: { resumes?: "all" | "settled" } = {}, root = repoRoot()): Promise<CheckpointResult> {
  const not = notSaving(root);
  if (not) return { state: "none", why: not.why };
  const wanted = (path: string) => !RESUME_FILES.test(path) || opts.resumes === "all" || (opts.resumes === "settled" && Date.now() - touched(root, path) > SETTLED_MS);
  const allow = loadAllowlist(root);
  const scanned = new Set<string>(), kept = new Map<string, string>();
  for (const { path } of uncommittedRecords(root).filter((f) => wanted(f.path))) {
    scanned.add(path);
    if (path.includes("�")) kept.set(path, "its name is not UTF-8: rename it");
    else if (existsSync(join(root, path)) && (await scanFile(join(root, path), path, allow)).length) kept.set(path, "the privacy scan flags it: ./resumes pii <file> says what to do");
  }
  const lock = gitPath("factloom-checkpoint.lock", root);
  if (existsSync(lock)) clearAbandoned(lock, root);
  return withFileLock(lock, (l) => `another worker is saving records (${l})`, () => {
    const before = checkpointMemory(root);
    // What another worker saved meanwhile is done, and what changed since the scan waits for the next save.
    const files = uncommittedRecords(root).filter((f) => scanned.has(f.path));
    const keptNow = () => [...kept].filter(([file]) => files.some((f) => f.path === file)).map(([file, why]) => ({ file, why }));
    const run = (args: string[], paths: string[]) => {
      const r = spawnSync("git", ["--literal-pathspecs", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"], { cwd: root, encoding: "utf8", input: paths.join("\0"), timeout: COMMIT_TIMEOUT_MS, maxBuffer: 1 << 28 });
      return { ok: r.status === 0 && !r.error, timedOut: (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT", err: `${r.stderr ?? ""}\n${r.stdout ?? ""}` };
    };
    let retried = false;
    for (;;) {
      const going = files.filter((f) => !kept.has(f.path));
      if (!going.length) {
        remember(root, { kept: keptNow() });
        return { state: "clean", kept: keptNow() };
      }
      // Git commits only what it knows: new files are added first, and taken back out when the commit fails.
      const fresh = going.filter((f) => f.fresh).map((f) => f.path);
      const paths = going.map((f) => f.path);
      const added = fresh.length ? run(["add"], fresh) : null;
      const committed = added && !added.ok ? added : run(["commit", "--quiet", "--only", "-m", `chore(records): save ${paths.length} file${paths.length === 1 ? "" : "s"} (${describe(paths)})`], paths);
      if (committed.ok) {
        remember(root, { kept: keptNow() });
        return { state: "committed", commit: git(["rev-parse", "--short", "HEAD"], root).out, files: paths.length, kept: keptNow() };
      }
      if (fresh.length) run(["reset", "--quiet"], fresh);
      // The check names the file each error is about: that one stays behind, and the others are tried again.
      let aside = 0;
      for (const m of committed.err.matchAll(/^error: (people|custom)(\/.*?): (.*)$/gm)) {
        const about = `${m[1]}${m[2]}`;
        for (const p of paths) if (!kept.has(p) && (p === about || p.startsWith(`${about}/`))) { kept.set(p, `the repository check objects: ${m[3].slice(0, 160)}`); aside++; }
      }
      if (aside) continue;
      const { cause, why } = explain(committed.err, committed.timedOut);
      // A signing agent often fails once and works a moment later; one that gives no answer at all is not asked twice.
      if (cause === "signing" && !committed.timedOut && !retried) {
        retried = true;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SIGNING_RETRY_MS);
        continue;
      }
      const same = before?.failing?.cause === cause && before.failing.head === headOf(root);
      remember(root, { failing: { since: same ? before!.failing!.since : new Date().toISOString(), cause, why, head: headOf(root) }, kept: keptNow() });
      return { state: "failed", why, files: going.length, kept: keptNow(), first: !same };
    }
  });
}

/** Commits on this branch that its copy on `origin` does not have, or null when there is no such copy. */
export function unpushed(root = repoRoot()): number | null {
  const branch = git(["symbolic-ref", "--short", "-q", "HEAD"], root).out;
  const r = branch ? git(["rev-list", "--count", `refs/remotes/origin/${branch}..HEAD`], root) : null;
  return r?.ok ? Number(r.out) : null;
}

/** Whether this repository's owner lets runs push its records. Everyone's records go together, so it is one setting. */
export const autoPush = (root = repoRoot()): boolean => git(["config", "--type=bool", "--get", AUTO_PUSH_KEY], root).out === "true";
export const setAutoPush = (on: boolean, root = repoRoot()): boolean => git(["config", AUTO_PUSH_KEY, String(on)], root).ok;

/** Pushes this branch to `origin`. The pre-push guard decides whether records may go there; without it nothing is pushed. */
export function pushRecords(root = repoRoot()): { ok: boolean; message: string } {
  const not = notSaving(root);
  if (not) return { ok: false, message: not.why };
  const guard = pushGuardReadiness(root);
  if (guard.state !== "on") return { ok: false, message: `the push guard is not on (${guard.detail}): run ./resumes setup` };
  const branch = git(["symbolic-ref", "--short", "HEAD"], root).out;
  const r = spawnSync("git", ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], { cwd: root, encoding: "utf8", timeout: PUSH_TIMEOUT_MS });
  if (r.status === 0) return { ok: true, message: `pushed ${branch} to origin` };
  const lines = (r.stderr ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("hint:"));
  return { ok: false, message: r.error ? "no answer from origin in time, usually from a locked SSH key" : lines.slice(0, 4).join("; ").slice(0, 500) };
}

/** Commands that change records, and the moments that save at once instead of at the next interval. */
const CHANGES = new Set(["app", "outcome", "queue", "run", "onboarding", "searches", "email", "risk", "inbox", "sitenote", "company", "employers", "person", "score", "proof", "dashboard", "worker"]);
const AT_ONCE = new Set(["app submit", "run start", "run end", "queue clear"]);

/**
 * Saves records after a command that changed some: at once when an application was sent and when a run starts or ends
 * (with the settled resume files, and a push where the owner allows it), otherwise every `checkpoint_minutes`. It
 * reports on stderr and never fails the command that was run.
 */
export async function autoCheckpoint(name: string, argv: string[], root = repoRoot(), say: (line: string) => void = console.error): Promise<void> {
  // History only reads events, even though it shares the app command with record writers.
  if (name === "app" && argv[0] === "history") return;
  try {
    // A clear preview is not a write; interpret --dry-run just as the queue command does.
    if (name === "queue" && argv[0] === "clear" && has(parseArgs(argv.slice(1)), "dry-run")) return;
    const minutes = loadPipelineConfig(root).checkpoint_minutes;
    if (!CHANGES.has(name) || !minutes) return;
    const atOnce = AT_ONCE.has(`${name} ${argv[0] ?? ""}`);
    const not = notSaving(root);
    if (not) {
      if (atOnce && !not.expected) say(`records are not being saved to Git: ${not.why}`);
      return;
    }
    const memory = checkpointMemory(root);
    if (!atOnce && memory && Date.now() - Date.parse(memory.attempted) < minutes * 60_000) return;
    const boundary = name === "run";
    const saved = await checkpoint(boundary ? { resumes: "settled" } : {}, root);
    // Files left out are named when that list changes, not again at every save: `status` keeps showing them.
    const known = saved.state !== "none" && JSON.stringify(saved.kept) === JSON.stringify(memory?.kept ?? []);
    for (const line of reportCheckpoint(known ? { ...saved, kept: [] } : saved)) say(line);
    if (boundary && autoPush(root) && unpushed(root) !== 0) {
      const pushed = pushRecords(root);
      say(pushed.ok ? pushed.message : `not pushed, and nothing is lost: ${pushed.message}`);
    }
  } catch (e) {
    say(`records not saved to Git this time; a later command tries again: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const listKept = (kept: Kept[]) => `${kept.slice(0, 5).map((k) => `${k.file} (${k.why})`).join(", ")}${kept.length > 5 ? `, and ${kept.length - 5} more` : ""}`;

/** What a checkpoint did, in the lines a person or agent needs. */
export function reportCheckpoint(r: CheckpointResult): string[] {
  if (r.state === "none") return [];
  const behind = r.kept.length ? [`left out until it is put right: ${listKept(r.kept)}`] : [];
  if (r.state === "clean") return behind;
  if (r.state === "committed") return [`saved ${r.files} record file(s) to Git (${r.commit})`, ...behind];
  return [`${r.files} record file(s) not saved to Git yet; they are safe on disk and every later save tries again: ${r.why}${r.first ? ". Tell the person once" : ""}`, ...behind];
}

/** What is not in Git yet and why, for `status`; null when everything is. */
export function saveState(root = repoRoot()): string | null {
  const not = notSaving(root);
  if (not?.expected) return null;
  const parts: string[] = [];
  try {
    const files = uncommittedRecords(root);
    if (files.length) {
      const memory = checkpointMemory(root);
      const kept = (memory?.kept ?? []).filter((k) => files.some((f) => f.path === k.file));
      const waiting = files.length - kept.length;
      const oldest = new Date(Math.min(...files.map((f) => touched(root, f.path) || Date.now()))).toLocaleDateString("en-CA");
      // A failure is over once anything has been committed since.
      const failing = memory?.failing?.head === headOf(root) ? memory?.failing : undefined;
      const why = not ? `: ${not.why}` : failing && waiting ? `; saving has failed since ${failing.since.slice(0, 10)}: ${failing.why}` : waiting ? " (./resumes checkpoint saves them)" : "";
      parts.push(`${files.length} record file(s) not committed, the oldest from ${oldest}${why}`);
      if (kept.length) parts.push(`left out until put right: ${listKept(kept)}`);
    }
  } catch (e) {
    parts.push(e instanceof Error ? e.message : String(e));
  }
  const ahead = unpushed(root);
  if (ahead) parts.push(`${ahead} commit(s) only on this computer${autoPush(root) ? "" : " (checkpoint --push sends them; --auto-push on lets runs do it, on the owner's word)"}`);
  return parts.length ? parts.join("; ") : null;
}
