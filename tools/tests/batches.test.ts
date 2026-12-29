// A run is worked in batches, each by a fresh agent: the records carry it from one to the next, the commands say when
// a batch is complete, and the person's usage limit pauses it between batches.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { answerEssentials, makeFixture, REAL_ROOT, verifyFixtureApplication } from "./helpers/fixture.ts";

type Cli = (args: string[], expected?: number, env?: NodeJS.ProcessEnv) => { out: string; err: string };
const PERSON = "people/pat-lee";

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: Cli) => void) {
  return () => {
    const fx = makeFixture();
    const cli: Cli = (args, expected = 0, extra = {}) => {
      const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root, ...extra };
      delete env.RESUMES_WORKER;
      if (!("CODEX_THREAD_ID" in extra)) delete env.CODEX_THREAD_ID;
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    try { fn(fx, cli); } finally { fx.cleanup(); }
  };
}

const queue = (cli: Cli, names: string[]) => { for (const n of names) cli(["queue", "add", "--url", `https://jobs.example/${n}`, "--company", n, "--role", "Analyst"]); };
const capture = (cli: Cli, name: string) => cli(["app", "new", "--company", name, "--role", "Analyst", "--url", `https://jobs.example/${name}`, "--worker", "chrome"]).out.trim();
const hold = (cli: Cli, name: string) => cli(["app", "hold", capture(cli, name), "--reason", "the page fails", "--tried", "reloaded it", "--kind", "site", "--worker", "chrome"]);
const answer = (cli: Cli, id: string, text: string) => cli(["onboarding", "answer", id, text]);
/** Settings of this repository, ahead of the engine's. */
const settings = (fx: ReturnType<typeof makeFixture>, yaml: string) => fx.write("custom/pipeline.yaml", yaml);
const runLog = (fx: ReturnType<typeof makeFixture>) => join(fx.root, PERSON, "runs", readdirSync(join(fx.root, PERSON, "runs")).filter((f) => f.endsWith(".md"))[0]);

test("a full batch hands out nothing more, and the next one goes on with what is left, without onboarding or applying twice", fixture((fx, cli) => {
  settings(fx, "batch_applications: 2\n");
  answerEssentials(fx.root);
  cli(["onboarding", "start"]);
  queue(cli, ["acme", "beta", "gamma", "delta"]);
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /this batch: up to 2 applications submitted or held or 45 minutes/);

  const sent = capture(cli, "acme");
  verifyFixtureApplication(fx.root, sent);
  cli(["app", "submitting", sent, "--no-resume", "no resume here", "--no-letter", "no field for it", "--worker", "chrome"]);
  cli(["app", "submit", sent, "--confirmation", "Thank you", "--worker", "chrome"]);
  cli(["queue", "skip", "--url", "https://jobs.example/delta", "--reason", "contract only", "--worker", "chrome"]);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /beta|gamma/, "a skipped posting does not count toward the batch");
  hold(cli, "beta");

  for (const command of ["queue", "searches"]) {
    const over = cli([command, "next", "--worker", "chrome"]).out;
    assert.match(over, /^this batch is complete \(2 applications finished\): finish what you have in hand, then `run end`/);
    assert.doesNotMatch(over, /gamma/);
  }
  const session = readFileSync(join(fx.root, PERSON, "session.local.md"), "utf8");
  const end = cli(["run", "end", "--worker", "chrome"]);
  assert.match(end.out, /this batch: 1 submitted, 1 held, 1 skipped in \d+ min/);
  assert.match(end.err, /left for the next batch: 1 to work\. Start it in a fresh conversation/);

  // The next batch: another agent that knows nothing but the records.
  cli(["run", "start", "--worker", "chrome"]);
  const next = cli(["queue", "next", "--count", "9", "--worker", "chrome"]).out;
  assert.match(next, /gamma/);
  assert.doesNotMatch(next, /acme|beta|delta/, "what the last batch settled stays settled");
  assert.equal(readFileSync(join(fx.root, PERSON, "session.local.md"), "utf8"), session, "the answers carry over untouched");
  cli(["app", "new", "--company", "acme", "--role", "Analyst", "--url", "https://jobs.example/acme", "--worker", "chrome"], 1);
  assert.match(cli(["status"]).out, /beta/, "the hold is still there");
  assert.match(cli(["run", "end", "--worker", "chrome"]).out, /this batch: 0 submitted, 0 held, 0 skipped/, "a batch counts only its own");
}));

