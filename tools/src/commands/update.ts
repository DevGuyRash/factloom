// Updating to the newest engine. Everything outside people/ and custom/ belongs to the engine, so an
// update merges cleanly as long as those files were not edited here; this checks that first, merges
// the selected engine branch, reinstalls dependencies when they changed, runs the checks, and lists
// generated resumes that the new engine would render differently. Records under people/ and custom/ stay
// where they are, modified or not: no engine change touches them. Only records already staged for a commit
// are saved as an exact index patch, unstaged for the merge, and restored afterwards without staging new edits.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, relative, resolve } from "node:path";
import { flag, has, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { ensureUpstreamRemote, git, PRIVATE_REMOTE_KEY, sameRepo, upstreamUrl, upstreamRemote, githubDestination, visibility, ROLE_KEY } from "../lib/git.ts";
import { autoPush, notSaving, pushRecords, withCheckpointLock } from "../lib/checkpoint.ts";
import { sameCheckout } from "../lib/checkout.ts";
import { INSTALL_MARKER } from "../lib/startup.ts";
import { installEngine } from "../lib/install-engine.ts";
import { engineRoot } from "../lib/layers.ts";
import { loadPipelineConfig } from "../lib/pipeline-config.ts";
import { listPeople, repoRoot } from "../lib/repo.ts";
import { anyActiveRun } from "../lib/runlog.ts";

type Channel = "main" | "test";
const CHANNEL = "factloom.updateChannel", AUTO = "factloom.autoUpdate", LAST = "factloom.lastUpdateCheck";
const DAY = 24 * 60 * 60 * 1000;
const config = (root: string, key: string) => git(["config", "--local", "--get", key], root).out;
function setting(root: string, key: string, value: string) {
  const r = git(["config", "--local", key, value], root);
  if (!r.ok) throw new Error(r.err);
}
function channelOf(value: string): Channel {
  if (value === "main" || value === "test") return value;
  throw new Error("choose --channel main or --channel test");
}
const selected = (root: string) => channelOf(config(root, CHANNEL) || "main");
const enabled = (root: string) => !/^(off|false|no|0)$/i.test(config(root, AUTO));
const DATA = [":(exclude)people", ":(exclude)custom"];
const PERSON_DATA = /^(people|custom)\//;

export type UpdateResult =
  | { status: "no-remote" | "dirty" | "busy" | "no-history" | "edited" | "conflict" | "fetch-failed" | "commit-failed"; message: string; files?: string[] }
  | { status: "up-to-date" | "dry-run" | "updated" | "linked"; message: string; incoming?: string[]; extra?: string[]; depsChanged?: boolean; staged?: string[]; restageError?: string };

type SavedIndex = { patch?: string };

/** A per-worktree recovery file, outside tracked records and never overwritten. */
function recoveryPath(root: string): string {
  const path = git(["rev-parse", "--git-path", "factloom-update-staged.patch"], root);
  if (!path.ok) throw new Error("could not locate the staged-record recovery file: " + path.err);
  return resolve(root, path.out);
}

function recoveryHint(saved: SavedIndex): string {
  return saved.patch
    ? "Exact staged content is saved in " + saved.patch + ". After finishing or aborting any merge, inspect it, restore it with git apply --cached --binary <patch>, and remove the recovery file."
    : "";
}

/** Save exact indexed bytes before resetting; never stage working-tree changes as a substitute. */
function unstage(paths: string[], root: string): SavedIndex | { error: string } {
  if (!paths.length) return {};
  const patch = recoveryPath(root);
  const diff = spawnSync("git", ["--literal-pathspecs", "diff", "--cached", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-renames", "--", ...paths], { cwd: root, maxBuffer: 1 << 30 });
  if (diff.status !== 0 || diff.error || !diff.stdout?.length) {
    return { error: "could not save exact staged records before the update: " + (diff.stderr?.toString("utf8") || diff.error?.message || "the index changed; inspect it and retry") };
  }
  try {
    writeFileSync(patch, diff.stdout, { mode: 0o600, flag: "wx" });
  } catch (e) {
    return { error: "could not save staged records in " + patch + ": " + String(e) };
  }
  const reset = git(["--literal-pathspecs", "reset", "-q", "--", ...paths], root);
  return reset.ok ? { patch } : { error: "could not unstage records: " + reset.err + "\n" + recoveryHint({ patch }) };
}

/** Restore the original staged patch only; partial hunks, deletions and file modes survive. */
function restage(saved: SavedIndex, root: string): string | undefined {
  if (!saved.patch) return undefined;
  const applied = git(["apply", "--cached", "--binary", saved.patch], root);
  if (!applied.ok) return "the original record staging could not be restored: " + applied.err + "\n" + recoveryHint(saved);
  try {
    rmSync(saved.patch);
  } catch (e) {
    return "record staging was restored, but its recovery file could not be removed: " + saved.patch + " (" + String(e) + ")";
  }
  return undefined;
}

/** Do not restore private staging into a merge that Git could not abort. */
function failedMerge(root: string, saved: SavedIndex, reason: string): UpdateResult {
  if (git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root).ok) {
    const aborted = git(["merge", "--abort"], root);
    if (!aborted.ok) return { status: "conflict", message: "merge failed: " + reason + "\nThe merge could not be aborted: " + aborted.err + "\n" + recoveryHint(saved) };
  }
  const error = restage(saved, root);
  return { status: "conflict", message: "the merge did not complete: " + reason + (error ? "\n" + error : "; original record staging was restored") };
}

/** The git part of an update: fetch, check for local engine edits, merge (or link once with `link`). */
export function updateFrom(root: string, opts: { dryRun?: boolean; link?: boolean; channel?: Channel; verify?: boolean; automatic?: boolean } = {}): UpdateResult {
  if (git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root).ok) {
    return { status: "busy", message: "a merge is already in progress; finish or abort it before updating" };
  }
  const recovery = recoveryPath(root);
  if (existsSync(recovery)) {
    return { status: "busy", message: "an earlier update left a staged-record recovery file; inspect and restore it before updating again. " + recoveryHint({ patch: recovery }) };
  }
  if (git(["ls-files", "--unmerged", "-z"], root).out) {
    return { status: "busy", message: "the index has unresolved conflicts; finish or abort that operation before updating" };
  }
  const channel = opts.channel ?? selected(root);
  const ensured = ensureUpstreamRemote(root);
  if ("error" in ensured) return { status: "no-remote", message: ensured.error };
  const name = ensured.remote.name;
  // Uncommitted changes to engine files would have the engine merged over them, so they stop the update. Records under
  // people/ and custom/ do not: modified records stay as they are. Staged records would ride into the merge commit, so
  // they are unstaged for the merge and staged again after it; while an activation is at work they are probably
  // mid-commit, and the update waits for a moment.
  // -z keeps unusual file names unquoted; --no-renames lists both sides of a rename, so a whole change is named.
  const names = (args: string[]) => {
    const result = spawnSync("git", args, { cwd: root, maxBuffer: 1 << 30 });
    if (result.status !== 0 || result.error) throw new Error("could not inspect the update's Git state: " + (result.stderr?.toString("utf8") || result.error?.message));
    const bytes = result.stdout ?? Buffer.alloc(0);
    const text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes)) throw new Error("Git paths are not UTF-8; checkpoint them manually before updating");
    return text.split("\0").filter(Boolean);
  };
  const staged = names(["diff", "--cached", "--name-only", "--no-renames", "-z", "--"]);
  const engineEdits = [...new Set([...staged, ...names(["diff", "--name-only", "--no-renames", "-z", "HEAD", "--"])])].filter((p) => !PERSON_DATA.test(p));
  if (engineEdits.length) {
    return { status: "dirty", files: engineEdits, message: `commit or undo these uncommitted changes to engine files first; update merges the engine over them:\n  ${engineEdits.join("\n  ")}` };
  }
  if (opts.automatic && staged.length) return { status: "busy", message: "records are staged for a commit" };
  if (!opts.dryRun && (staged.length || opts.verify)) {
    const minutes = loadPipelineConfig(root).run_active_minutes;
    const active = listPeople(root).map((p) => anyActiveRun(p, minutes, root)).find((r) => r !== null);
    if (active) {
      return { status: "busy", message: `an activation is at work (${relative(root, active.path)} was written at ${active.lastWrite.toISOString()}). Update again between batches` };
    }
  }
  // Older setups fetch only main. Request exactly the channel selected, including on a switch.
  const target = `${name}/${channel}`;
  const ref = `+refs/heads/${channel}:refs/remotes/${target}`;
  const refs = [ref];
  if (channel === "test") refs.push(`+refs/heads/main:refs/remotes/${name}/main`);
  const fetched = git(["fetch", "--no-tags", "--no-recurse-submodules", name, ...refs], root, undefined, 60_000);
  if (!fetched.ok) return { status: "fetch-failed", message: `could not fetch ${name}: ${fetched.err}` };
  const revision = git(["rev-parse", "--verify", `refs/remotes/${target}^{commit}`], root);
  if (!revision.ok) return { status: "fetch-failed", message: revision.err };
  const base = git(["merge-base", "HEAD", revision.out], root);
  const lockBefore = git(["rev-parse", "HEAD:tools/package-lock.json"], root).out;

  if (!base.ok) {
    if (!opts.link) return { status: "no-history", message: "this copy does not share history with the engine yet. Run `./resumes update --link` once: it merges the engine in, taking the engine's version of every file outside people/ and custom/." };
    if (opts.dryRun) return { status: "dry-run", message: `would link this copy to ${target}`, staged };
  }

  // Local changes outside people/ and custom/ since the last merge. Edits to the engine's own files
  // can conflict and block the update; files the engine does not have cannot, and are only listed.
  // On a switch, the installed engine may be ahead of, or divergent from, the requested one.
  // The revision travels with the private history, so a fresh clone can switch back too.
  const last = git(["log", "-1", "--topo-order", "--grep=^Factloom-Engine: ", "--format=%(trailers:key=Factloom-Engine,valueonly)"], root);
  if (!last.ok) throw new Error(last.err);
  const mainBase = channel === "test" ? git(["merge-base", "HEAD", `refs/remotes/${name}/main`], root).out : base.out;
  let previous = last.out || mainBase || base.out;
  // A later ordinary merge may have brought in an engine without an installer trailer.
  if (last.out && base.out && git(["merge-base", "--is-ancestor", last.out, base.out], root).ok
    && git(["diff", "--quiet", base.out, "HEAD", "--", ".", ...DATA], root).ok) previous = base.out;
  if (base.ok && (!/^[a-f0-9]{40,64}$/.test(previous) || !git(["merge-base", "--is-ancestor", previous, "HEAD"], root).ok)) {
    return { status: "edited", message: "could not identify the installed engine revision" };
  }
  const engineFiles = new Set(names(["ls-tree", "-r", "--name-only", "-z", revision.out]));
  const changed = base.ok ? names(["diff", "--name-status", "--no-renames", "-z", previous, "HEAD", "--", ".", ...DATA]) : [];
  const changes = [];
  for (let i = 0; i < changed.length; i += 2) changes.push({ status: changed[i], path: changed[i + 1] });
  // An independently adopted upstream file needs its history joined, not its bytes overwritten.
  // Compare complete tree entries (mode, type and object), never just text or a worktree diff.
  // Missing on both sides is an identical deletion. Failed tree reads throw before any merge.
  const entries = (ref: string) => new Map(names(["ls-tree", "-r", "-z", ref]).map((entry) => {
    const tab = entry.indexOf("\t");
    return [entry.slice(tab + 1), entry.slice(0, tab)];
  }));
  const localEntries = entries("HEAD"), upstreamEntries = entries(revision.out);
  const edited = changes.filter((c) => (c.status !== "A" || engineFiles.has(c.path))
    && localEntries.get(c.path) !== upstreamEntries.get(c.path)).map((c) => c.path);
  const extra = base.ok ? changes.filter((c) => c.status === "A" && !engineFiles.has(c.path)).map((c) => c.path)
    : names(["ls-files", "-z", "--", ".", ...DATA]).filter(path => !engineFiles.has(path));
  if (edited.length) {
    return { status: "edited", files: edited, message: `these engine files were changed in this copy, so an update could conflict:\n  ${edited.join("\n  ")}\nMove your changes into custom/ (themes, templates, catalog entries, pipeline numbers), or contribute them to the engine, then restore the files with \`git checkout ${target} -- <file>\`.` };
  }
  const incoming = git(["log", "--oneline", `HEAD..${revision.out}`], root).out.split("\n").filter(Boolean);
  if (previous === revision.out) return { status: "up-to-date", message: "already up to date", extra };
  if (!incoming.length) incoming.push(`switch engine to ${target} (${revision.out.slice(0, 10)})`);
  if (opts.dryRun) return { status: "dry-run", message: `${incoming.length} engine change(s) to merge`, incoming, extra, staged };
  const directory = git(["rev-parse", "--absolute-git-dir"], root);
  const before = git(["rev-parse", "HEAD"], root);
  if (!directory.ok || !before.ok) throw new Error("could not locate Git state for installation");
  const marker = join(directory.out, INSTALL_MARKER);
  writeFileSync(marker, JSON.stringify({ before: before.out, target: revision.out, channel }) + "\n", { mode: 0o600, flag: "wx" });
  const saved = unstage(staged, root);
  if ("error" in saved) {
    rmSync(marker);
    return { status: "dirty", files: staged, message: saved.error };
  }
  const excluded = [...DATA, ...extra.map(path => `:(exclude,literal)${path}`)];
  const failure = installEngine(root, revision.out, channel, excluded, { link: !base.ok, verify: !!opts.verify, automatic: !!opts.automatic });
  if (failure) {
    const result = failedMerge(root, saved, failure);
    if (!git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root).ok) rmSync(marker);
    return result;
  }
  const restageError = restage(saved, root);
  rmSync(marker);
  const depsChanged = git(["rev-parse", "HEAD:tools/package-lock.json"], root).out !== lockBefore;
  if (!base.ok) return { status: "linked", message: `linked to ${target}`, depsChanged, extra, staged, restageError };
  return { status: "updated", message: `merged ${incoming.length} engine change(s)`, incoming, depsChanged, extra, staged, restageError };
}

