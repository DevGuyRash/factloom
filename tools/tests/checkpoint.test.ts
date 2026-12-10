// Records commit themselves, whoever wrote them, and a commit that fails is made good by the next one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { answerEssentials, makeFixture, REAL_ROOT, verifyFixtureApplication } from "./helpers/fixture.ts";

type Fx = ReturnType<typeof makeFixture>;
type Out = { code: number | null; out: string; err: string };

/** A person's copy as a real Git repository, with one commit and commands run the way agents run them. */
function fixture(fn: (fx: Fx, cli: (args: string[], expected?: number) => Out, git: (...args: string[]) => string) => void) {
  return () => {
    const fx = makeFixture();
    answerEssentials(fx.root);
    const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root, NODE_NO_WARNINGS: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
    delete env.RESUMES_WORKER;
    const git = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${args.join(" ")}\n${r.stderr}`);
      return r.stdout.trim();
    };
    const cli = (args: string[], expected = 0) => {
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args], { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { code: r.status, out: r.stdout, err: r.stderr };
    };
    fx.write(".gitignore", "*.local.*\n*.lock\n");
    git("init", "-q", "-b", "main");
    for (const [k, v] of [["user.name", "Fixture"], ["user.email", "fixture@example.com"], ["commit.gpgsign", "false"]]) git("config", k, v);
    git("add", "-A");
    git("commit", "-qm", "start");
    try { fn(fx, cli, git); } finally { fx.cleanup(); }
  };
}
const p = ["--person", "pat-lee"];
const uncommitted = (git: (...args: string[]) => string) => git("status", "--porcelain", "--untracked-files=all");

test("a run's start, a sent application, and a run's end each commit every record, other workers' included", fixture((fx, cli, git) => {
  fx.write("people/pat-lee/applications/2026-01-02_left_behind/record.md", "---\ntype: application\nperson: pat-lee\ncompany: Left\nrole: Behind\nstatus: skipped\nupdated: 2026-01-02\n---\n\nWritten by another worker weeks ago.\n");
  const started = cli(["run", "start", "--worker", "chrome", ...p]);
  assert.match(started.out, /^people\/pat-lee\/runs\/\S+_chrome\.md\n$/, "stdout stays the run log's path");
  assert.match(started.err, /saved \d+ record file\(s\) to Git/);
  assert.equal(uncommitted(git), "");
  assert.match(git("log", "-1", "--format=%s"), /^chore\(records\): save \d+ files \(pat-lee \d+\)$/);

  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1", "--worker", "chrome", ...p]).out.trim();
  assert.notEqual(uncommitted(git), "", "not a commit for every command");
  verifyFixtureApplication(fx.root, dir);
  cli(["app", "submit", dir, "--worker", "chrome", ...p]);
  assert.equal(uncommitted(git), "", "a sent application is saved at once");
  cli(["run", "log", "--kind", "note", "one more", "--worker", "chrome", ...p]);
  cli(["run", "end", "--worker", "chrome", ...p]);
  assert.equal(uncommitted(git), "");
}));

test("while signing fails nothing is lost, staged, or repeated at every command, and one later save takes it all", fixture((fx, cli, git) => {
  git("config", "commit.gpgsign", "true");
  git("config", "gpg.program", fx.write("locked-signer", "#!/bin/sh\necho 'error: 1Password: failed to fill whole buffer' >&2\nexit 1\n"));
  spawnSync("chmod", ["+x", join(fx.root, "locked-signer")]);
  const head = git("rev-parse", "HEAD");
  const first = cli(["run", "start", ...p]).err;
  assert.match(first, /not saved to Git yet; they are safe on disk[\s\S]*could not be signed .*failed to fill whole buffer[\s\S]*Tell the person once/);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("diff", "--cached", "--name-only"), "", "nothing is left staged");
  assert.doesNotMatch(cli(["run", "log", "--kind", "note", "working", ...p]).err, /signed/, "not tried again at every command");
  assert.match(cli(["status", ...p]).out, /git: \d+ record file\(s\) not committed, the oldest from \S+; saving has failed since .*could not be signed/);
  const again = cli(["run", "end", ...p]).err;
  assert.match(again, /could not be signed/);
  assert.doesNotMatch(again, /Tell the person once/);

  git("config", "commit.gpgsign", "false");
  assert.match(cli(["checkpoint"]).out, /saved \d+ record file/);
  assert.doesNotMatch(uncommitted(git), /people/);
  assert.doesNotMatch(cli(["status", ...p]).out, /git: /);
}));

/** The repository's own hooks, run by this checkout's tools. */
function useRealHooks(fx: Fx, git: (...args: string[]) => string) {
  cpSync(join(REAL_ROOT, ".githooks"), join(fx.root, ".githooks"), { recursive: true });
  symlinkSync(join(REAL_ROOT, "tools"), join(fx.root, "tools"));
  git("config", "core.hooksPath", ".githooks");
}

test("a signer that fails once and then works loses no save", { skip: process.platform === "win32" }, fixture((fx, cli, git) => {
  const signer = fx.write("flaky-signer", `#!/bin/sh
if [ ! -e "${fx.root}/.git/asked" ]; then touch "${fx.root}/.git/asked"; echo 'error: 1Password: failed to fill whole buffer' >&2; exit 1; fi
cat > /dev/null; printf '\\n[GNUPG:] SIG_CREATED D\\n' >&2; echo signature
`);
  spawnSync("chmod", ["+x", signer]);
  git("config", "commit.gpgsign", "true");
  git("config", "gpg.program", signer);
  const err = cli(["run", "start", ...p]).err;
  assert.match(err, /saved \d+ record file/);
  assert.doesNotMatch(err, /not saved/);
  assert.match(git("cat-file", "commit", "HEAD"), /^gpgsig signature$/m);
}));

test("a save that was killed never stops the next one", { skip: process.platform === "win32" }, fixture((fx, cli, git) => {
  const note = (name: string) => fx.write(`people/pat-lee/notes/${name}.md`, "---\ntype: notes\nperson: pat-lee\n---\n\nNew.\n");
  const lock = join(fx.root, ".git/factloom-checkpoint.lock"), index = join(fx.root, ".git/index.lock");
  const gone = spawnSync("true").pid; // a process that has ended
  const left = (minutesAgo: number, pid = gone, host = hostname()) => {
    const at = new Date(Date.now() - minutesAgo * 60000);
    writeFileSync(lock, JSON.stringify({ host, pid, started: at.toISOString() }));
    writeFileSync(index, "");
    utimesSync(index, at, at);
  };
  note("one");
  git("add", "people/pat-lee/notes/one.md");
  left(20);
  assert.match(cli(["checkpoint"]).out, /saved 1 record file/);
  assert.deepEqual([existsSync(lock), existsSync(index), uncommitted(git)], [false, false, ""]);

  // Anyone else's lock is left alone: a process still running, another computer, or Git possibly still at it.
  note("two");
  for (const [minutes, pid, host] of [[20, process.pid, hostname()], [20, gone, "elsewhere"], [1, gone, hostname()]] as const) {
    left(minutes, pid, host);
    assert.notEqual(cli(["checkpoint"], 1).err, "");
    assert.deepEqual([existsSync(lock), existsSync(index)], [true, true]);
  }
}));

test("one file the check objects to stays behind with its real reason, and the rest are saved", { skip: process.platform === "win32" }, fixture((fx, cli, git) => {
  useRealHooks(fx, git);
  fx.write(".gitignore", "*.local.*\n*.lock\ntools\n.githooks\n");
  fx.write("people/pat-lee/notes/fine.md", "---\ntype: notes\nperson: pat-lee\n---\n\nNew.\n");
  fx.write("people/pat-lee/applications/2026-01-02_acme_designer/record.md", "---\ntype: application\nperson: pat-lee\ncompany: Acme\nrole: Designer\nstatus: skipped\nupdated: never\n---\n\nBroken date.\n");
  const out = cli(["checkpoint"]).out;
  assert.match(out, /saved 1 record file[\s\S]*left out until it is put right: .*acme_designer\/record\.md \(the repository check objects: .*date/);
  assert.doesNotMatch(out, /signed|signing/);
  assert.match(git("show", "--name-only", "--format=", "HEAD"), /notes\/fine\.md$/);
  fx.write("people/pat-lee/applications/2026-01-02_acme_designer/record.md", "---\ntype: application\nperson: pat-lee\ncompany: Acme\nrole: Designer\nstatus: skipped\nupdated: 2026-01-02\n---\n\nFixed.\n");
  assert.match(cli(["checkpoint"]).out, /saved 1 record file\(s\) to Git \(\w+\)\n$/);
}));

test("workers saving at the same moment neither fail nor report a failure", { skip: process.platform === "win32" }, fixture((fx, _cli, git) => {
  for (let i = 0; i < 20; i++) fx.write(`people/pat-lee/notes/n${i}.md`, "---\ntype: notes\nperson: pat-lee\n---\n\nNew.\n");
  const script = `for i in 1 2 3; do "${process.execPath}" "${join(REAL_ROOT, "tools/src/cli.ts")}" checkpoint & done; wait`;
  const r = spawnSync("sh", ["-c", script], { cwd: fx.root, encoding: "utf8", env: { ...process.env, RESUMES_ROOT: fx.root, NODE_NO_WARNINGS: "1" } });
  assert.doesNotMatch(r.stdout + r.stderr, /not saved/);
  assert.equal((r.stdout.match(/saved 20 record file/g) ?? []).length, 1, r.stdout);
  assert.equal(uncommitted(git), "");
}));

test("what Git cannot read is never called saved", fixture((fx, cli) => {
  fx.write("people/pat-lee/notes/n.md", "---\ntype: notes\nperson: pat-lee\n---\n\nNew.\n");
  writeFileSync(join(fx.root, ".git/index"), "broken");
  assert.match(cli(["checkpoint"], 1).err, /Git could not say what is uncommitted/);
  assert.match(cli(["status", ...p]).out, /git: .*Git could not say/);
}));

test("a file the privacy scan flags stays behind by name, and never stops the others", fixture((fx, cli, git) => {
  fx.write("people/pat-lee/notes/flagged.md", `---\ntype: notes\nperson: pat-lee\n---\n\nLives at ${["12", "Juniper", "Hollow", "Lane"].join(" ")}.\n`);
  fx.write("people/pat-lee/notes/fine.md", "---\ntype: notes\nperson: pat-lee\n---\n\nPrefers mornings.\n");
  assert.match(cli(["checkpoint"]).out, /saved 1 record file[\s\S]*left out until it is put right: .*notes\/flagged\.md \(the privacy scan flags it/);
  assert.match(cli(["status", ...p]).out, /git: 1 record file\(s\) not committed, the oldest from \S+; left out until put right: .*flagged\.md/);
  assert.equal(uncommitted(git), "?? people/pat-lee/notes/flagged.md");
}));

test("an employer's address in its own record is no finding; the person's home address there still is", fixture((fx, cli, git) => {
  const [office, home] = [["900", "Larkspur", "Mill", "Road"].join(" "), ["12", "Juniper", "Hollow", "Lane"].join(" ")];
  const record = (name: string, address: string, body = "") => fx.write(`people/pat-lee/applications/2026-01-02_${name}_role/record.md`, `---\ntype: application\nperson: pat-lee\ncompany: ${name}\nrole: Role\nstatus: skipped\nupdated: 2026-01-02\naddress_of_record:\n  address: ${address}\n---\n\n${body}\n`);
  fx.write("people/pat-lee/private.local.md", `---\ntype: private\nperson: pat-lee\n---\n\n### contact.address\n- Answer: ${home}, Phoenix, AZ\n`);
  record("office", office, `Verified at ${office}.`);
  record("mistake", home);
  record("other", office, `Interview at ${["44", "Other", "Street"].join(" ")}.`);
  assert.match(cli(["checkpoint"]).out, /saved 1 record file/);
  assert.deepEqual(uncommitted(git).split("\n").map((l) => l.match(/_(\w+)_role/)![1]).sort(), ["mistake", "other"]);
}));

