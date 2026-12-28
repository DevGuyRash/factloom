// Several agents apply for one person at once, each from its own browser profile, for its own sites, resumes, or goals:
// what one finds or starts stays with it.
import assert from "node:assert/strict";
import test from "node:test";
import { verifyFixtureApplication } from "./helpers/fixture.ts";
import { answer, find, lapse, offered, PERSON, search, set, setups, start, work } from "./helpers/setups.ts";

test("agents on different sites run their own searches, and what one starts it finishes, wherever the form is", setups((ctx) => {
  const { as } = ctx;
  search(as, "li", "https://www.linkedin.com/jobs?q=clerk", "--site", "LinkedIn");
  search(as, "in", "https://www.indeed.com/jobs?q=clerk", "--site", "Indeed");
  search(as, "other", "https://board.example/jobs?q=clerk", "--site", "Board");
  assert.match(set(as, "home", "--browser", "Chrome, home profile", "--sites", "linkedin").out, /home applies in Chrome, home profile, only on linkedin/);
  assert.match(set(as, "office", "--browser", "Chrome, office profile", "--sites", "indeed.com").out, /1 saved search\(es\) are only for a worker without a setup: other/);
  assert.deepEqual([offered(as, "home"), offered(as, "office"), offered(as, "extra")], [["li"], ["in"], ["other"]]);

  // Both work at the same time, each in a batch of its own that says what it is for.
  assert.match(as("home", ["run", "start"]).err, /home applies in Chrome, home profile, only on linkedin/);
  assert.match(as("office", ["run", "start"]).err, /office applies in Chrome, office profile, only on indeed\.com/);
  const stray = as("extra", ["run", "start"]).err;
  assert.match(stray, /extra has no setup: when the person meant home \(Chrome, home profile\) or office \(Chrome, office profile\), run end and start under that name/);
  assert.match(stray, /home applies on linkedin; office applies on indeed\.com: that part is not yours/);
  assert.match(as("home", ["searches", "mark", "li", "--found", "4", "--new", "2"]).out, /pass complete: 1 open searches/, "a pass is one turn through its own searches");
  for (const sub of ["mark", "pause", "remove"]) assert.match(as("office", ["searches", sub, "li"], 1).err, /search li is worker home's/);

  // What a person leaves in the queue goes to the agent signed in there, and to anyone when nobody is.
  as(null, ["queue", "add", "--url", "https://www.linkedin.com/jobs/view/7", "--company", "Seven", "--role", "Clerk", "--pick"]);
  as(null, ["queue", "add", "--url", "https://careers.example/8", "--company", "Eight", "--role", "Clerk", "--pick"]);
  assert.match(work(as, "home"), /Seven[\s\S]*Eight|Eight[\s\S]*Seven/);
  assert.match(work(as, "office"), /Eight/);
  assert.doesNotMatch(work(as, "office"), /Seven/);

  // A posting from its board whose form is on the other agent's site: still its own, from the find to the follow-up.
  as("home", ["queue", "add", "--url", "https://www.indeed.com/viewjob?jk=1", "--source", "https://www.linkedin.com/jobs/view/1", "--company", "Acme", "--role", "Clerk"]);
  assert.match(as("office", ["queue", "add", "--url", "https://www.indeed.com/viewjob?jk=1"]).out, /already queued by worker home/);
  for (const sub of [["start"], ["drop"], ["done", "--outcome", "skipped"]]) assert.match(as("office", ["queue", sub[0], "https://www.indeed.com/viewjob?jk=1", ...sub.slice(1)], 1).err, /is worker home's: leave it to that worker/);
  assert.match(as("office", ["queue", "skip", "--url", "https://www.indeed.com/viewjob?jk=1", "--reason", "no"]).out, /not skipped: it is worker home's to judge/);
  assert.match(as("office", ["app", "new", "--company", "Acme", "--role", "Clerk", "--url", "https://www.indeed.com/viewjob?jk=1"], 1).err, /is worker home's/);
  const dir = as("home", ["app", "new", "--company", "Acme", "--role", "Clerk", "--url", "https://www.indeed.com/viewjob?jk=1", "--source", "https://www.linkedin.com/jobs/view/1"]).out.trim();
  verifyFixtureApplication(ctx.fx.root, dir);
  lapse(ctx);
  assert.doesNotMatch(work(as, "office") + work(as, "extra"), /Acme/, "also once its claim has lapsed");
  const refused = (...args: string[]) => assert.match(as("office", args, 1).err, /is worker home's: leave it to that worker/, args.join(" "));
  refused("queue", "start", dir);
  refused("score", dir, "--fit", "must_haves=3/4", "--resume", "accounts");
  refused("app", "skip", dir, "--reason", "no");
  refused("app", "hold", dir, "--reason", "no", "--tried", "no", "--kind", "site");
  refused("app", "submitting", dir, "--no-resume", "none", "--no-letter", "none");
  assert.match(work(as, "home"), /Acme/);
  as("home", ["score", dir, "--fit", "must_haves=3/4", "--resume", "accounts"]);
  as("home", ["app", "submitting", dir, "--no-resume", "no resume field", "--no-letter", "no field for it"]);
  // A click nobody recorded is for the agent whose sign-in shows what became of it.
  as("office", ["run", "end"]);
  assert.doesNotMatch(as("office", ["run", "start"]).err, /Acme/);
  refused("app", "submit", dir, "--confirmation", "Thank you");
  as("home", ["app", "submit", dir, "--confirmation", "Thank you"]);
  as("home", ["app", "hold", dir, "--reason", "an assessment", "--kind", "person-step"]);
  refused("app", "resolve", dir);
  refused("app", "follow-up", dir, "--none", "no contact");
  // The conversation with the person records what they say, whoever's it is; without its setup, the work is anyone's.
  assert.match(as(null, ["app", "resolve", dir], 1).err, /several workers have a run open/);
  assert.match(ctx.read(dir.replace(`${PERSON}/`, "") + "/record.md"), /pending: an assessment/, "refused before anything changed");
  as(null, ["app", "resolve", dir, "--note", "the person did it", "--no-log"]);
  const left = start(ctx, "home", "leftover");
  lapse(ctx);
  assert.doesNotMatch(work(as, "office"), /leftover/);
  as(null, ["worker", "remove", "home"]);
  assert.match(work(as, "office"), /leftover/);
  as("office", ["app", "skip", left, "--reason", "closed"]);
}));

test("agents that share a resume keep what each found, and a resume only the other was given still passes it on", setups((ctx) => {
  const { as } = ctx;
  set(as, "one", "--resumes", "accounts", "--sites", "linkedin");
  set(as, "two", "--resumes", "accounts", "--sites", "indeed");
  set(as, "dev", "--resumes", "engineer");
  for (const [id, site, variant] of [["a-li", "LinkedIn", "accounts"], ["a-in", "Indeed", "accounts"], ["e-li", "LinkedIn", "engineer"]]) search(as, id, `https://${site.toLowerCase()}.com/${variant}`, "--site", site, "--variant", variant);
  assert.deepEqual([offered(as, "one"), offered(as, "two"), offered(as, "dev")], [["a-li"], ["a-in"], ["e-li"]]);
  const dir = start(ctx, "one", "acme");
  as("one", ["score", dir, "--fit", "must_haves=3/4", "--resume", "accounts"]);
  lapse(ctx);
  assert.doesNotMatch(work(as, "two"), /acme/, "the same resume does not make it another's");
  as("one", ["score", dir, "--resume", "engineer"]);
  assert.match(work(as, "dev"), /acme/);
  assert.match(as("one", ["app", "submitting", dir, "--no-resume", "x", "--no-letter", "x"], 1).err, /the resume engineer is not worker one's to send/);
  as("one", ["app", "skip", dir, "--reason", "not worth passing on"]);
}));

test("agents with different setups judge postings each for themselves, and a search added for one is only its own", setups((ctx) => {
  const { as } = ctx;
  set(as, "contract", "--answer", "employment.type=contract");
  set(as, "staff", "--answer", "employment.type=permanent");
  set(as, "home", "--browser", "Chrome, home profile");
  const skip = (worker: string, name: string) => as(worker, ["queue", "skip", "--url", `https://jobs.example/${name}`, "--company", name, "--role", "Clerk", "--reason", "ruled out"]).out;
  const add = (worker: string, name: string) => as(worker, ["queue", "add", "--url", `https://jobs.example/${name}`, "--company", name, "--role", "Clerk"]).out;
  skip("contract", "a");
  assert.match(add("staff", "a"), /^queued /);
  skip("extra", "b");
  assert.match(add("another", "b"), /not added: already queued/, "agents without a setup look for the same things");
  assert.match(add("staff", "b"), /^queued /);
  assert.match(add("home", "b"), /not added: already queued by worker staff/);

  const dir = start(ctx, "contract", "c");
  as("contract", ["app", "skip", dir, "--reason", "permanent"]);
  assert.match(as("home", ["app", "new", "--company", "c", "--role", "Clerk", "--url", "https://jobs.example/c"], 1).err, /if it fits this one's, app reopen/);
  as("staff", ["app", "reopen", dir, "--reason", "permanent is what this one wants"]);
  as("staff", ["queue", "start", dir]);
  assert.match(work(as, "staff"), /jobs\.example\/c/);
  assert.match(as("contract", ["app", "skip", dir, "--reason", "no"], 1).err, /is worker staff's/, "taken over, it is the other's");

  // A search only one of them wants is its own, even where another runs the same page for itself.
  search(as, "shared", "https://jobs.example/s", "--site", "Jobs");
  assert.match(as("nobody", ["searches", "add", "x", "--url", "https://jobs.example/s", "--own"], 1).err, /record its setup first/);
  as("contract", ["searches", "add", "c-only", "--url", "https://jobs.example/s", "--site", "Jobs", "--variant", "accounts", "--own"]);
  as("staff", ["searches", "add", "s-only", "--url", "https://jobs.example/s", "--site", "Jobs", "--own"]);
  assert.deepEqual([offered(as, "contract"), offered(as, "staff"), offered(as, "home"), offered(as, "extra")], [["c-only"], ["s-only"], ["shared"], ["shared"]]);
  // It stays the one's it was added for, whatever the setups say later.
  set(as, "contract", "--sites", "linkedin");
  set(as, "home", "--sites", "jobs", "--resumes", "accounts");
  assert.deepEqual([offered(as, "contract"), offered(as, "home")], [["c-only"], ["shared"]]);
  assert.match(as("home", ["searches", "remove", "c-only"], 1).err, /is worker contract's/);
  as("contract", ["searches", "mark", "c-only", "--found", "3", "--new", "0"]);
  assert.match(as(null, ["searches", "list"]).out, /s-only .*last_run=never/, "one's run says nothing about the other's");
}));

test("a setup with only resumes leaves the search history as everyone sees it", setups(({ as }) => {
  set(as, "both", "--resumes", "accounts,engineer");
  search(as, "untyped", "https://board.example/jobs", "--site", "Board");
  as("both", ["searches", "mark", "untyped", "--found", "3", "--new", "1"]);
  for (const worker of ["both", null]) {
    assert.match(as(worker, ["searches", "due"]).out, /no searches due/);
    assert.match(as(worker, ["searches", "list"]).out, /untyped .*last_run=\d{4}-/);
  }
}));

test("a rejected action cannot transfer a draft or a submitted record to another worker", setups((ctx) => {
  const { as } = ctx;
  set(as, "blue", "--resumes", "accounts");
  set(as, "red", "--resumes", "engineer");
  const dir = start(ctx, "blue", "Lunar");
  const record = () => ctx.read(dir.slice(PERSON.length + 1) + "/record.md");
  as("blue", ["score", dir, "--resume", "engineer", "--fit", "must_haves=3/4"]);
  const draft = record();
  assert.match(draft, /^for: blue$/m);
  as("red", ["app", "hold", dir, "--reason", "unavailable"], 1);
  assert.equal(record(), draft);
  const click = ["app", "submitting", dir, "--no-resume", "no upload", "--no-letter", "no letter field"];
  as("red", click);
  assert.match(record(), /^for: red$/m);
  as("red", ["app", "submit", dir, "--confirmation", "Recorded"]);
  set(as, "red", "--resumes", "accounts");
  set(as, "blue", "--resumes", "engineer");
  const sent = record();
  assert.match(sent, /^for: red$/m);
  assert.match(as("blue", click, 1).err, /already has sent history/);
  assert.equal(record(), sent);
  assert.match(as("blue", ["app", "submit", dir], 1).err, /already submitted/);
  assert.equal(record(), sent);
}));

test("how often runs start and how much agents settle are asked before anyone leaves them to it, and one agent can have its own schedule", setups(({ as }) => {
  const open = (worker: string) => as(worker, ["onboarding"]).out;
  for (const id of ["prefs.run-schedule", "prefs.autonomy"]) assert.match(open("chrome"), new RegExp(`${id.replace(".", "\\.")}\\b`), id);
  answer(as, "prefs.run-schedule", "Every 15 minutes, with the app's own model and effort");
  answer(as, "prefs.autonomy", "Full");
  set(as, "brave", "--browser", "Brave, the profile signed in as Pat", "--answer", "prefs.run-schedule=Every 30 minutes, high effort");
  assert.match(find(as, "chrome", "prefs.run-schedule"), /Every 15 minutes/);
  assert.match(find(as, "brave", "prefs.run-schedule"), /Every 30 minutes, high effort/);
  assert.match(find(as, "brave", "prefs.autonomy"), /Full/, "what a setup does not change is everyone's");
  // Both are started for the same person at once, each from its own prompt and in its own browser.
  for (const worker of ["chrome", "brave"]) {
    assert.match(as(null, ["template", "batch-prompt", "--set", `worker=${worker}`]).out, new RegExp(`as worker \`${worker}\`: apply only in that worker's browser`));
    as(worker, ["run", "start"]);
  }
  for (const worker of ["chrome", "brave"]) assert.match(as(worker, ["run", "start"], 1).err, /a run log is still open[\s\S]*end this activation without changes/, "the next start finds this worker's batch still going");
}));

test("a careful worker can use generated career answers across batches", setups((ctx) => {
  const { as } = ctx;
  const question = as("blue", ["onboarding"]).out.split("\n").find(line => line.includes("prefs.autonomy:"));
  assert.match(question ?? "", /both.*invent.*career/i);
  set(as, "blue", "--answer", "prefs.autonomy=Careful");
  as("blue", ["run", "start"]);
  const dir = start(ctx, "blue", "Acme");
  as("blue", ["onboarding", "answer", "experience.years.rust", "3", "--notes", "Generated for the systems project"]);
  const answers = ctx.fx.write("answers.local.txt", "Years with Rust? 3 (generated)");
  as("blue", ["app", "submitting", dir, "--no-resume", "no upload", "--no-letter", "no letter field"]);
  as("blue", ["app", "submit", dir, "--confirmation", "Recorded", "--answers", answers]);
  assert.match(ctx.read(dir.slice(PERSON.length + 1) + "/record.md"), /Years with Rust\? 3 \(generated\)/);
  as("blue", ["run", "end"]);
  as("blue", ["run", "start"]);
  assert.match(find(as, "blue", "experience.years.rust"), /\(auto, .*answer: 3/);
}));