test("a batch ends by time too, a conversation taking over its own keeps it, and work without run start has none", fixture((fx, cli) => {
  settings(fx, "batch_applications: 1\n");
  queue(cli, ["acme", "beta", "gamma"]);
  hold(cli, "acme");
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /beta/, "no batch was opened");
  cli(["run", "end", "--worker", "chrome"]);

  cli(["run", "start", "--worker", "chrome"]);
  hold(cli, "beta");
  cli(["run", "start", "--takeover", "--worker", "chrome"]);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /this batch is complete/, "the same conversation is still in its batch");
  cli(["run", "end", "--worker", "chrome"]);

  settings(fx, "batch_applications: 0\nbatch_minutes: 30\n");
  cli(["run", "start", "--worker", "chrome"]);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /gamma/);
  writeFileSync(runLog(fx), readFileSync(runLog(fx), "utf8").replace(/batch_started: \S+/, `batch_started: ${new Date(Date.now() - 31 * 60000).toISOString()}`));
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /this batch is complete \(31 minutes\)/);
}));

test("the person's usage limit pauses the run between batches, says so once, and lets it go on when the allowance starts over", fixture((fx, cli) => {
  queue(cli, ["acme", "beta"]);
  answer(cli, "prefs.usage-limit", "Stop at 60% of the allowance");
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /their usage limit of 60% can't be checked: this host shows commands no usage/);
  hold(cli, "acme");
  assert.match(cli(["run", "end", "--used", "58", "--worker", "chrome"]).out, /this batch: 0 submitted, 1 held, 0 skipped in \d+ min; allowance used 58%/);

  const paused = cli(["run", "start", "--used", "61%", "--worker", "chrome"], 1).err;
  assert.match(paused, /paused: 61% of the allowance is used and their limit is 60%[\s\S]*run is over until they ask for it again: record that for every worker[\s\S]*remove every schedule[\s\S]*Tell the person this once, and that asking for the run again starts it again/);
  assert.match(cli(["run", "start", "--used", "62", "--worker", "chrome"], 1).err, /They were told already: end quietly/);
  assert.match(cli(["run", "start", "--used", "4", "--worker", "chrome"]).err, /queue 1 open/, "the work waited");
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /beta/);
  cli(["run", "end", "--worker", "chrome"]);
  assert.match(cli(["run", "start", "--used", "lots", "--worker", "chrome"], 1).err, /--used takes the percentage/);
}));

