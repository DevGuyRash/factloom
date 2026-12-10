// Nothing is left behind: held, half-finished, and follow-up work comes back by itself, and every hold ends.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readDoc, writeDoc } from "../src/lib/frontmatter.ts";
import { grantsLeave } from "../src/lib/holds.ts";
import type { QueueItem } from "../src/lib/queue.ts";
import { answerEssentials, makeFixture, REAL_ROOT, verifyFixtureApplication } from "./helpers/fixture.ts";

type Fx = ReturnType<typeof makeFixture>;
type Cli = (args: string[], expected?: number) => { out: string; err: string };
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA");

function fixture(fn: (fx: Fx, cli: Cli, hold: (company: string, flags: string[]) => string) => void) {
  return () => {
    const fx = makeFixture();
    answerEssentials(fx.root);
    const cli: Cli = (args, expected = 0) => {
      const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root, NODE_NO_WARNINGS: "1" };
      delete env.RESUMES_WORKER;
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    const hold = (company: string, flags: string[]) => {
      const dir = cli(["app", "new", "--company", company, "--role", "Analyst", "--url", `https://${company.toLowerCase()}.example/jobs/1`]).out.trim();
      verifyFixtureApplication(fx.root, dir);
      cli(["app", "hold", dir, "--reason", `${company} is stuck`, "--tried", "this posting's own form", ...flags]);
      return dir;
    };
    try { fn(fx, cli, hold); } finally { fx.cleanup(); }
  };
}

const recordPath = (fx: Fx, dir: string) => join(fx.root, dir, "record.md");
/** Moves what an application has recorded so far back by some days, as if time had passed since. */
function age(fx: Fx, dir: string, days: number) {
  const { data, body } = readDoc<any>(recordPath(fx, dir));
  for (const e of data.events) e.on = new Date(Date.parse(`${e.on}T12:00:00`) - days * 86400000).toLocaleDateString("en-CA");
  writeDoc(recordPath(fx, dir), data, body);
}

test("a hold for the site comes back by itself when its time has come, and taking it up puts it back in progress", fixture((fx, cli, hold) => {
  const dir = hold("Acme", ["--kind", "site"]);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/, "held today: not again today");
  age(fx, dir, 1);
  const next = cli(["queue", "next"]).out;
  assert.match(next, /^\[held\] Acme — Analyst people\/pat-lee\/applications\/\S+\n  why: held \S+, try 2 of 4; held for: Acme is stuck/);
  assert.match(next, /app skip if it has closed, else queue start \S+acme_analyst and finish it/);
  cli(["queue", "start", dir, "--worker", "chrome"]);
  assert.equal(readDoc<any>(recordPath(fx, dir)).data.status, "drafted");
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /in-progress by chrome.*Acme/, "it stays this worker's work until it has an outcome");
  assert.match(cli(["queue", "start", dir, "--worker", "brave"], 1).err, /being worked by worker chrome/);
  assert.doesNotMatch(cli(["queue", "next", "--worker", "brave"]).out, /Acme/);
}));

