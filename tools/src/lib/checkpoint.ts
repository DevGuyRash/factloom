// Records save themselves: after a command changes them, every uncommitted record file is committed together, whichever
// worker wrote it, so a failed commit is made good by the next one instead of piling up.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { answerLookup, settles } from "./holds.ts";
import { ENGINE_OWNED_DATA, git, pushGuardReadiness, ROLE_KEY } from "./git.ts";
import { withFileLock } from "./lock.ts";
import { loadAllowlist, scanFile, type Finding } from "./pii.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { listPeople, repoRoot } from "./repo.ts";

/** How long git may take to commit or push, hooks and a signing prompt included, before this attempt is given up. */
const GIT_TIMEOUT_MS = 180_000;

export type CheckpointResult =
  | { state: "none"; why: string }
  | { state: "clean" }
  | { state: "committed"; commit: string; files: number; kept: Finding[] }
  | { state: "failed"; why: string; files: number; kept: Finding[]; first: boolean };

/** What the last attempts came to, kept in the Git directory: when, and since when they have failed. */
type Memory = { attempted: string; failing?: { since: string; why: string } };

const memoryPath = (root: string) => {
  const path = git(["rev-parse", "--git-path", "factloom-checkpoint.json"], root).out;
  return isAbsolute(path) ? path : join(root, path);
};
export function checkpointMemory(root = repoRoot()): Memory | null {
  try {
    return JSON.parse(readFileSync(memoryPath(root), "utf8")) as Memory;
  } catch {
    return null;
  }
}

/** Why this checkout saves no records by itself, or null when it does. */
export function notSaving(root: string): string | null {
  const top = git(["rev-parse", "--show-toplevel"], root);
  if (!top.ok || realpathSync(top.out) !== realpathSync(root)) return "not the root of a Git repository";
  if (git(["config", "--get", ROLE_KEY], root).out === "engine") return "an engine checkout keeps no records";
  if (!git(["symbolic-ref", "-q", "HEAD"], root).ok) return "no branch is checked out here, so a commit could be lost: switch to one";
  for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]) {
    const path = git(["rev-parse", "--git-path", name], root).out;
    if (existsSync(isAbsolute(path) ? path : join(root, path))) return "a merge, rebase, or cherry-pick is unfinished here: finish or abort it first";
  }
  return null;
}