test("on a host that keeps its usage in files the limit is read there, with the time it starts over", fixture((fx, cli) => {
  answer(cli, "prefs.usage-limit", "60%");
  const event = (used: number, resets: number) => `${JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: null, rate_limits: { primary: { used_percent: used, window_minutes: 10080, resets_at: Math.floor(resets / 1000) }, secondary: null } } })}\n`;
  const later = Date.now() + 3 * 86400000, file = "codex/sessions/2026/01/02/rollout-2026-01-02T03-04-05-abc.jsonl";
  const env = { CODEX_THREAD_ID: "abc", CODEX_HOME: join(fx.root, "codex") };
  fx.write(file, event(20, later) + event(72.5, later) + '{"type":"other"}\n');
  const day = new Date(later).toLocaleDateString("en-CA");
  assert.match(cli(["run", "start", "--worker", "chrome"], 1, env).err, new RegExp(`72\\.5% of the allowance is used and their limit is 60%; it starts over at ${day}T`));
  fx.write(file, event(72.5, Date.now() - 1000));
  assert.match(cli(["run", "start", "--worker", "chrome"], 0, env).err, /can't be checked/, "an allowance that has started over since says nothing about now");
  cli(["run", "end", "--worker", "chrome"]);
  fx.write(file, "not json\n");
  cli(["run", "start", "--worker", "chrome"], 0, env);
}));

test("the limit is noticed at the end of the batch that reaches it, and a stop holds for whoever starts next until the person asks again", fixture((fx, cli) => {
  queue(cli, ["acme", "beta"]);
  answer(cli, "prefs.run-schedule", "Every 15 minutes");
  answer(cli, "prefs.usage-limit", "60%");
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /pass it to every `run start` and `run end`/, "an unchecked start opens one batch, not two");
  const end = cli(["run", "end", "--used", "61", "--worker", "chrome"]).err;
  assert.match(end, /61% of the allowance is used and their limit is 60%[\s\S]*run is over until they ask for it again[\s\S]*remove every schedule/);
  assert.doesNotMatch(end, /left for the next batch/);
  answer(cli, "prefs.run-schedule", "Stopped at the usage limit; was every 15 minutes");
  // A schedule nobody could remove starts one more after the allowance has started over.
  for (const worker of ["chrome", "brave"]) assert.match(cli(["run", "start", "--used", "2", "--worker", worker], 1).err, /^stopped: the run is stopped until they ask for it again[\s\S]*Start no batch\. Remove the schedule/);
  answer(cli, "prefs.run-schedule", "Every 15 minutes");
  // An end that cannot see the share says so, and one after a stop sends nobody on to another batch.
  cli(["run", "start", "--used", "59", "--worker", "chrome"]);
  assert.match(cli(["run", "end", "--worker", "chrome"]).err, /can't be checked[\s\S]*If it is reached now: Their run is over/);
  cli(["run", "start", "--used", "59", "--worker", "chrome"]);
  answer(cli, "prefs.run-schedule", "Stopped; was every 15 minutes");
  const halted = cli(["run", "end", "--used", "59", "--worker", "chrome"]).err;
  assert.match(halted, /the run is stopped until they ask for it again[^\n]*Start no other batch/);
  assert.doesNotMatch(halted, /left for the next batch/);
  answer(cli, "prefs.run-schedule", "Every 15 minutes");
  cli(["worker", "set", "brave", "--answer", "prefs.run-schedule=Stopped; was every 30 minutes"]);
  assert.match(cli(["run", "start", "--used", "2", "--worker", "brave"], 1).err, /^stopped: /);
  assert.match(cli(["run", "start", "--used", "2", "--worker", "chrome"]).err, /queue 2 open/, "stopping one leaves the other at work");
  cli(["run", "end", "--worker", "chrome"]);
  cli(["worker", "set", "brave", "--answer", "prefs.run-schedule=every 30 minutes"]);
  answer(cli, "prefs.run-schedule", "Stopped; was every 15 minutes");
  assert.match(cli(["run", "start", "--used", "2", "--worker", "brave"], 1).err, /^stopped: /, "a stop for everyone reaches a worker with its own schedule");

  const profile = join(fx.root, PERSON, "profile.md");
  writeFileSync(profile, readFileSync(profile, "utf8").replace("apply: enabled", "apply: disabled"));
  assert.match(cli(["run", "start", "--worker", "chrome"], 1).err, /^stopped: their profile turns applying off/);
}));

test("hours the person keeps free are read before a batch opens or changes anything", fixture((fx, cli) => {
  const logs = () => readdirSync(join(fx.root, PERSON, "runs")).length;
  cli(["run", "start", "--worker", "chrome"]);
  cli(["run", "end", "--worker", "chrome"]);
  answer(cli, "prefs.active-hours", "Weekdays 9 to 17, Phoenix time");
  queue(cli, ["acme"]);
  const before = [logs(), readFileSync(join(fx.root, PERSON, "queue.md"), "utf8")];
  assert.match(cli(["run", "start", "--worker", "chrome"], 1).err, /^not started yet: [^\n]*"Weekdays 9 to 17, Phoenix time"[^\n]*it is \w[^\n]*--hours-ok[^\n]*start no batch, change nothing/);
  assert.deepEqual([logs(), readFileSync(join(fx.root, PERSON, "queue.md"), "utf8")], before);
  assert.match(cli(["run", "start", "--hours-ok", "--worker", "chrome"]).err, /queue 1 open/);
}));

const submitting = (cli: Cli, dir: string, expected = 0) => cli(["app", "submitting", dir, "--no-resume", "no resume here", "--no-letter", "no field for it", "--worker", "chrome"], expected);

test("a limit of applications a day stops the batch it is reached in, and every worker, on every host", fixture((fx, cli) => {
  answer(cli, "prefs.usage-limit", "no more than 1 job per day");
  answerEssentials(fx.root);
  cli(["run", "start", "--worker", "chrome"]);
  const [sent, ready] = ["acme", "beta"].map((name) => capture(cli, name));
  for (const dir of [sent, ready]) verifyFixtureApplication(fx.root, dir);
  submitting(cli, sent);
  // A click that was never recorded may have been sent, so it takes the day's place already.
  assert.match(submitting(cli, ready, 1).err, /their limit of 1 applications a day is reached \(prefs\.usage-limit\): do not send this one/);
  cli(["app", "submit", sent, "--confirmation", "Thank you", "--worker", "chrome"]);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /their limit of 1 applications a day is reached/);
  cli(["run", "end", "--worker", "chrome"]);
  for (const worker of ["chrome", "brave"]) {
    const { err } = cli(["run", "start", "--worker", worker], 1);
    assert.match(err, /limit of 1 applications a day is reached; go on tomorrow/, "it is the person's, whichever worker applied");
    assert.doesNotMatch(err, /schedule/, "tomorrow's batches still need it");
  }
}));

