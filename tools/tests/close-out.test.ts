// Open work never piles up: it closes itself by age and by number, in code, and stays closed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readDoc } from "../src/lib/frontmatter.ts";
import type { QueueItem } from "../src/lib/queue.ts";
import { answerEssentials, makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

type Fx = ReturnType<typeof makeFixture>;
const day = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA");

function fixture(fn: (fx: Fx, cli: (args: string[], expected?: number) => { out: string; err: string }) => void) {
  return () => {
    const fx = makeFixture();
    answerEssentials(fx.root);
    const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root, NODE_NO_WARNINGS: "1" };
    delete env.RESUMES_WORKER;
    const cli = (args: string[], expected = 0) => {
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    try { fn(fx, cli); } finally { fx.cleanup(); }
  };
}
/** An application started some days ago and last written to then. */
const add = (fx: Fx, name: string, age: number, fields: string) => {
  const path = fx.write(`people/pat-lee/applications/${day(-age)}_${name}_role/record.md`, `---\ntype: application\nperson: pat-lee\ncompany: ${name}\nrole: Role\nurl: https://${name}.example/1\nupdated: "${day(-age)}"\n${fields}\n---\n`);
  const then = new Date(Date.now() - Math.max(age, 0.5) * 86400000);
  utimesSync(path, then, then);
  return path;
};
const records = (fx: Fx) => Object.fromEntries(readdirSync(join(fx.root, "people/pat-lee/applications")).map((d) => [d.split("_")[1], readDoc<any>(join(fx.root, "people/pat-lee/applications", d, "record.md")).data]));
const statuses = (fx: Fx) => Object.fromEntries(Object.entries(records(fx)).map(([k, r]) => [k, r.status]));
const queue = (fx: Fx, items: string) => fx.write("people/pat-lee/queue.md", `---\ntype: queue\nperson: pat-lee\nitems:\n${items}---\n`);
const items = (fx: Fx) => Object.fromEntries(readDoc<{ items: QueueItem[] }>(join(fx.root, "people/pat-lee/queue.md")).data.items.map((i) => [new URL(i.url).host.split(".")[0], i.status]));

test("a run's start closes what has been open for over two weeks, and leaves what is recent, dated ahead, in hand, or sent", fixture((fx, cli) => {
  add(fx, "held", 15, "status: blocked\nhold_kind: answer\nwaits_on: driving.record");
  add(fx, "captcha", 15, "status: blocked\nhold_kind: captcha");
  add(fx, "clicked", 15, "status: blocked\nsubmit_clicked: 2026-01-01T10:00:00-07:00");
  add(fx, "draft", 15, "status: drafted");
  add(fx, "edge", 14, "status: blocked");
  add(fx, "dated", 40, `status: blocked\ndue: "${day(2)}"`);
  add(fx, "working", 40, "status: drafted");
  add(fx, "shut", 3, `status: blocked\ncloses: "${day(-1)}"`);
  add(fx, "sent", 40, `status: submitted\napplied: "${day(-40)}"`);
  add(fx, "step", 40, `status: submitted\napplied: "${day(-40)}"\npending: a questionnaire\npending_since: "${day(-15)}"`);
  add(fx, "returned", 40, `status: blocked\nevents:\n  - { kind: reopened, on: "${day(-3)}", recorded_at: "${day(-3)}T10:00:00-07:00", note: reopened — the person asked }`);
  add(fx, "retried", 40, `status: blocked\nevents:\n  - { kind: reopened, on: "${day(-3)}", recorded_at: "${day(-3)}T10:00:00-07:00", note: reopened — taken up again }`);
  queue(fx, `  - { url: "https://oldpost.example/1", found: "${day(-15)}", status: queued }\n  - { url: "https://newpost.example/1", found: "${day(-2)}", status: queued }\n  - { url: "https://datedpost.example/1", found: "${day(-30)}", status: queued, closes: "${day(4)}" }\n  - { url: "https://working.example/1", found: "${day(-40)}", status: in-progress, worker: brave, claimed: "${new Date().toISOString()}" }\n`);
  fx.write("people/pat-lee/inbox.md", `---\ntype: inbox\nperson: pat-lee\n---\n\n# Inbox\n\n### ${day(-20)} Old (site): "Old question?"\n- Answer used: No\n\n### ${day(-1)} New (site): "New question?"\n- Answer used: No\n\n### A suggestion written by hand\nKeep me.\n`);

  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /closed 6 application\(s\), 1 queued posting\(s\), 1 pending step\(s\), 1 inbox entr\(ies\), too old or no longer accepting applications; nothing to do about them/);
  assert.deepEqual(statuses(fx), { held: "skipped", captcha: "skipped", clicked: "skipped", draft: "skipped", shut: "skipped", retried: "skipped", edge: "blocked", dated: "blocked", working: "drafted", sent: "submitted", step: "submitted", returned: "blocked" });
  assert.equal(records(fx).step.pending, undefined);
  assert.match(records(fx).clicked.events.at(-1).note, /may have been sent/);
  assert.deepEqual(items(fx), { oldpost: "done", newpost: "queued", datedpost: "queued", working: "in-progress" });
  const inbox = readFileSync(join(fx.root, "people/pat-lee/inbox.md"), "utf8");
  assert.doesNotMatch(inbox, /Old question/);
  assert.match(inbox, /New question[\s\S]*Keep me/);
  assert.doesNotMatch(cli(["queue", "next"]).out, /^closed/m, "once is enough");
}));