test("answering a question brings back every application that waits on it, and an answered question is no reason to hold", fixture((fx, cli, hold) => {
  fx.write("people/pat-lee/answers.md", readFileSync(join(fx.root, "people/pat-lee/answers.md"), "utf8").replace(/### driving\.record\n(?:- .*\n)+\n/, ""));
  const a = hold("Acme", ["--kind", "answer", "--waits", "driving.record"]);
  const b = hold("Beta", ["--kind", "answer", "--waits", "driving.record"]);
  assert.match(cli(["status"]).out, /the person's answers that would free some: driving\.record \(2\)/);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  assert.match(cli(["onboarding", "answer", "driving.record", "Clean"]).out, /frees 2 held application\(s\) waiting on driving\.record/);
  assert.match(cli(["queue", "next", "--count", "5"]).out, /driving\.record is answered[\s\S]*driving\.record is answered/);

  // Holding for it again needs what the answer leaves open, and that hold is freed by a changed answer, not the same one.
  cli(["queue", "start", a]);
  const again = ["app", "hold", a, "--reason", "asks about 2019", "--tried", "read the form", "--kind", "answer", "--waits", "driving.record"];
  assert.match(cli(again, 1).err, /driving\.record is already answered[\s\S]*--unsettled/);
  cli([...again, "--unsettled", "the form asks for violations since 2019 by date"]);
  cli(["app", "skip", b, "--reason", "closed"]);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  assert.doesNotMatch(cli(["onboarding", "answer", "driving.record", "Clean"]).out, /frees/);
  assert.match(cli(["onboarding", "answer", "driving.record", "One ticket, May 2019"]).out, /frees 1 held/);
  assert.match(cli(["queue", "next"]).out, /\[held\] Acme/);
}));

test("a hold for an answer names the question", fixture((_fx, cli) => {
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  assert.match(cli(["app", "hold", dir, "--reason", "an odd question", "--tried", "read the form", "--kind", "answer"], 1).err, /needs --waits <catalog-id>/);
}));

test("every hold ends: the fourth day it is still blocked closes it, and so does its posting's close date", fixture((fx, cli, hold) => {
  const dir = hold("Acme", ["--kind", "upload"]);
  for (const wait of [1, 3, 7]) {
    age(fx, dir, wait - 1);
    assert.match(cli(["queue", "next"]).out, /nothing left to work/, `not before ${wait} day(s)`);
    age(fx, dir, 1);
    assert.match(cli(["queue", "next"]).out, /\[held\] Acme/, `after ${wait} day(s)`);
    cli(["queue", "start", dir]);
    cli(["app", "hold", dir, "--reason", "still no upload", "--tried", "the file input and the chooser", "--kind", "upload"]);
  }
  assert.equal(readDoc<any>(recordPath(fx, dir)).data.status, "skipped");
  age(fx, dir, 60);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  cli(["app", "reopen", dir, "--reason", "uploads work now"]);
  cli(["app", "hold", dir, "--reason", "one more step", "--tried", "the new form", "--kind", "upload"]);
  assert.equal(readDoc<any>(recordPath(fx, dir)).data.status, "blocked", "reopened by the person: its tries start over");

  const closing = hold("Beta", ["--kind", "person-step"]);
  const { data, body } = readDoc<any>(recordPath(fx, closing));
  writeDoc(recordPath(fx, closing), { ...data, closes: day(-1) }, body);
  assert.match(cli(["queue", "next"]).out, /closed 1 held application\(s\)/);
  assert.equal(readDoc<any>(recordPath(fx, closing)).data.status, "skipped");
}));

test("unfinished work comes before new searches, in a day's share, and the rest when the leads run out", fixture((fx, cli, hold) => {
  fx.write("custom/pipeline.yaml", "revisits_per_day: 2\n");
  cli(["searches", "add", "s1", "--url", "https://jobs.example/search"]);
  for (const c of ["Acme", "Beta", "Gamma"]) age(fx, hold(c, ["--kind", "site"]), 2);
  assert.match(cli(["searches", "next"], 1).err, /2 thing\(s\) to work before searching/);
  assert.match(cli(["searches", "next", "--anyway", "the person asked for this search"]).out, /s1/);
  for (let i = 0; i < 2; i++) {
    const dir = cli(["queue", "next"]).out.match(/queue start (\S+)/)![1];
    cli(["queue", "start", dir]);
    cli(["app", "skip", dir, "--reason", "the posting has closed"]);
  }
  assert.match(cli(["queue", "next"]).out, /nothing left to work[\s\S]*1 more unfinished application\(s\) are due after today's share/);
  assert.match(cli(["searches", "next"]).out, /s1/);
  assert.match(cli(["queue", "next", "--all-due"]).out, /\[held\]/);
  assert.match(cli(["run", "end"]).err, /left for the next activation: 1 to work/);
}));

test("an application started and left is picked up again, but not while another worker may be on it", fixture((fx, cli) => {
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  const hoursAgo = new Date(Date.now() - 2 * 3600000);
  utimesSync(recordPath(fx, dir), hoursAgo, hoursAgo);
  assert.match(cli(["queue", "next"]).out, /^\[unfinished\] Acme/);
  cli(["queue", "start", dir]);
  const items = readDoc<{ items: QueueItem[] }>(join(fx.root, "people/pat-lee/queue.md")).data.items;
  assert.deepEqual(items.map((i) => [i.url, i.status]), [["https://acme.example/jobs/1", "in-progress"]]);

}));

/** Lets the claims on queued items lapse, as if their worker stopped two hours ago. */
const lapse = (fx: Fx) => {
  const path = join(fx.root, "people/pat-lee/queue.md");
  fx.write("people/pat-lee/queue.md", readFileSync(path, "utf8").replace(/claimed: \S+/g, `claimed: ${new Date(Date.now() - 2 * 3600000).toISOString()}`));
};

test("a submit that was clicked and never recorded is checked by whoever comes next, and never clicked again unchecked", fixture((fx, cli) => {
  cli(["queue", "add", "--url", "https://acme.example/jobs/1", "--company", "Acme", "--role", "Analyst"]);
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1", "--worker", "chrome"]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  const submitting = ["app", "submitting", dir, "--no-tailor", "no upload", "--no-letter", "no place for one"];
  cli([...submitting, "--worker", "chrome"]);
  assert.match(cli(["queue", "next", "--worker", "brave"]).out, /nothing left to work/, "chrome may be at the click right now");
  lapse(fx);
  const next = cli(["queue", "next", "--worker", "brave", "--count", "5"]).out;
  assert.match(next, /^\[clicked\] Acme[\s\S]*never send it again unchecked/);
  assert.equal(next.match(/Acme/g)?.length, 1, "not offered a second time as a posting to continue");
  cli(["queue", "start", dir, "--worker", "brave"]);
  assert.match(cli(submitting, 1).err, /already clicked at .*look for a confirmation/);
  cli([...submitting, "--not-sent", "no mail, and the form is still open unsent"]);

  // Held again and again, it stays open until someone has checked: it may have been sent.
  for (let i = 0; i < 5; i++) {
    cli(["app", "hold", dir, "--reason", "no confirmation either way", "--tried", "site and mail", "--kind", "other"]);
    age(fx, dir, 8);
    cli(["queue", "start", dir]);
  }
  assert.equal(readDoc<any>(recordPath(fx, dir)).data.status, "drafted");
}));

test("a worker that read the records before another took an application up never undoes that claim", fixture((fx, cli, hold) => {
  const dir = hold("Acme", ["--kind", "site"]);
  age(fx, dir, 2);
  cli(["queue", "add", "--url", "https://beta.example/jobs/9"]);
  // The posting's own link takes the application up too, record and all.
  cli(["queue", "start", dir, "--worker", "chrome"]);
  cli(["app", "hold", dir, "--reason", "again", "--tried", "x", "--kind", "site"]);
  age(fx, dir, 8);
  const queue = join(fx.root, "people/pat-lee/queue.md");
  assert.match(readFileSync(queue, "utf8"), /acme\.example/);
  cli(["queue", "start", "https://acme.example/jobs/1", "--worker", "chrome"]);
  assert.equal(readDoc<any>(recordPath(fx, dir)).data.status, "drafted");
  const before = readFileSync(queue, "utf8");
  assert.doesNotMatch(cli(["queue", "next", "--count", "5", "--worker", "brave"]).out, /Acme|acme/);
  assert.equal(readFileSync(queue, "utf8"), before);
}));

test("applications without a link each have their own place in the queue, and their outcome closes it", fixture((fx, cli) => {
  const dirs = ["Acme", "Beta"].map((company) => {
    const dir = cli(["app", "new", "--company", company, "--role", "Analyst", "--source", "Referral"]).out.trim();
    verifyFixtureApplication(fx.root, dir);
    cli(["app", "hold", dir, "--reason", "stuck", "--tried", "asked for the link", "--kind", "site"]);
    age(fx, dir, 2);
    cli(["queue", "start", dir]);
    cli(["app", "hold", dir, "--reason", "stuck", "--tried", "asked again", "--kind", "site"]);
    age(fx, dir, 8);
    cli(["queue", "start", company === "Acme" ? "1" : "2"]);
    assert.equal(readDoc<any>(recordPath(fx, dir)).data.status, "drafted", "taken up by its number too");
    return dir;
  });
  cli(["app", "submit", dirs[0]]);
  cli(["app", "skip", dirs[1], "--reason", "filled"]);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
}));

test("leave to act is a recorded yes or no, never read out of the person's wording", fixture((fx, cli, hold) => {
  for (const words of ["Check with me before sending each one", "I approve; don't ask me each time", "Fill them in, but I press submit myself"]) {
    assert.match(cli(["onboarding", "answer", "consent.standing-approval", words], 2).err, /--grants yes[\s\S]*--grants no/, words);
  }
  assert.match(cli(["onboarding", "answer", "background.drivers-license", "No", "--grants", "yes"], 2).err, /--grants takes yes or no, and goes with/);
  const plain: [string, boolean | undefined][] = [["Yes", true], ["The agent", true], ["the agent with a session password", true], ["No", false], ["The person", false], ["not the agent, I'll do it", undefined], ["The agent signs in, but leave new accounts to the person", undefined]];
  for (const [answer, expected] of plain) assert.equal(grantsLeave({ answer }), expected, answer);

  // Refused: a confirmation may be held, and each application goes out only on the person's own words for it.
  cli(["onboarding", "answer", "consent.standing-approval", "Check with me before sending each one", "--grants", "no", "--save"]);
  const dir = hold("Acme", ["--kind", "confirmation"]);
  age(fx, dir, 2);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  cli(["app", "reopen", dir, "--reason", "they are here"]);
  const submitting = ["app", "submitting", dir, "--no-tailor", "no upload", "--no-letter", "no place for one"];
  assert.match(cli(submitting, 1).err, /approves each application themselves/);
  cli([...submitting, "--approved", "yes, send Acme"]);
  assert.equal(readDoc<any>(recordPath(fx, dir)).data.approved_by_person, "yes, send Acme");

  // Given: the same words would have said the opposite, but the recorded yes is what counts, and it carries over.
  cli(["onboarding", "answer", "consent.standing-approval", "I approve; don't ask me each time", "--grants", "yes", "--save"]);
  cli(["run", "end"]);
  cli(["onboarding", "start", "--fresh"]);
  assert.match(cli(["app", "hold", dir, "--reason", "confirm", "--tried", "x", "--kind", "confirmation"], 1).err, /already answered/);

  // An answer written before this was recorded is neither: nothing is sent on it until someone records which it is.
  fx.write("people/pat-lee/session.local.md", "---\ntype: session-answers\nperson: pat-lee\n---\n\n### consent.standing-approval\n- Answer: Go for it\n- Policy: person\n");
  const other = cli(["app", "new", "--company", "Beta", "--role", "Analyst", "--url", "https://beta.example/jobs/1"]).out.trim();
  verifyFixtureApplication(fx.root, other);
  assert.match(cli(["app", "submitting", other, "--no-tailor", "x", "--no-letter", "x"], 1).err, /does not say plainly/);
  assert.match(cli(["run", "start"]).err, /first: record whether these answers let you go ahead .*consent\.standing-approval/);
}));

test("a deadline brings a hold back before it passes, and stays with the application while it is worked", fixture((fx, cli, hold) => {
  const dir = hold("Acme", ["--kind", "person-step", "--due", day(2)]);
  age(fx, dir, 1);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  const { data, body } = readDoc<any>(recordPath(fx, dir));
  writeDoc(recordPath(fx, dir), { ...data, due: day(1) }, body);
  assert.match(cli(["queue", "next"]).out, new RegExp(`\\[held\\] Acme[\\s\\S]*due ${day(1)}`), "the day before, not in two weeks");
  cli(["queue", "add", "--url", "https://beta.example/jobs/1", "--company", "Beta", "--role", "Analyst"]);
  cli(["queue", "start", dir, "--worker", "chrome"]);
  lapse(fx);
  assert.match(cli(["queue", "next", "--worker", "brave"]).out, /Acme/, "it still comes before a fresh posting when its worker stops");
  assert.equal(readDoc<any>(recordPath(fx, dir)).data.due, day(1));
}));

test("a step a sent application waits on comes back as work until it is resolved", fixture((fx, cli) => {
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  cli(["app", "submit", dir]);
  fx.write("people/pat-lee/session.local.md", "---\ntype: session-answers\nperson: pat-lee\n---\n");
  cli(["app", "hold", dir, "--reason", "the recruiter asks for interview times", "--kind", "answer", "--waits", "availability.interview-times"]);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  assert.match(cli(["onboarding", "answer", "availability.interview-times", "Weekday mornings", "--ask", "When can you interview?"]).out, /sent applications with a step waiting on availability\.interview-times/);
  assert.match(cli(["queue", "next"]).out, /^\[pending\] Acme[\s\S]*the recruiter asks for interview times[\s\S]*app resolve/);
  cli(["queue", "start", dir, "--worker", "chrome"]);
  assert.match(cli(["queue", "next", "--worker", "brave"]).out, /nothing left to work/, "one worker does it");
  assert.match(cli(["queue", "start", dir, "--worker", "brave"], 1).err, /being worked by worker chrome/);
  cli(["app", "resolve", dir]);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);

  // A step the host refused waits its turn instead of coming straight back.
  cli(["onboarding", "answer", "accounts.handling", "The agent with a session password"]);
  cli(["app", "hold", dir, "--reason", "needs an account at the employer", "--kind", "account", "--refused", "the host forbids account creation"]);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
}));

test("only an application can be held, so that nothing held is lost", fixture((_fx, cli) => {
  cli(["queue", "add", "--url", "https://acme.example/jobs/1"]);
  assert.match(cli(["queue", "done", "https://acme.example/jobs/1", "--outcome", "held"], 1).err, /only an application can be held/);
}));

test("nothing is handed out to finish while the person's standing approval is open", fixture((fx, cli, hold) => {
  age(fx, hold("Acme", ["--kind", "site"]), 2);
  fx.write("people/pat-lee/session.local.md", "---\ntype: session-answers\nperson: pat-lee\n---\n");
  fx.write("people/pat-lee/answers.md", readFileSync(join(fx.root, "people/pat-lee/answers.md"), "utf8").replace(/### consent\.standing-approval\n(?:- .*\n)+\n?/, ""));
  assert.match(cli(["queue", "next"]).out, /nothing left to work[\s\S]*1 unfinished application\(s\) wait for the person's consent\.standing-approval/);
}));

test("an open essential question stops only the forms that ask it", fixture((fx, cli) => {
  const answers = join(fx.root, "people/pat-lee/answers.md");
  const without = (id: string) => fx.write("people/pat-lee/answers.md", readFileSync(answers, "utf8").replace(new RegExp(`### ${id.replace(".", "\\.")}\\n(?:- .*\\n)+\\n?`), ""));
  without("driving.record");
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  const submitting = ["app", "submitting", dir, "--no-tailor", "no upload", "--no-letter", "no place for one"];
  assert.match(cli(submitting, 1).err, /driving\.record/);
  fx.write("people/pat-lee/session.local.md", "---\ntype: session-answers\nperson: pat-lee\n---\n");
  without("consent.standing-approval");
  assert.match(cli([...submitting, "--not-asked", "driving.record,consent.standing-approval"], 1).err, /open \(consent\.standing-approval\)/, "the approval covers every form");
  cli(["onboarding", "answer", "consent.standing-approval", "Yes, apply for me", "--grants", "yes"]);
  cli([...submitting, "--not-asked", "driving.record"]);
}));

test("a follow-up that is due is handed out, recorded, spaced, and ended; a moot one is not work", fixture((fx, cli) => {
  const sent = (company: string, contact: string[], due: string) => {
    const dir = cli(["app", "new", "--company", company, "--role", "Analyst", "--url", `https://${company.toLowerCase()}.example/jobs/1`, ...contact]).out.trim();
    verifyFixtureApplication(fx.root, dir);
    cli(["app", "submit", dir, "--follow-up", due]);
    return dir;
  };
  const mail = ["--contact-email", "kim@acme.example"];
  const dir = sent("Acme", mail, day(0));
  sent("Beta", [], day(0));
  sent("Gamma", ["--contact-email", "no-reply@gamma.example"], day(0));
  sent("Delta", mail, day(-40));
  const all = cli(["queue", "next", "--count", "9"]).out;
  assert.match(all, /^\[follow-up\] Acme/);
  cli(["queue", "start", dir, "--worker", "chrome"]);
  assert.match(cli(["queue", "start", dir, "--worker", "brave"], 1).err, /being worked by worker chrome/);
  assert.match(cli(["queue", "next", "--worker", "brave"]).out, /nothing left to work/, "one worker writes it");
  assert.doesNotMatch(all, /Beta|Gamma|Delta/);
  assert.match(cli(["status"]).out, /follow-ups due: 1 \(3 more have nobody to write to or are too late to help\)/);
  cli(["app", "follow-up", dir], 1);
  assert.match(cli(["app", "follow-up", dir, "--sent", "Kim, by email"]).out, new RegExp(`next follow-up ${day(7)}`));
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  assert.match(cli(["app", "follow-up", dir, "--sent", "Kim, by email"], 1).err, /already followed up today/, "never twice in a day");
  age(fx, dir, 7);
  assert.match(cli(["app", "follow-up", dir, "--sent", "Kim, by email"]).out, /no further follow-up/, "two at most by default");
  assert.equal(readDoc<any>(recordPath(fx, dir)).data.follow_up, undefined);

  const draft = sent("Epsilon", mail, day(0));
  assert.match(cli(["app", "follow-up", draft, "--drafted"]).out, /drafted for the person to send/);
  assert.match(cli(["status"]).out, /send the drafted follow-up/);
  assert.match(cli(["app", "follow-up", draft, "--sent", "Kim, by the person"]).out, new RegExp(`drafted follow-up sent .*next follow-up ${day(7)}`));
  assert.doesNotMatch(cli(["status"]).out, /send the drafted follow-up/);
}));

test("an accounts answer that splits the work leaves the person's part to the person", fixture((fx, cli, hold) => {
  cli(["onboarding", "answer", "accounts.handling", "Agent handles sign-ins; person handles creation of credentials", "--grants", "no"]);
  const dir = hold("Acme", ["--kind", "account"]);
  age(fx, dir, 2);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  assert.match(cli(["onboarding", "answer", "accounts.handling", "The agent with a session password"]).out, /frees 1 held/);
}));