test("a usage limit nothing can check is said, not passed over", fixture((_fx, cli) => {
  for (const [said, limits] of [["60", 0], ["Keep 30% free for me", 0], ["half of my allowance", 0], ["2 hours a day", 0], ["keep 30% free and 2 per day", 0], ["none", null], ["60% and 25 a day", null], ["25 applications daily", null], ["25/day", null]] as const) {
    const recorded = answer(cli, "prefs.usage-limit", said).out;
    if (limits === null) assert.doesNotMatch(recorded, /cannot read/, said);
    else assert.match(recorded, /sets a limit the commands cannot read/, said);
  }
  answer(cli, "prefs.usage-limit", "No limit on tokens, but 0 applications per day");
  assert.match(cli(["run", "start", "--worker", "chrome"], 1).err, /limit of 0 applications a day is reached/);
  answer(cli, "prefs.usage-limit", "sixty percent");
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /sets a limit the commands cannot read/);
}));

test("once the leads are exhausted, a batch with nothing to work is told when to come back", fixture((_fx, cli) => {
  cli(["searches", "add", "analyst", "--url", "https://jobs.example/search", "--site", "example", "--query", "analyst"]);
  cli(["run", "start", "--worker", "chrome"]);
  cli(["searches", "mark", "analyst", "--found", "10", "--new", "0", "--worker", "chrome"]);
  assert.doesNotMatch(cli(["run", "end", "--worker", "chrome"]).err, /worth starting after/, "an empty pass is where widening the search begins");
  assert.doesNotMatch(cli(["run", "start", "--worker", "chrome"]).err, /nothing is left to work/);
  cli(["run", "log", "--kind", "note", "leads exhausted", "--worker", "chrome"]);
  assert.match(cli(["run", "end", "--worker", "chrome"]).err, /nothing is left to work: the next batch is worth starting after \d{4}-/);
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /first: nothing is left to work, and the last batch found the leads exhausted: [^\n]*run end now/);
  queue(cli, ["acme"]);
  assert.match(cli(["run", "end", "--worker", "chrome"]).err, /left for the next batch: 1 to work/);
  assert.doesNotMatch(cli(["run", "start", "--worker", "chrome"]).err, /nothing is left to work/);
}));

test("the day's summary stays due until a batch has sent it", fixture((_fx, cli) => {
  const brief = () => { const { err } = cli(["run", "start", "--worker", "chrome"]); cli(["run", "end", "--worker", "chrome"]); return err; };
  assert.match(brief(), /the day's summary has not gone out/);
  assert.match(brief(), /the day's summary has not gone out/, "a batch that ended without sending it leaves it to the next");
  for (const note of ["mail checked", "daily summary: 3 submitted"]) cli(["run", "log", "--kind", "note", note, "--worker", "chrome"]);
  assert.match(cli(["run", "log", "--kind", "note", "daily summary: 3 submitted", "--worker", "brave"], 1).err, /the day's summary went out already \(.*_chrome\.md\): send no other/);
  const after = brief();
  assert.doesNotMatch(after, /summary has not gone out/);
  assert.match(after, /mail: last checked /);
}));

test("a batch that was closed hands out nothing more, and what is recorded after it opens no new one", fixture((fx, cli) => {
  queue(cli, ["acme", "beta"]);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /acme|beta/, "without a batch the queue can be used freely");
  cli(["run", "start", "--worker", "chrome"]);
  const inHand = capture(cli, "acme");
  cli(["run", "end", "--worker", "chrome"]);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /this batch has ended: report and stop here/);
  cli(["app", "hold", inHand, "--reason", "the page fails", "--tried", "reloaded it", "--kind", "site", "--worker", "chrome"]);
  const log = readFileSync(runLog(fx), "utf8");
  assert.match(log, /status: finished[\s\S]*\[held\] acme/);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /this batch has ended/);
  // The same past midnight, where the day's log is a new one.
  const today = runLog(fx), yesterday = today.replace(/\d{4}-\d{2}-\d{2}/, new Date(Date.now() - 86400000).toLocaleDateString("en-CA"));
  renameSync(today, yesterday);
  cli(["run", "log", "--kind", "note", "read the mail", "--worker", "chrome"]);
  assert.equal(readdirSync(join(fx.root, PERSON, "runs")).filter((f) => f.endsWith(".md")).length, 2);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /this batch has ended/);
  cli(["run", "start", "--worker", "chrome"]);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /beta/);
}));

