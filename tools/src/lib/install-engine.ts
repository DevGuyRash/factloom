// Install the selected engine tree even on a switch back to an ancestor. A regular merge would
// retain test-only files. Join histories when needed and record the installed revision for clones.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git.ts";
import { listPeople } from "./repo.ts";

// Checking a large private copy can take several minutes on a busy disk. The commit
// runs the repository check again in the pre-commit hook before it asks for a signature.
const CHECK_TIMEOUT_MS = 5 * 60_000;
const packages = ["package.json", "package-lock.json"];

/** Keep the live manifest and modules together while npm works. */
function prepareDependencies(root: string, revision: string): string | undefined {
  const changes = git(["diff", "--name-only", "HEAD", revision, "--", ...packages.map(name => "tools/" + name)], root);
  if (!changes.ok) throw new Error(changes.err);
  if (!changes.out) return;
  const temp = mkdtempSync(join(root, "tools", ".dependencies.local-"));
  try {
    for (const name of packages) {
      const file = git(["show", revision + ":tools/" + name], root);
      if (!file.ok) throw new Error(file.err);
      writeFileSync(join(temp, name), file.out);
    }
    const ci = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: temp, stdio: "inherit", shell: process.platform === "win32", timeout: 120_000 });
    if (ci.status !== 0) throw new Error("dependency installation failed");
    return temp;
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

function validate(root: string, automatic: boolean) {
  const run = (args: string[], prompt = false) => {
    const r = spawnSync(process.execPath, [...process.execArgv, join(root, "tools/src/cli.ts"), ...args], {
      cwd: root, stdio: prompt ? ["ignore", "pipe", "ignore"] : "inherit", timeout: CHECK_TIMEOUT_MS,
    });
    if (r.status !== 0 || (prompt && !r.stdout.toString().trim())) throw new Error(args.slice(0, 2).join(" ") + " failed");
  };
  run(["check"]);
  for (const person of listPeople(root)) {
    for (const name of ["batch-prompt", "automation-prompt"]) {
      run(["template", name, "--person", person, "--set", "worker=preview", "--set", "bound=preview"], true);
    }
  }
  run(["build-resumes", automatic ? "--check" : "--report"]);
}

type InstallOptions = { link: boolean; verify: boolean; automatic: boolean };
export function installEngine(root: string, revision: string, channel: string, excluded: string[], opts: InstallOptions): string | undefined {
  const patch = spawnSync("git", ["diff", "--binary", "--full-index", "--no-renames", "--no-textconv", "--no-ext-diff",
    "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "HEAD", revision, "--", ".", ...excluded], { cwd: root, maxBuffer: 1 << 30 });
  if (patch.status !== 0) return patch.error?.message || patch.stderr.toString() || "engine comparison failed";
  const apply = (...args: string[]) => {
    if (!patch.stdout.length) return;
    const r = spawnSync("git", ["apply", "--index", "--whitespace=nowarn", ...args], { cwd: root, input: patch.stdout });
    if (r.status !== 0) throw new Error(r.error?.message || r.stderr.toString() || "could not apply the engine files");
  };
  const tools = join(root, "tools"), modules = join(tools, "node_modules");
  let temp: string | undefined, swapped = false, applied = false;
  // The shell launcher checks dependencies before the CLI takes its lock. Reuse its bootstrap
  // marker for the short swap so a second launcher never tries a first install in the gap.
  const swap = (work: () => void) => {
    if (!temp) return work();
    const marker = join(tools, ".resumes-bootstrap.tmp");
    mkdirSync(marker);
    try { work(); } finally { rmdirSync(marker); }
  };
  try {
    if (opts.verify) temp = prepareDependencies(root, revision);
    const merge = git(["merge", "--no-ff", "--no-commit", "-s", "ours", ...(opts.link ? ["--allow-unrelated-histories"] : []), revision], root);
    if (!merge.ok) throw new Error(merge.err || "could not join engine history");
    swap(() => {
      apply();
      applied = true;
      if (temp) {
        renameSync(modules, join(temp, "previous"));
        swapped = true;
        renameSync(join(temp, "node_modules"), modules);
      }
    });
    if (opts.verify) validate(root, opts.automatic);
    const records = git(["diff", "--cached", "--name-only", "--", "people", "custom"], root);
    if (!records.ok || records.out) throw new Error("record staging changed during the update");
    const commit = git(["commit", "--allow-empty", "-m", `Update factloom from ${channel}`, "-m", `Factloom-Engine: ${revision}`], root, undefined, CHECK_TIMEOUT_MS + 90_000);
    if (!commit.ok) throw new Error(commit.err || "engine commit failed");
  } catch (e) {
    // Reverse only our patch. A failed reversal must retain the recovery marker and backups.
    if (applied) swap(() => {
      if (temp && swapped) {
        rmSync(modules, { recursive: true, force: true });
        renameSync(join(temp, "previous"), modules);
      }
      apply("--reverse");
    });
    if (temp) rmSync(temp, { recursive: true, force: true });
    return String(e);
  }
  if (temp) rmSync(temp, { recursive: true, force: true });
}