/** A failed post-merge step does not roll back the completed engine merge. */
function stepExit(step: string, result: ReturnType<typeof spawnSync>): number {
  if (result.status === 0 && !result.error && !result.signal) return 0;
  const reason = result.error?.message ?? (result.signal ? `signal ${result.signal}` : `exit ${result.status ?? "unknown"}`);
  console.error(`engine merge completed; ${step} did not pass (${reason})`);
  return result.status || 1;
}

/** Only the named private checkout can update itself. A clone of the engine or a separate
 * RESUMES_ROOT used for a preview must never change just because someone started a session. */
function privateCopy(root: string): boolean {
  const allowed = config(root, PRIVATE_REMOTE_KEY);
  const destination = git(["remote", "get-url", "--push", "--all", "origin"], root);
  return !!allowed && destination.ok && sameRepo(allowed, destination.out) && !sameRepo(allowed, upstreamUrl())
    && upstreamRemote(root)?.name !== "origin";
}

function publish(root: string): boolean {
  if (!autoPush(root)) return true;
  const destination = config(root, PRIVATE_REMOTE_KEY);
  if (!privateCopy(root) || (githubDestination(destination) && visibility(destination, root) !== "PRIVATE")) {
    console.error("Engine updated locally. Private origin could not be verified, so nothing was pushed.");
    return false;
  }
  const result = pushRecords(root);
  console.error(result.ok ? result.message : "Engine updated locally. Push failed: " + result.message);
  return result.ok;
}