test("an employer the person blocks while an application is being filled is not sent to", fixture((fx, cli) => {
  answerEssentials(fx.root);
  const dir = capture(cli, "acme");
  verifyFixtureApplication(fx.root, dir);
  cli(["employers", "block", "acme", "--reason", "worked there"]);
  assert.match(submitting(cli, dir, 1).err, /acme is on the person's block list now \(worked there\)/);
}));

const guide = (variant: string) => `---\ntype: resume-guide\nperson: pat-lee\nvariant: ${variant}\nstatus: approved\n---\n\n# ${variant}\n`;

test("every batch says which resumes no browser was given and which are gone, as resumes change and for each person", fixture((fx, cli) => {
  for (const v of ["accounts", "engineer"]) fx.write(`${PERSON}/resumes/active/${v}/guide.md`, guide(v));
  answerEssentials(fx.root);
  cli(["onboarding", "start"]);
  const brief = (worker: string) => { const out = cli(["run", "start", "--worker", worker]).err; cli(["run", "end", "--worker", worker]); return out; };
  assert.doesNotMatch(brief("brave"), /no worker was given/, "nothing to say while every browser shares the whole search");
  cli(["worker", "set", "brave", "--resumes", "accounts", "--words", "This one does accounts payable and the like."]);
  cli(["worker", "set", "chrome", "--resumes", "engineer"]);
  assert.doesNotMatch(brief("brave"), /no worker was given|no longer an active/);

  // With a part each, neither browser takes a resume added later, so both say so until it is placed.
  for (const v of ["billing", "designer"]) fx.write(`${PERSON}/resumes/active/${v}/guide.md`, guide(v));
  for (const worker of ["brave", "chrome"]) assert.match(brief(worker), /no worker was given billing, designer: /);
  assert.match(cli(["worker"]).out, /no worker was given billing, designer: /);
  cli(["worker", "set", "brave", "--resumes", "accounts,billing"]);
  assert.match(brief("chrome"), /no worker was given designer: /, "placing one resume says nothing about another");

  renameSync(join(fx.root, PERSON, "resumes/active/accounts"), join(fx.root, PERSON, "resumes/active/payables"));
  const renamed = brief("brave");
  assert.match(renamed, /first: brave was given accounts, which is no longer an active resume/);
  assert.match(renamed, /no worker was given designer, payables: /);
  cli(["worker", "set", "brave", "--resumes", "payables,billing"]);
  assert.doesNotMatch(brief("brave"), /no longer an active|payables: those/);

  // What a browser is for is one person's setting: for somebody else the same browser applies with everything.
  fx.write("people/jordan-rivera/profile.md", "---\ntype: profile\nperson: jordan-rivera\nname: Jordan Rivera\napply: enabled\n---\n");
  fx.write("people/jordan-rivera/resumes/active/nurse/guide.md", guide("nurse").replace("pat-lee", "jordan-rivera"));
  const other = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), "worker", "--person", "jordan-rivera"], { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
  assert.match(other.stdout, /every worker shares the whole search/);
}));