test("other changes and their staging are left as they were", fixture((fx, cli, git) => {
  fx.write("shared/pipeline.yaml", "follow_up_days: 9\n");
  git("add", "shared/pipeline.yaml");
  fx.write("AGENTS.md", "# edited, not staged\n");
  fx.write("people/pat-lee/notes/n.md", "---\ntype: notes\nperson: pat-lee\n---\n\nNew.\n");
  fx.write("people/pat-lee/resumes/source/facts.yaml", "half: edited\n");
  const facts = join(fx.root, "people/pat-lee/resumes/source/facts.yaml");
  cli(["onboarding", "answer", "comp.minimum", "$70,000", "--save", ...p]);
  assert.deepEqual(uncommitted(git).split("\n").sort(), ["?? people/pat-lee/resumes/source/facts.yaml", "A  shared/pipeline.yaml", "M AGENTS.md"].sort(), "a resume file waits for a run's start or end");
  cli(["run", "start", ...p]);
  assert.match(uncommitted(git), /facts\.yaml/, "and there too while someone may be editing it");
  const hourAgo = new Date(Date.now() - 3600000);
  utimesSync(facts, hourAgo, hourAgo);
  cli(["run", "end", ...p]);
  assert.deepEqual(uncommitted(git).split("\n").sort(), ["A  shared/pipeline.yaml", "M AGENTS.md"].sort());
}));

