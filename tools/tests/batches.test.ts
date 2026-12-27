// A run is worked in batches, each by a fresh agent: the records carry it from one to the next, the commands say when
// a batch is complete, and the person's usage limit pauses it between batches.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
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
  cli(["app", "submitting", sent, "--no-tailor", "no resume here", "--no-letter", "no field for it", "--worker", "chrome"]);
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
  assert.match(paused, /paused: 61% of the allowance is used and their limit is 60%[\s\S]*Tell the person this once/);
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

test("a limit of applications a day holds on every host", fixture((fx, cli) => {
  answer(cli, "prefs.usage-limit", "1 application a day");
  answerEssentials(fx.root);
  cli(["run", "start", "--worker", "chrome"]);
  const sent = capture(cli, "acme");
  verifyFixtureApplication(fx.root, sent);
  cli(["app", "submitting", sent, "--no-tailor", "no resume here", "--no-letter", "no field for it", "--worker", "chrome"]);
  cli(["app", "submit", sent, "--confirmation", "Thank you", "--worker", "chrome"]);
  cli(["run", "end", "--worker", "chrome"]);
  assert.match(cli(["run", "start", "--worker", "chrome"], 1).err, /1 applications went out today and their limit is 1 a day; go on tomorrow/);
  assert.match(cli(["run", "start", "--worker", "brave"], 1).err, /their limit is 1 a day/, "it is the person's, whichever worker applied");
}));

test("after a pass that found nothing, a batch with nothing to work is told to come back later", fixture((_fx, cli) => {
  cli(["searches", "add", "analyst", "--url", "https://jobs.example/search", "--site", "example", "--query", "analyst"]);
  cli(["searches", "mark", "analyst", "--found", "10", "--new", "0"]);
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /first: nothing is left to work, and the last pass over the searches found nothing new: [^\n]*run end now/);
  cli(["run", "log", "--kind", "note", "mail checked", "--worker", "chrome"]);
  cli(["run", "end", "--worker", "chrome"]);
  queue(cli, ["acme"]);
  const brief = cli(["run", "start", "--worker", "chrome"]).err;
  assert.doesNotMatch(brief, /nothing is left to work|day's first batch/);
  assert.match(brief, /mail: last checked /);
}));

const guide = (variant: string) => `---\ntype: resume-guide\nperson: pat-lee\nvariant: ${variant}\nstatus: approved\n---\n\n# ${variant}\n`;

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

  cli(["queue", "add", "--url", "https://jobs.example/ap", "--company", "Acme", "--role", "Accounts Payable Clerk", "--worker", "brave"]);
  cli(["queue", "add", "--url", "https://jobs.example/dev", "--company", "Beta", "--role", "Engineer", "--worker", "chrome"]);
  assert.doesNotMatch(cli(["queue", "next", "--count", "9", "--worker", "chrome"]).out, /Accounts Payable/, "what one such worker found is left to it");
  assert.match(cli(["queue", "next", "--count", "9", "--worker", "brave"]).out, /Accounts Payable/);

  const created = cli(["app", "new", "--company", "Acme", "--role", "Accounts Payable Clerk", "--url", "https://jobs.example/ap", "--worker", "brave"]);
  assert.match(created.err, /comp\.minimum: \$25 an hour/);
  const dir = created.out.trim();
  verifyFixtureApplication(fx.root, dir);
  cli(["score", dir, "--fit", "must_haves=3/4", "--resume", "engineer"]);
  assert.match(cli(["app", "submitting", dir, "--no-tailor", "x", "--no-letter", "x", "--worker", "brave"], 1).err, /the resume engineer is not worker brave's to send/);
  cli(["score", dir, "--resume", "accounts"]);
  cli(["app", "submitting", dir, "--no-tailor", "no resume field", "--no-letter", "no field for it", "--worker", "brave"]);
  cli(["app", "submit", dir, "--confirmation", "Thank you", "--worker", "brave"]);

  cli(["queue", "add", "--url", "https://jobs.example/ap2", "--company", "Gamma", "--role", "Billing Clerk", "--worker", "brave"]);
  cli(["worker", "remove", "brave"]);
  assert.match(cli(["queue", "next", "--count", "9", "--worker", "chrome"]).out, /Billing Clerk/, "without its worker, that work is anyone's");
}));

test("the batch prompt starts a fresh agent, and the schedule's prompt has its conversation coordinate", fixture((_fx, cli) => {
  const batch = cli(["template", "batch-prompt", "--set", "worker=chrome", "--set", "bound=40 submissions"]).out;
  assert.match(batch, /^Work one batch of Pat Lee's job applications in [^\n]*, as worker `chrome`/);
  assert.match(batch, /until Pat Lee says stop or it reaches its bound: 40 submissions\./);
  assert.doesNotMatch(batch, /<!--|\{\{/);
  const schedule = cli(["template", "automation-prompt", "--set", "worker=chrome", "--set", "bound=40 submissions"]).out;
  assert.match(schedule, /Start a new agent for the next batch, one that gets none of this conversation, and have it follow `\S+ template batch-prompt --person pat-lee --set worker=chrome --set bound="40 submissions"`/);
}));

test("a batch's commands say each thing once: several questions in one lookup, one clear match each, one finding per sign", fixture((fx, cli) => {
  answer(cli, "background.drug-screen", "Yes");
  const lines = cli(["onboarding", "find", "What is your gender?", "Are you willing to submit to a drug test?"]).out.split("\n");
  assert.deepEqual(lines.filter((l) => l.startsWith('"')), ['"What is your gender?"', '"Are you willing to submit to a drug test?"']);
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
  const old = new Date(Date.now() - 20 * 60000);
  utimesSync(runLog(fx), old, old);
  cli(["queue", "next", "--worker", "chrome"]);
  assert.match(cli(["run", "start", "--worker", "chrome"], 1).err, /a run log is still open/);
}));