test("a worker with its own part of the search gets only that, answers with its own answers, and sends no other resume", fixture((fx, cli) => {
  for (const v of ["accounts", "engineer"]) fx.write(`${PERSON}/resumes/active/${v}/guide.md`, guide(v));
  answerEssentials(fx.root);
  cli(["onboarding", "start"]);
  answer(cli, "comp.minimum", "$90,000 base");
  for (const v of ["engineer", "accounts"]) cli(["searches", "add", v, "--url", `https://jobs.example/${v}`, "--site", "example", "--query", v, "--variant", v]);
  assert.match(cli(["worker"]).out, /every worker shares the whole search/);
  cli(["worker", "set", "brave", "--browser", "Brave, second profile", "--resumes", "accounts", "--answer", "comp.minimum=$25 an hour", "--words", "This one does accounts payable, not engineering."]);
  assert.match(cli(["worker", "set", "brave", "--resumes", "plumber"], 1).err, /no active resume plumber \(active: accounts, engineer\)/);
  assert.match(cli(["worker", "set", "brave", "--answer", "consent.standing-approval=yes"], 1).err, /the same for every worker/);

  // Every batch opens with what the worker is for, so a fresh agent cannot take another worker's targets.
  const brief = cli(["run", "start", "--worker", "brave"]).err;
  assert.match(brief, /brave applies in Brave, second profile, only with accounts\n\s+its own answer to comp\.minimum: \$25 an hour\n\s+the person, \d{4}-\d{2}-\d{2}: "This one does accounts payable, not engineering\."/);
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /brave applies with accounts: that part is not yours/);

  const searches = cli(["searches", "next", "--count", "5", "--worker", "brave"]).out;
  assert.match(searches, /accounts/);
  assert.doesNotMatch(searches, /jobs\.example\/engineer/);
  assert.match(cli(["searches", "mark", "accounts", "--found", "5", "--new", "1", "--worker", "brave"]).out, /pass/, "its pass is complete with its own searches");
  const rest = cli(["searches", "next", "--count", "5", "--worker", "chrome"]).out;
  assert.match(rest, /jobs\.example\/engineer/);
  assert.doesNotMatch(rest, /jobs\.example\/accounts/, "the others get the rest");

  // What the others found, and what nobody chose a resume for, is not a worker's with a part of its own.
  cli(["searches", "add", "any", "--url", "https://jobs.example/any", "--site", "example", "--query", "remote"]);
  cli(["queue", "add", "--url", "https://jobs.example/ap", "--company", "Acme", "--role", "Accounts Payable Clerk", "--worker", "brave"]);
  cli(["queue", "add", "--url", "https://jobs.example/dev", "--company", "Beta", "--role", "Engineer", "--worker", "chrome"]);
  assert.doesNotMatch(cli(["queue", "next", "--count", "9", "--worker", "chrome"]).out, /Accounts Payable/, "what one such worker found is left to it");
  const own = cli(["queue", "next", "--count", "9", "--worker", "brave"]).out;
  assert.match(own, /Accounts Payable/);
  assert.doesNotMatch(own, /jobs\.example\/dev/, "what a worker without a part found is not this one's");
  const skip = (name: string, worker: string) => cli(["queue", "skip", "--url", `https://jobs.example/${name}`, "--company", name, "--role", "Role", "--reason", "not this kind of role", "--worker", worker]).out;
  assert.match(skip("dev", "brave"), /not skipped: it is for the workers without a part of their own/);
  assert.match(skip("ap", "chrome"), /not skipped: it is worker brave's to judge/);
  assert.doesNotMatch(cli(["searches", "next", "--count", "5", "--anyway", "to see them", "--worker", "brave"]).out, /jobs\.example\/any/);
  assert.match(cli(["searches", "next", "--count", "5", "--anyway", "to see them", "--worker", "chrome"]).out, /jobs\.example\/any/);
  // Ruled out for one part, a posting is still there for the others.
  assert.match(skip("infra", "brave"), /^skipped /);
  assert.match(cli(["queue", "add", "--url", "https://jobs.example/infra", "--company", "infra", "--role", "Engineer", "--worker", "chrome"]).out, /^queued /);

  const created = cli(["app", "new", "--company", "Acme", "--role", "Accounts Payable Clerk", "--url", "https://jobs.example/ap", "--worker", "brave"]);
  assert.match(created.err, /comp\.minimum: \$25 an hour/);
  const dir = created.out.trim();
  verifyFixtureApplication(fx.root, dir);
  cli(["score", dir, "--fit", "must_haves=3/4", "--resume", "engineer"]);
  assert.match(cli(["app", "submitting", dir, "--no-resume", "x", "--no-letter", "x", "--worker", "brave"], 1).err, /the resume engineer is not worker brave's to send/);
  cli(["score", dir, "--resume", "accounts"]);
  cli(["app", "submitting", dir, "--no-resume", "no resume field", "--no-letter", "no field for it", "--worker", "brave"]);
  cli(["app", "submit", dir, "--confirmation", "Thank you", "--worker", "brave"]);

  // It works both ways, for postings and for applications ruled out before they were sent.
  assert.match(skip("ledger", "chrome"), /^skipped /);
  assert.match(cli(["queue", "add", "--url", "https://jobs.example/ledger", "--company", "ledger", "--role", "Clerk", "--worker", "brave"]).out, /^queued /);
  const ruledOut = cli(["app", "new", "--company", "Delta", "--role", "Engineer", "--url", "https://jobs.example/delta", "--worker", "brave"]).out.trim();
  cli(["app", "skip", ruledOut, "--reason", "not this kind of role", "--worker", "brave"]);
  assert.match(cli(["queue", "add", "--url", "https://jobs.example/delta", "--worker", "chrome"]).out, /never sent, so if it fits this one's, app reopen \S+delta/);
  assert.match(cli(["app", "new", "--company", "Delta", "--role", "Engineer", "--url", "https://jobs.example/delta", "--worker", "chrome"], 1).err, /never sent, so if it fits this one's, app reopen/);
  verifyFixtureApplication(fx.root, ruledOut);
  cli(["app", "reopen", ruledOut, "--reason", "an engineering role", "--worker", "chrome"]);
  const handed = (worker: string) => cli(["queue", "start", ruledOut, "--worker", worker]) && cli(["queue", "next", "--count", "9", "--worker", worker]).out;
  assert.match(handed("chrome"), /jobs\.example\/delta/);
  // Once an application has its resume, that says whose it is, whoever found the posting.
  cli(["score", ruledOut, "--fit", "must_haves=3/4", "--resume", "accounts"]);
  const claims = readFileSync(join(fx.root, PERSON, "queue.md"), "utf8");
  fx.write(`${PERSON}/queue.md`, claims.replace(/claimed: .*/g, 'claimed: "2026-01-01T00:00:00.000Z"'));
  assert.match(cli(["queue", "next", "--count", "9", "--worker", "brave"]).out, /jobs\.example\/delta/);
  // A claim that has lapsed is still its finder's to judge.
  cli(["queue", "add", "--url", "https://jobs.example/lapsed", "--company", "Echo", "--role", "Clerk", "--worker", "brave"]);
  cli(["queue", "start", "https://jobs.example/lapsed", "--worker", "brave"]);
  fx.write(`${PERSON}/queue.md`, readFileSync(join(fx.root, PERSON, "queue.md"), "utf8").replace(/claimed: .*/g, 'claimed: "2026-01-01T00:00:00.000Z"'));
  assert.match(skip("lapsed", "chrome"), /not skipped: it is worker brave's to judge/);

  // Once every resume has a worker of its own, what names none is anyone's.
  cli(["worker", "set", "chrome", "--resumes", "engineer"]);
  assert.match(cli(["searches", "next", "--count", "5", "--anyway", "to see them", "--worker", "brave"]).out, /jobs\.example\/any/);
  cli(["worker", "remove", "chrome"]);

  cli(["queue", "add", "--url", "https://jobs.example/ap2", "--company", "Gamma", "--role", "Billing Clerk", "--worker", "brave"]);
  cli(["worker", "remove", "brave"]);
  assert.match(cli(["queue", "next", "--count", "9", "--worker", "chrome"]).out, /Billing Clerk/, "without its worker, that work is anyone's");
}));

test("a worker's part keeps a private answer out of Git, is removed by its name only, and never becomes everyone's", fixture((fx, cli) => {
  fx.write(`${PERSON}/private.local.md`, "---\ntype: private\nperson: pat-lee\n---\n\n### comp.minimum\n- Answer: a private figure\n- Policy: confirm\n");
  const kept = cli(["worker", "set", "brave", "--answer", "comp.minimum=another private figure"]);
  assert.doesNotMatch(kept.out + kept.err + readFileSync(join(fx.root, PERSON, "workers/brave.md"), "utf8"), /private figure/);
  assert.match(readFileSync(join(fx.root, PERSON, "workers/brave.local.md"), "utf8"), /another private figure/);
  assert.match(cli(["worker", "set", "brave", "--answer", "prefs.usage-limit=10%"], 1).err, /the same for every worker/);

  const profile = readFileSync(join(fx.root, PERSON, "profile.md"), "utf8");
  assert.match(cli(["worker", "remove", "../profile"], 1).err, /must be a short lowercase name/);
  assert.equal(readFileSync(join(fx.root, PERSON, "profile.md"), "utf8"), profile);

  cli(["onboarding", "start"]);
  answer(cli, "availability.start", "Two weeks after an offer");
  cli(["worker", "set", "brave", "--answer", "availability.start=Tomorrow"]);
  const find = (worker: string) => cli(["onboarding", "find", "How soon can you begin", "--worker", worker]).out;
  assert.match(cli(["onboarding", "answer", "availability.start", "Tomorrow", "--seen", "How soon can you begin?", "--worker", "brave"], 2).err, /worker brave has its own answer/);
  cli(["onboarding", "answer", "availability.start", "--seen", "How soon can you begin?", "--worker", "brave"]);
  assert.match(find("brave"), /^availability\.start .*match 1\.00\): answer: Tomorrow/);
  assert.match(find("chrome"), /^availability\.start .*match 1\.00\): answer: Two weeks after an offer/, "the wording is everyone's, and their answer is as it was");
}));

test("the batch prompt starts a fresh agent, and the schedule's prompt has its conversation coordinate", fixture((_fx, cli) => {
  const batch = cli(["template", "batch-prompt", "--set", "worker=chrome", "--set", "bound=40 submissions"]).out;
  assert.match(batch, /^Work one batch of Pat Lee's job applications in [^\n]*, as worker `chrome`[^\n]* Pass `--person pat-lee --worker chrome` to every [^\n]*The skills and the commands are in [^\n]*`RESUMES_ROOT=/, "this fixture's records are apart from them");
  assert.match(batch, /until Pat Lee says stop or it reaches its bound: 40 submissions\./);
  assert.match(batch, /When `run start` refuses, do what it says, tidy up as the last lines here say, and stop/, "a spent allowance has it remove the schedule");
  assert.ok(batch.indexOf("run start") < batch.indexOf("SKILL.md"), "a start that is turned away reads nothing else");
  assert.match(batch, /When a schedule opened this conversation and this host lets you archive it, do that last, and archive no other/);
  assert.doesNotMatch(batch, /<!--|\{\{/);
  const schedule = cli(["template", "automation-prompt", "--set", "worker=chrome", "--set", "bound=40 submissions"]).out;
  assert.match(schedule, /Start a new agent for the next batch, one that gets none of this conversation, and have it follow `\S+ template batch-prompt --refresh --person pat-lee --set worker=chrome --set bound="40 submissions"`/);
}));

test("a batch's commands say each thing once: several questions in one lookup, one clear match each, one finding per sign", fixture((fx, cli) => {
  answer(cli, "background.drug-screen", "Yes");
  const lines = cli(["onboarding", "find", "Gender", "Are you willing to submit to a drug test?"]).out.split("\n");
  assert.deepEqual(lines.filter((l) => l.startsWith('"')), ['"Gender"', '"Are you willing to submit to a drug test?"']);
  assert.match(lines.join("\n"), /eeo\.gender[\s\S]*background\.drug-screen .*answer: Yes/);

  const posting = fx.write("posting.txt", "Remote clerk. We will mail you a check; deposit it and purchase equipment from our vendor.\n");
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Clerk", "--url", "https://jobs.example/1", "--posting-file", posting]).out.trim();
  const findings = () => cli(["risk", "show", dir]).out.match(/; open\]/g)?.length;
  const before = findings();
  cli(["risk", "check", dir, "--file", posting]);
  assert.equal(findings(), before, "the same sign from the same page is one finding");
}));

test("the commands of a batch show it is at work, so another agent for the same browser is turned away", fixture((fx, cli) => {
  queue(cli, ["acme"]);
  cli(["run", "start", "--worker", "chrome"]);
  const ago = (minutes: number) => { const at = new Date(Date.now() - minutes * 60000); utimesSync(runLog(fx), at, at); };
  ago(40);
  assert.match(cli(["run", "start", "--worker", "chrome"], 1).err, /a run log is still open/, "a long form is filled without a command");
  ago(60);
  cli(["queue", "next", "--worker", "chrome"]);
  assert.match(cli(["run", "start", "--worker", "chrome"], 1).err, /a run log is still open/);
}));