test("nothing is committed in an engine checkout, off a branch, in the middle of a merge, or when turned off", fixture((fx, cli, git) => {
  fx.write("people/pat-lee/notes/n.md", "---\ntype: notes\nperson: pat-lee\n---\n\nNew.\n");
  const head = git("rev-parse", "HEAD");
  const untouched = (why: RegExp) => {
    assert.match(cli(["checkpoint"], 1).err, why);
    cli(["onboarding", "answer", "comp.minimum", "$70,000", ...p]);
    assert.equal(git("rev-parse", "HEAD"), head);
  };
  git("config", "factloom.role", "engine");
  untouched(/engine checkout/);
  git("config", "--unset", "factloom.role");
  git("checkout", "-q", "--detach");
  untouched(/no branch is checked out/);
  assert.match(cli(["status", ...p]).out, /git: \d+ record file\(s\) not committed, the oldest from \S+: no branch is checked out/);
  assert.match(cli(["run", "start", ...p]).err, /records are not being saved to Git: no branch is checked out/);
  git("checkout", "-q", "main");
  writeFileSync(join(fx.root, ".git/MERGE_HEAD"), `${head}\n`);
  untouched(/merge, rebase, or cherry-pick is unfinished/);
  rmSync(join(fx.root, ".git/MERGE_HEAD"));
  fx.write("custom/pipeline.yaml", "checkpoint_minutes: 0\n");
  cli(["run", "start", "--takeover", ...p]);
  assert.equal(git("rev-parse", "HEAD"), head);
}));