/** Uncommitted files under people/ and custom/, with whether Git tracks each yet. */
export function uncommittedRecords(root = repoRoot()): { path: string; untracked: boolean }[] {
  const r = spawnSync("git", ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", "people", "custom"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) return [];
  return r.stdout.split("\0").filter(Boolean).map((e) => ({ path: e.slice(3), untracked: e.startsWith("??") })).filter((f) => !ENGINE_OWNED_DATA.has(f.path));
}

/** A resume's own files: a change there is often half-made while someone edits, so it is saved only with a run's start and end. */
const RESUME_FILES = /^people\/[^/]+\/resumes\//;

const describe = (paths: string[]) => {
  const counts = new Map<string, number>();
  for (const p of paths) {
    const who = p.startsWith("people/") ? p.split("/")[1] : "shared notes";
    counts.set(who, (counts.get(who) ?? 0) + 1);
  }
  return [...counts].map(([who, n]) => `${who} ${n}`).join(", ");
};

/** The line of Git's answer that says what went wrong, with what to do about it when the cause is known. */
function explain(err: string, timedOut: boolean): string {
  const lines = err.split("\n").map((l) => l.trim()).filter(Boolean);
  if (/sign|gpg|1password/i.test(err) || timedOut) {
    const said = timedOut ? "no answer within three minutes" : lines.slice(0, 3).join("; ").slice(0, 300);
    return `the commit could not be signed (${said}): the person unlocks their signing key (1Password, or the SSH agent), and the next save takes everything`;
  }
  return lines.slice(0, 4).join("; ").slice(0, 500) || "git gave no reason";
}

/**
 * Commits every uncommitted record file. Files the privacy scan flags stay behind, named, and the rest go ahead; the
 * hooks and signing run as for any commit and are never skipped. Nothing is left staged when the commit fails.
 */
export async function checkpoint(opts: { resumes?: boolean } = {}, root = repoRoot()): Promise<CheckpointResult> {
  const why = notSaving(root);
  if (why) return { state: "none", why };
  const files = uncommittedRecords(root).filter((f) => opts.resumes || !RESUME_FILES.test(f.path));
  if (!files.length) return { state: "clean" };
  const allow = loadAllowlist(root);
  const kept: Finding[] = [];
  for (const f of files) if (existsSync(join(root, f.path))) kept.push(...(await scanFile(join(root, f.path), f.path, allow)));
  const flagged = new Set(kept.map((k) => k.file));
  const going = files.filter((f) => !flagged.has(f.path));
  const lock = git(["rev-parse", "--git-path", "factloom-checkpoint.lock"], root).out;
  return withFileLock(isAbsolute(lock) ? lock : join(root, lock), (l) => `another worker is saving records: ${l}`, () => {
    const before = checkpointMemory(root);
    const fail = (reason: string): CheckpointResult => {
      writeFileSync(memoryPath(root), `${JSON.stringify({ attempted: new Date().toISOString(), failing: { since: before?.failing?.since ?? new Date().toISOString(), why: reason } })}\n`);
      return { state: "failed", why: reason, files: files.length, kept, first: !before?.failing };
    };
    if (!going.length) return fail("the privacy scan flags every one of them");
    const run = (args: string[], paths: string[]) => {
      const r = spawnSync("git", ["--literal-pathspecs", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"], { cwd: root, encoding: "utf8", input: paths.join("\0"), timeout: GIT_TIMEOUT_MS, maxBuffer: 1 << 28 });
      return { ok: r.status === 0 && !r.error, timedOut: (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT", err: `${r.stderr ?? ""}\n${r.stdout ?? ""}` };
    };
    // Git commits only what it knows: new files are added first, and taken back out when the commit fails.
    const fresh = going.filter((f) => f.untracked).map((f) => f.path);
    const added = fresh.length ? run(["add"], fresh) : null;
    if (added && !added.ok) return fail(explain(added.err, false));
    const paths = going.map((f) => f.path);
    const committed = run(["commit", "--quiet", "--only", "-m", `chore(records): save ${paths.length} file${paths.length === 1 ? "" : "s"} (${describe(paths)})`], paths);
    if (!committed.ok) {
      if (fresh.length) run(["reset", "--quiet"], fresh);
      return fail(explain(committed.err, committed.timedOut));
    }
    writeFileSync(memoryPath(root), `${JSON.stringify({ attempted: new Date().toISOString() })}\n`);
    return { state: "committed", commit: git(["rev-parse", "--short", "HEAD"], root).out, files: paths.length, kept };
  });
}

/** Commits on this branch that its copy on `origin` does not have, or null when there is no such copy. */
export function unpushed(root = repoRoot()): number | null {
  const branch = git(["symbolic-ref", "--short", "-q", "HEAD"], root).out;
  const r = branch ? git(["rev-list", "--count", `refs/remotes/origin/${branch}..HEAD`], root) : null;
  return r?.ok ? Number(r.out) : null;
}

/** Whether everyone whose records are here lets agents push them (`records.push`). */
export const pushGranted = (root = repoRoot()): boolean => {
  const people = listPeople(root).filter((p) => answerLookup(p, root)("records.push"));
  return people.length > 0 && people.every((p) => settles("records.push", answerLookup(p, root)("records.push")));
};

/** Pushes this branch to `origin`. The pre-push guard decides whether records may go there; without it nothing is pushed. */
export function pushRecords(root = repoRoot()): { ok: boolean; message: string } {
  const why = notSaving(root);
  if (why) return { ok: false, message: why };
  const guard = pushGuardReadiness(root);
  if (guard.state !== "on") return { ok: false, message: `the push guard is not on (${guard.detail}): run ./resumes setup` };
  const branch = git(["symbolic-ref", "--short", "HEAD"], root).out;
  const r = spawnSync("git", ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], { cwd: root, encoding: "utf8", timeout: GIT_TIMEOUT_MS });
  if (r.status === 0) return { ok: true, message: `pushed ${branch} to origin` };
  const lines = (r.stderr ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("hint:"));
  return { ok: false, message: r.error ? "no answer from origin within three minutes" : lines.slice(0, 4).join("; ").slice(0, 500) };
}

/** Commands that change records, and the moments that save at once instead of at the next interval. */
const CHANGES = new Set(["app", "outcome", "queue", "run", "onboarding", "searches", "email", "risk", "inbox", "sitenote", "company", "employers", "person", "score", "proof", "dashboard"]);
const AT_ONCE = new Set(["app submit", "run start", "run end"]);

/**
 * Saves records after a command that changed some: at once when an application was sent and when a run starts or ends
 * (with the resume files, and a push where the person allows it), otherwise every `checkpoint_minutes`. It reports on
 * stderr and never fails the command that was run.
 */
export async function autoCheckpoint(name: string, argv: string[], root = repoRoot(), say: (line: string) => void = console.error): Promise<void> {
  try {
    const minutes = loadPipelineConfig(root).checkpoint_minutes;
    if (!CHANGES.has(name) || !minutes || notSaving(root)) return;
    const atOnce = AT_ONCE.has(`${name} ${argv[0] ?? ""}`);
    const memory = checkpointMemory(root);
    const due = !memory || Date.now() - Date.parse(memory.attempted) >= minutes * 60_000;
    if (!atOnce && !due) return;
    const boundary = name === "run";
    for (const line of reportCheckpoint(await checkpoint({ resumes: boundary }, root))) say(line);
    if (boundary && pushGranted(root) && unpushed(root) !== 0) {
      const pushed = pushRecords(root);
      say(pushed.ok ? pushed.message : `not pushed, and nothing is lost: ${pushed.message}`);
    }
  } catch (e) {
    say(`records not saved to Git this time; the next command tries again: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** What a checkpoint did, in the lines a person or agent needs. */
export function reportCheckpoint(r: CheckpointResult): string[] {
  if (r.state === "none" || r.state === "clean") return [];
  const kept = [...new Set(r.kept.map((k) => k.file))];
  const behind = kept.length ? [`left out, flagged by the privacy scan (./resumes pii <file> says what to do): ${kept.slice(0, 5).join(", ")}${kept.length > 5 ? `, and ${kept.length - 5} more` : ""}`] : [];
  if (r.state === "committed") return [`saved ${r.files} record file(s) to Git (${r.commit})`, ...behind];
  return [`${r.files} record file(s) not saved to Git yet; they are safe on disk and every later save tries again: ${r.why}${r.first ? ". Tell the person once" : ""}`, ...behind];
}

/** What is not in Git yet, for `status` and the activation brief; null when everything is. */
export function saveState(root = repoRoot()): string | null {
  if (notSaving(root)) return null;
  const files = uncommittedRecords(root);
  const ahead = unpushed(root);
  const parts: string[] = [];
  if (files.length) {
    const oldest = Math.min(...files.map((f) => { try { return statSync(join(root, f.path)).mtimeMs; } catch { return Date.now(); } }));
    const failing = checkpointMemory(root)?.failing;
    parts.push(`${files.length} record file(s) not committed, the oldest from ${new Date(oldest).toLocaleDateString("en-CA")}${failing ? `; saving has failed since ${failing.since.slice(0, 10)}: ${failing.why}` : " (./resumes checkpoint saves them)"}`);
  }
  if (ahead) parts.push(`${ahead} commit(s) only on this computer${pushGranted(root) ? "" : " (records.push lets runs push them)"}`);
  return parts.length ? parts.join("; ") : null;
}

/** Forgets earlier attempts, so a test or a fresh checkout starts clean. */
export const forgetCheckpoints = (root = repoRoot()) => rmSync(memoryPath(root), { force: true });