test("a damaged record closes too, and one that cannot be read never stops the others or a run", fixture((fx, cli) => {
  const unclosed = add(fx, "unclosed", 20, "status: blocked");
  fx.write(`people/pat-lee/applications/${day(-20)}_unclosed_role/record.md`, `${readFileSync(unclosed, "utf8")}\nText.\n\n<!-- never closed\n`);
  add(fx, "fine", 20, "status: blocked");
  const broken = fx.write(`people/pat-lee/applications/${day(-20)}_broken_role/record.md`, "---\ntype: application\nstatus: blocked\nstatus: blocked\n---\n");
  assert.match(cli(["run", "start"]).err, /closed 2 application\(s\)/);
  assert.match(readFileSync(unclosed, "utf8"), /^status: skipped$[\s\S]*expired: open for more than 14 days[\s\S]*<!-- never closed\n$/m);
  assert.match(readFileSync(broken, "utf8"), /status: blocked\nstatus: blocked/);
}));

test("only the newest stay open, however many are held in one day", fixture((fx, cli) => {
  fx.write("custom/pipeline.yaml", "open_limit: 3\n");
  for (let i = 1; i <= 6; i++) add(fx, `a${i}`, i, "status: blocked");
  add(fx, "dated", 9, `status: blocked\ndue: "${day(2)}"`);
  assert.match(cli(["queue", "next"]).out, /closed 3 application\(s\)/);
  assert.deepEqual(Object.entries(statuses(fx)).filter(([, s]) => s === "blocked").map(([n]) => n).sort(), ["a1", "a2", "a3", "dated"]);
}));