export function automaticUpdate(): void {
  const root = repoRoot();
  if (!enabled(root) || !config(root, PRIVATE_REMOTE_KEY)) return;
  const age = Date.now() - Number(config(root, LAST));
  if (age >= 0 && age < DAY) return;
  if (notSaving(root) || git(["branch", "--show-current"], root).out !== "main" || !privateCopy(root)) return;
  const channel = selected(root);
  let result: UpdateResult;
  try {
    result = withCheckpointLock(root, () => updateFrom(root, { channel, verify: true, automatic: true }));
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("another worker is saving records")) throw error;
    console.error("Engine update deferred while another worker saves records.");
    return;
  }
  if (result.status === "busy") {
    console.error("Engine update deferred: " + result.message);
    return;
  }
  setting(root, LAST, String(Date.now()));
  if (result.status === "up-to-date") return;
  if (result.status !== "updated" || result.restageError) {
    console.error("Automatic update failed: " + result.message + ". Retry with ./resumes update.");
    if (notSaving(root) || existsSync(recoveryPath(root))) throw new Error("Git recovery required");
    return;
  }
  console.error(`Factloom ${channel}: ${result.message}. Reload AGENTS.md and the current skill before continuing.`);
  publish(root);
}

const command: Command = {
  name: "update",
  summary: "Update the engine, choose main or test, or manage automatic checks",
  usage: "resumes update [--dry-run] [--link] [--channel main|test] | resumes update --auto on|off | resumes update --status",
  run(argv) {
    const a = parseArgs(argv, ["dry-run", "link", "status"]);
    const root = repoRoot();
    if (a._.length || Object.keys(a.flags).some(k => !["dry-run", "link", "channel", "status", "auto"].includes(k))) throw new Error("see ./resumes help update");
    if (has(a, "auto") || has(a, "status")) {
      if (Object.keys(a.flags).length !== 1) throw new Error("use --auto or --status on its own");
      if (has(a, "auto")) {
        const value = flag(a, "auto");
        if (value !== "on" && value !== "off") throw new Error("--auto takes on or off");
        setting(root, AUTO, value);
        if (value === "on") setting(root, LAST, "0");
      }
      const eligible = config(root, ROLE_KEY) !== "engine" && privateCopy(root) && git(["branch", "--show-current"], root).out === "main";
      console.log(`channel ${selected(root)}, automatic updates ${enabled(root) ? "on" : "off"}, private push ${autoPush(root) ? "on" : "off"}`);
      if (!eligible) console.log("Automatic checks only run on main in a configured private copy.");
      return 0;
    }
    const channel = has(a, "channel") ? channelOf(flag(a, "channel") ?? "") : selected(root);
    const verify = sameCheckout(root, engineRoot());
    if (verify && !has(a, "dry-run") && config(root, ROLE_KEY) === "engine") throw new Error("Run update in your private copy. This checkout publishes the engine.");
    const r = withCheckpointLock(root, () => updateFrom(root, { dryRun: has(a, "dry-run"), link: has(a, "link"), channel, verify }));
    if (["no-remote", "dirty", "busy", "no-history", "edited", "conflict", "fetch-failed", "commit-failed"].includes(r.status)) { console.error(r.message); return 1; }
    if ("restageError" in r && r.restageError) {
      console.error(`${r.message}, but ${r.restageError}; verification was not run`);
      return 1;
    }
    console.log(r.message);
    if ("staged" in r && r.staged?.length) console.log(`${r.staged.length} record(s) staged for a commit ${r.status === "dry-run" ? "would be unstaged for the merge and staged again" : "were unstaged for the merge and staged again"}, so the merge holds only the engine`);
    if ("incoming" in r && r.incoming?.length) console.log(`  ${r.incoming.slice(0, 15).join("\n  ")}${r.incoming.length > 15 ? "\n  …" : ""}`);
    if ("extra" in r && r.extra?.length) console.log(`These files are outside people/ and custom/ but not part of the engine; move what you want to keep into custom/ and delete the rest:\n  ${r.extra.join("\n  ")}`);
    if (has(a, "dry-run")) return 0;
    if (has(a, "channel")) setting(root, CHANNEL, channel);
    if (verify) setting(root, LAST, String(Date.now()));
    if (r.status !== "updated" && r.status !== "linked") return 0;
    if (verify) return publish(root) ? 0 : 1;
    if ("depsChanged" in r && r.depsChanged) {
      console.log("dependencies changed; reinstalling");
      const installed = stepExit("dependency installation", spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: join(engineRoot(), "tools"), stdio: "inherit", shell: process.platform === "win32" }));
      if (installed) return installed;
    }
    // Fresh processes run the merged engine; this one still has the code from before the merge loaded.
    const checked = stepExit("repository check", spawnSync(process.execPath, [...process.execArgv, process.argv[1], "check"], { stdio: "inherit" }));
    if (checked) return checked;
    return stepExit("resume render check", spawnSync(process.execPath, [...process.execArgv, process.argv[1], "build-resumes", "--check"], { stdio: "inherit" }));
  },
};
export default command;
