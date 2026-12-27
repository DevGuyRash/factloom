// An activation starts from a short brief; an employer is verified once, not once per application.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { listRuns, runsDir, tryStartRun } from "../src/lib/runlog.ts";
import { employerRoute } from "../src/lib/verified-employers.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: (args: string[], expected?: number) => { out: string; err: string }) => void) {
  return () => {
    const fx = makeFixture();
    const cli = (args: string[], expected = 0) => {
      const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root };
      delete env.RESUMES_WORKER;
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    try { fn(fx, cli); } finally { fx.cleanup(); }
  };
}

const state = (cli: (args: string[]) => { out: string }, dir: string) => cli(["risk", "show", dir]).out.split("\n")[0].match(/scam review: ([a-z-]+)/)?.[1];

test("an employer verified once clears later applications on its own routes only, and a confirmed scam withdraws it", fixture((fx, cli) => {
  const create = (role: string, url: string, posting?: string) => cli(["app", "new", "--company", "Acme", "--role", role, "--url", url, ...(posting ? ["--posting-file", posting] : [])]).out.trim();
  const first = create("Analyst", "https://boards.greenhouse.io/acme/jobs/1");
  assert.equal(state(cli, first), "needs-review");
  cli(["risk", "resolve", first, "cleared", "--official-url", "https://acme.example/careers", "--trusted-domains", "boards.greenhouse.io", "--source", "The official careers page links this board", "--reason", "Verified"]);
  assert.match(readFileSync(join(fx.root, "custom/companies/acme.md"), "utf8"), /verification:\n  official_url: https:\/\/acme\.example\/careers\n  routes:\n    - route: boards\.greenhouse\.io\/acme\n      verified_at: /);

  assert.equal(state(cli, create("Engineer", "https://boards.greenhouse.io/acme/jobs/2")), "cleared", "the same employer page");
  assert.equal(state(cli, create("Manager", "https://acme.example/careers/4")), "cleared", "the employer's own site");
  assert.equal(state(cli, create("Clerk", "https://boards.greenhouse.io/acme-hiring/jobs/3")), "needs-review", "another page on the shared applicant system");
  const bad = fx.write("bad.txt", "Remote clerk. We will mail you a check; deposit it and purchase equipment from our vendor.\n");
  const suspicious = create("Remote Clerk", "https://boards.greenhouse.io/acme/jobs/9", bad);
  assert.equal(state(cli, suspicious), "needs-review", "the posting's own warning signs still hold it");

  cli(["risk", "resolve", suspicious, "confirmed-scam", "--source", "The employer says it never posted this", "--reason", "Impersonation"]);
  assert.equal(state(cli, create("Director", "https://boards.greenhouse.io/acme/jobs/10")), "needs-review", "a confirmed scam under the name withdraws the verification");
}));

test("verifying one route never renews another: each is trusted from its own verification", fixture((fx, cli) => {
  const create = (role: string, url: string) => cli(["app", "new", "--company", "Acme", "--role", role, "--url", url]).out.trim();
  const verify = (dir: string, host: string) => cli(["risk", "resolve", dir, "cleared", "--official-url", "https://acme.example/careers", "--trusted-domains", host, "--source", "The official careers page links this board", "--reason", "Verified"]);
  verify(create("Analyst", "https://boards.greenhouse.io/acme/jobs/1"), "boards.greenhouse.io");
  const dossier = join(fx.root, "custom/companies/acme.md");
  const old = new Date(Date.now() - 91 * 86400000).toISOString();
  fx.write("custom/companies/acme.md", readFileSync(dossier, "utf8").replace(/verified_at: .*/g, `verified_at: ${old}`));
  assert.equal(state(cli, create("Engineer", "https://boards.greenhouse.io/acme/jobs/2")), "needs-review", "91 days: past the 90");
  verify(create("Manager", "https://jobs.lever.co/acme/3"), "jobs.lever.co");
  assert.equal(state(cli, create("Clerk", "https://jobs.lever.co/acme/4")), "cleared");
  assert.equal(state(cli, create("Director", "https://boards.greenhouse.io/acme/jobs/5")), "needs-review", "the older route still needs its own verification");

  // A verification saved with one date for all its routes does not say when each was verified.
  fx.write("custom/companies/acme.md", readFileSync(dossier, "utf8").replace(/  routes:\n(?: {4}.*\n)+/, "  routes:\n    - boards.greenhouse.io/acme\n    - jobs.lever.co/acme\n"));
  assert.equal(state(cli, create("Planner", "https://jobs.lever.co/acme/6")), "needs-review");
}));