test("what was closed for its age never comes back as work: not from a search, a later answer, or the queue", fixture((fx, cli) => {
  fx.write("people/pat-lee/answers.md", readFileSync(join(fx.root, "people/pat-lee/answers.md"), "utf8").replace(/### driving\.record\n(?:- .*\n)+\n/, ""));
  add(fx, "held", 15, "status: blocked\nhold_kind: answer\nwaits_on: driving.record");
  queue(fx, `  - { url: "https://oldpost.example/1", found: "${day(-15)}", status: queued }\n`);
  cli(["queue", "next"]);
  assert.match(cli(["queue", "add", "--url", "https://held.example/1", "--company", "held", "--role", "Role"]).out, /not added/);
  assert.match(cli(["queue", "add", "--url", "https://oldpost.example/1"]).out, /not added/);
  assert.equal(cli(["onboarding", "answer", "driving.record", "Clean"]).out, "driving.record: Clean\n");
  assert.match(cli(["queue", "next", "--all-due"]).out, /nothing left to work/);
  assert.match(cli(["queue", "list", "--rule", "driving.record"]).out, /^0 skipped/);
}));

test("queue clear --all closes everything open, and status has nothing left to work through", fixture((fx, cli) => {
  add(fx, "held", 1, "status: blocked");
  add(fx, "clicked", 1, "status: drafted\nsubmit_clicked: 2026-01-01T10:00:00-07:00");
  add(fx, "dated", 1, `status: blocked\ndue: "${day(2)}"`);
  add(fx, "sent", 10, `status: submitted\napplied: "${day(-10)}"\nfollow_up: "${day(-3)}"\npending: an assessment\ndue: "${day(5)}"\ncontact:\n  email: kim@sent.example`);
  add(fx, "talking", 10, `status: interviewing\napplied: "${day(-10)}"\ninterviews: ["${day(3)}T10:00:00-07:00"]`);
  queue(fx, `  - { url: "https://q.example/1", found: "${day(0)}", status: queued, pick: true, closes: "${day(4)}" }\n  - { url: "https://dated.example/1", found: "${day(-1)}", status: in-progress }\n`);
  fx.write("people/pat-lee/inbox.md", `---\ntype: inbox\nperson: pat-lee\n---\n\n# Inbox\n\n### ${day(0)} New (site): "New question?"\n- Answer used: No\n\n### By hand\nText.\n`);
  const before = statuses(fx);
  assert.match(cli(["queue", "clear", "--all", "--dry-run"]).out, /^would close 3 application\(s\), 1 queued posting\(s\), 1 pending step\(s\), 1 follow-up\(s\), 2 inbox entr\(ies\)\n/);
  assert.deepEqual(statuses(fx), before, "a dry run changes nothing");
  assert.match(cli(["queue", "clear", "--all"]).out, /^closed 3 application\(s\)/);
  assert.deepEqual(statuses(fx), { held: "skipped", clicked: "skipped", dated: "skipped", sent: "submitted", talking: "interviewing" });
  assert.deepEqual(items(fx), { q: "done", dated: "done" });
  const status = cli(["status"]).out;
  assert.match(status, /held: 0\n[\s\S]*queue: 0 open, 0 stale\nfollow-ups due: 0\ninbox entries: 0/);
  assert.match(status, /interviews: 1 coming up/, "an interview is not open work to close");
  assert.doesNotMatch(status, /step pending|SUBMIT CLICKED/);
  assert.match(cli(["queue", "next"]).out, /nothing left to work/);
  assert.match(cli(["queue", "clear", "--all"]).out, /nothing to close/);
  cli(["check"]);
  cli(["queue", "clear", "--all", "--older-than", "3"], 1);
}));

test("nothing a worker has in hand is closed: an application just started, or a claimed step", fixture((fx, cli) => {
  fx.write("custom/pipeline.yaml", "open_limit: 1\n");
  for (const n of ["zeta", "zulu"]) add(fx, n, 0, "status: blocked");
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1", "--worker", "brave"]).out.trim();
  add(fx, "step", 40, `status: submitted\napplied: "${day(-40)}"\nfollow_up: "${day(-1)}"\npending: a questionnaire\npending_since: "${day(-20)}"\nstep_claim: { worker: brave, claimed: "${new Date().toISOString()}" }`);
  cli(["run", "start", "--worker", "chrome"]);
  assert.deepEqual(statuses(fx), { acme: "drafted", step: "submitted", zeta: "skipped", zulu: "blocked" });
  assert.equal(records(fx).step.pending, "a questionnaire");
  assert.match(cli(["queue", "clear", "--all", "--worker", "chrome"]).out, /closed 1 application\(s\); 2 a worker has in hand right now left alone/);
  assert.equal(records(fx).step.follow_up, day(-1));
  cli(["app", "skip", dir, "--reason", "filled", "--worker", "brave"]);
  assert.match(cli(["app", "submitting", dir, "--worker", "brave"], 1).err, /scam review|app reopen it before sending/);
}));

test("a step held again and again on a sent application still ends with its age", fixture((fx, cli) => {
  add(fx, "step", 40, `status: submitted\napplied: "${day(-40)}"\npending: a questionnaire\npending_since: "${day(-13)}"\npending_held: "${day(-8)}"`);
  assert.match(cli(["queue", "next"]).out, /\[pending\] step/);
  cli(["app", "hold", "step_role", "--reason", "still waiting", "--kind", "person-step"]);
  assert.equal(records(fx).step.pending_since, day(-13), "its age runs from the first time");
  assert.match(cli(["queue", "next"]).out, /nothing left to work/, "and it waits its turn again");
  const path = `people/pat-lee/applications/${day(-40)}_step_role/record.md`;
  fx.write(path, readFileSync(join(fx.root, path), "utf8").replace(/pending_since: .*/, `pending_since: "${day(-15)}"`));
  assert.match(cli(["queue", "next"]).out, /closed 1 pending step\(s\)/);
}));

test("no kind of open work grows without limit, and one item without a date stops nothing", fixture((fx, cli) => {
  fx.write("custom/pipeline.yaml", "open_limit: 2\nqueue_limit: 2\n");
  for (let i = 1; i <= 4; i++) add(fx, `far${i}`, i, `status: blocked\ncloses: "${day(200)}"`);
  add(fx, "near", 30, `status: blocked\ncloses: "${day(3)}"`);
  queue(fx, `  - { url: "https://undated.example/1", status: queued }\n  - { url: "https://pick.example/1", found: "${day(-9)}", status: queued, pick: true }\n${[1, 2, 3].map((i) => `  - { url: "https://q${i}.example/1", found: "${day(-i)}", status: queued }\n`).join("")}`);
  assert.match(cli(["queue", "next"]).out, /closed 2 application\(s\), 3 queued posting\(s\)/);
  assert.deepEqual(statuses(fx), { far1: "blocked", far2: "blocked", far3: "skipped", far4: "skipped", near: "blocked" });
  assert.deepEqual(items(fx), { undated: "queued", pick: "queued", q1: "done", q2: "done", q3: "done" });
}));

test("what the person reopens stays open", fixture((fx, cli) => {
  queue(fx, `  - { url: "https://old.example/1", found: "${day(-40)}", status: queued }\n`);
  cli(["queue", "next"]);
  assert.deepEqual(items(fx), { old: "done" });
  cli(["queue", "reopen", "https://old.example/1"]);
  assert.match(cli(["queue", "next"]).out, /old\.example/);
}));

test("the person's own sections in the inbox stay, whatever leaves around them", fixture((fx, cli) => {
  fx.write("people/pat-lee/inbox.md", `---\ntype: inbox\nperson: pat-lee\n---\n\n# Inbox\n\n### ${day(-20)} Old (site): "Old question?"\n- Answer used: No\n\n## My own notes\n\nCall Kim.\n\n### ${day(-20)} Older (site): "Another?"\n- Answer used: No\n`);
  cli(["run", "start"]);
  assert.equal(readFileSync(join(fx.root, "people/pat-lee/inbox.md"), "utf8"), "---\ntype: inbox\nperson: pat-lee\n---\n\n# Inbox\n\n## My own notes\n\nCall Kim.\n");
}));

test("inbox accepts answers with optional attribution", fixture((fx, cli) => {
  cli(["inbox", "add", "--question", "Largest team?", "--answer", "24"]);
  cli(["inbox", "add", "--question", "Projects?", "--answer", "18", "--decided", "generated"]);
  const inbox = readFileSync(join(fx.root, "people/pat-lee/inbox.md"), "utf8");
  assert.match(inbox, /Answer used: 24\n- Decided by: unspecified/);
  assert.match(inbox, /Answer used: 18\n- Decided by: generated/);
}));

test("questions that differ, or got a different answer, each wait in the inbox", fixture((_fx, cli) => {
  const ask = (question: string, answer: string) => cli(["inbox", "add", "--company", "Acme", "--site", "x", "--question", question, "--answer", answer, "--decided", "person"]).out;
  assert.match(ask("Years of experience with C++?", "8"), /^added/);
  assert.match(ask("Years of experience with C#?", "8"), /^added/);
  assert.match(ask("Years of experience with C++?", "3"), /^added/);
  assert.match(ask("years of experience with C++", "8"), /^not added: the same question/);
}));

test("the same question from many forms waits in the inbox once", fixture((fx, cli) => {
  for (const company of ["Acme", "Beta"]) cli(["inbox", "add", "--company", company, "--site", "x", "--question", "Do you own a boat?", "--answer", "No", "--decided", "person"]);
  cli(["inbox", "add", "--company", "Gamma", "--site", "x", "--question", "Do you own a car?", "--answer", "No", "--decided", "person"]);
  assert.equal(cli(["inbox"]).out.trim().split("\n").length, 2);
}));