test("runs push only on the owner's word, and only past the guard to a private repository", { skip: process.platform === "win32" }, fixture((fx, cli, git) => {
  const bare = `${fx.root}-private.git`;
  spawnSync("git", ["init", "-q", "--bare", bare]);
  try {
    git("remote", "add", "origin", bare);
    git("push", "-q", "origin", "main");
    const pushed = () => spawnSync("git", ["--git-dir", bare, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();
    const before = pushed();
    cli(["run", "start", ...p]);
    assert.equal(pushed(), before, "nobody said yes");
    assert.match(cli(["status", ...p]).out, /1 commit\(s\) only on this computer \(checkpoint --push sends them/);
    assert.match(cli(["checkpoint", "--auto-push", "maybe"], 1).err, /takes on or off/);
    cli(["checkpoint", "--auto-push", "on"]);
    assert.match(cli(["run", "end", ...p]).err, /not pushed, and nothing is lost: the push guard is not on/);
    assert.equal(pushed(), before);

    useRealHooks(fx, git);
    cli(["run", "start", ...p]);
    assert.match(cli(["run", "end", ...p]).err, /not pushed, and nothing is lost: .*(?:guard|private)/, "an unverified destination is refused");
    assert.equal(pushed(), before);
    cli(["guard", "allow", "origin", "--force"]);
    cli(["run", "start", ...p]);
    assert.equal(pushed(), git("rev-parse", "HEAD"));
    cli(["checkpoint", "--auto-push", "off"]);
    const sent = pushed();
    cli(["run", "end", ...p]);
    assert.equal(pushed(), sent);
  } finally { rmSync(bare, { recursive: true, force: true }); }
}));

test("clearing out closes what is old and never sent, and nothing that may have been or still has time", fixture((fx, cli, git) => {
  const day = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA");
  const app = (name: string, age: number, fields: string) => {
    const path = fx.write(`people/pat-lee/applications/${day(-age)}_${name}_role/record.md`, `---\ntype: application\nperson: pat-lee\ncompany: ${name}\nrole: Role\nurl: https://${name}.example/1\nupdated: "${day(-age)}"\n${fields}\n---\n`);
    const then = new Date(Date.now() - age * 86400000);
    utimesSync(path, then, then);
  };
  app("oldheld", 40, "status: blocked");
  app("olddraft", 40, "status: drafted");
  app("recent", 10, "status: blocked");
  app("clicked", 40, "status: blocked\nsubmit_clicked: 2026-01-01T10:00:00-07:00");
  app("deadline", 40, `status: blocked\ndue: "${day(3)}"`);
  app("queuedate", 40, "status: drafted");
  app("sent", 40, `status: submitted\napplied: "${day(-40)}"`);
  fx.write("people/pat-lee/queue.md", `---\ntype: queue\nperson: pat-lee\nitems:\n  - { url: "https://q1.example/1", found: "${day(-40)}", status: queued }\n  - { url: "https://q2.example/1", found: "${day(-5)}", status: queued }\n  - { url: "https://queuedate.example/1", found: "${day(-40)}", status: in-progress, closes: "${day(3)}" }\n  - { url: "https://olddraft.example/1", found: "${day(-40)}", status: in-progress }\n---\n`);
  const statuses = () => Object.fromEntries(["oldheld", "olddraft", "recent", "clicked", "deadline", "queuedate", "sent"].map((n) => {
    const file = git("ls-files", "-o", "-c", "--exclude-standard", "people/pat-lee/applications").split("\n").find((f) => f.includes(`_${n}_`))!;
    return [n, readFileSync(join(fx.root, file), "utf8").match(/^status: (\S+)/m)![1]];
  }));
  const before = statuses();
  assert.match(cli(["queue", "clear", "--older-than", "30", "--dry-run", ...p]).out, /would close 2 application\(s\), 1 queued posting\(s\); 1 whose submit was clicked stay open/);
  assert.deepEqual(statuses(), before);
  cli(["queue", "clear", "--older-than", "30", ...p]);
  assert.deepEqual(statuses(), { ...before, oldheld: "skipped", olddraft: "skipped" });
  const queue = readFileSync(join(fx.root, "people/pat-lee/queue.md"), "utf8");
  assert.match(queue, /q1\.example\/1\n[\s\S]*?outcome: skipped[\s\S]*q2\.example\/1\n[\s\S]*?status: queued[\s\S]*queuedate\.example\/1\n[\s\S]*?status: in-progress[\s\S]*olddraft\.example\/1\n[\s\S]*?status: done/);
  assert.match(cli(["queue", "clear", ...p], 1).err, /needs --all, or --older-than/);
  assert.ok(existsSync(join(fx.root, "people/pat-lee/queue.md")));
}));