test("run start prints a brief, and says when the person's answers changed since the last batch", fixture((_fx, cli) => {
  const first = cli(["run", "start", "--worker", "chrome"]);
  assert.match(first.out.trim(), /^people\/pat-lee\/runs\/\S+_chrome\.md$/, "stdout stays the run log's path");
  assert.match(first.err, /since the last batch:\n  first: nothing can be sent until consent\.standing-approval is answered; ask for it first\n  the day's summary has not gone out: once its hour has come, the daily steps [^\n]*\n  queue 0 open; searches due 0; to work again now 0 of 0 held;/);
  cli(["run", "end", "--worker", "chrome"]);
  cli(["onboarding", "answer", "comp.minimum", "$70,000"]);
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /the person's answers changed since the last batch: read people\/pat-lee\/session\.local\.md/);
}));

const queueFile = "people/pat-lee/queue.md";
const queue = (items: string) => `---\ntype: queue\nperson: pat-lee\nitems: ${items}\n---\n`;
const start = ["run", "start", "--worker", "chrome"];

test("an unreadable brief opens no log; repairing the queue permits an ordinary retry", fixture((fx, cli) => {
  fx.write(queueFile, queue("["));
  const failed = cli(start, 1);
  assert.ok(failed.err.trim(), "the read failure is reported");
  const runs = join(fx.root, "people/pat-lee/runs");
  const logs = existsSync(runs) ? readdirSync(runs).filter((f) => f.endsWith(".md")) : [];
  assert.deepEqual({ stdout: failed.out, logs }, { stdout: "", logs: [] });

  fx.write(queueFile, queue("[]"));
  const retry = cli(start);
  assert.match(readFileSync(join(fx.root, retry.out.trim()), "utf8"), /^status: running$/m);
  assert.match(retry.err, /since the last batch:\n[\s\S]*  queue 0 open/);
}));

test("active-run refusal takes precedence; a bad brief cannot take over or reopen a log", fixture((fx, cli) => {
  const path = join(fx.root, cli(start).out.trim());
  const running = readFileSync(path, "utf8");
  fx.write(queueFile, queue("["));
  assert.match(cli(start, 1).err, /a run log is still open/);
  const takeover = cli([...start, "--takeover"], 1);
  assert.equal(readFileSync(path, "utf8"), running, "a failed takeover does not change or append to the active log");
  assert.equal(takeover.out, "");

  cli(["run", "end", "--worker", "chrome"]);
  const finished = readFileSync(path, "utf8");
  assert.equal(cli(start, 1).out, "");
  assert.equal(readFileSync(path, "utf8"), finished, "a failed restart leaves the finished log untouched");
}));

test("a breaker refusal still reports its pending alert when the brief is unreadable", fixture((fx, cli) => {
  for (let i = 0; i < 3; i++) cli(["run", "log", "--worker", "chrome", "--kind", "error", "--capability", "browser", "Synthetic connection failure"]);
  cli(["run", "end", "--worker", "chrome"]);
  fx.write(queueFile, queue("["));
  const refused = cli(start, 1);
  assert.equal(refused.out, "");
  assert.match(refused.err, /backing off until/);
  assert.match(refused.err, /Notification pending/);
}));

test("an activation that loses admission during a failed brief reports the other worker activation", fixture((fx) => {
  const person = "pat-lee", worker = "chrome";
  let prepares = 0, unlocked = false, competingPath = "", original = "";
  const result = tryStartRun(person, 15, { prepare: () => {
    prepares++;
    unlocked = !existsSync(join(runsDir(person, fx.root), ".write.local.lock"));
    const competing = tryStartRun(person, 15, false, fx.root, worker);
    assert.ok(competing.started);
    competingPath = competing.path;
    original = readFileSync(competingPath, "utf8");
    throw new Error("fixture brief failed after a concurrent start");
  } }, fx.root, worker);
  assert.equal(prepares, 1);
  assert.ok(unlocked, "the brief does not monopolize the person's log lock");
  assert.ok("active" in result);
  assert.equal(result.active.path, competingPath);
  assert.deepEqual(listRuns(person, fx.root), [competingPath]);
  assert.equal(readFileSync(competingPath, "utf8"), original);
}));

test("an employer route keeps the employer's page on shared applicant systems", () => {
  assert.equal(employerRoute("https://boards.greenhouse.io/Acme/jobs/1"), "boards.greenhouse.io/acme");
  assert.equal(employerRoute("https://acme.wd1.myworkdayjobs.com/en-US/careers"), "acme.wd1.myworkdayjobs.com/en-us");
  assert.equal(employerRoute("https://acme.example/"), "acme.example");
  assert.equal(employerRoute("not a url"), undefined);
});
