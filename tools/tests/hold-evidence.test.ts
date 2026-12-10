// A hold records what was attempted on that posting, and every outcome says which tabs to close.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readDoc } from "../src/lib/frontmatter.ts";
import { makeFixture, REAL_ROOT, verifyFixtureApplication, answerEssentials } from "./helpers/fixture.ts";

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: (args: string[], expected?: number) => { out: string; err: string }) => void) {
  return () => {
    const fx = makeFixture();
    answerEssentials(fx.root);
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

test("a hold without what was tried on this posting is refused and changes nothing", fixture((fx, cli) => {
  cli(["queue", "add", "--url", "https://boards.example/j/1", "--company", "Acme", "--role", "Analyst"]);
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1", "--source", "https://boards.example/j/1"]).out.trim();
  const files = ["record.md", "../../queue.md"].map((f) => join(fx.root, dir, f));
  const before = files.map((f) => readFileSync(f, "utf8"));
  assert.match(cli(["app", "hold", dir, "--reason", "upload failed on another form", "--kind", "upload"], 1).err, /app hold needs --tried[\s\S]*not an attempt on this one/);
  assert.deepEqual(files.map((f) => readFileSync(f, "utf8")), before);
}));

test("a hold keeps what was tried and what reopens it; the waiting list shows when it is worked again", fixture((fx, cli) => {
  cli(["queue", "add", "--url", "https://boards.example/j/1", "--company", "Acme", "--role", "Analyst"]);
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1", "--source", "https://boards.example/j/1"]).out.trim();
  const out = cli(["app", "hold", dir, "--reason", "resume upload did not attach", "--tried", "file chooser, then the paste box", "--retry", "a fresh page next activation", "--kind", "upload"]).out;
  assert.match(out, /tabs: close the tabs this posting opened \(https:\/\/acme\.example\/jobs\/1, https:\/\/boards\.example\/j\/1\); the record keeps the links/);
  const { data, body } = readDoc<{ status: string; hold_tried: string; retry_when: string }>(join(fx.root, dir, "record.md"));
  assert.equal(data.status, "blocked");
  assert.equal(data.hold_tried, "file chooser, then the paste box");
  assert.equal(data.retry_when, "a fresh page next activation");
  assert.match(body, /held — resume upload did not attach; tried: file chooser, then the paste box; retry when: a fresh page next activation/);
  const status = cli(["status"]).out;
  assert.match(status, /to work again now: 0; 1 later, from \d{4}-\d{2}-\d{2}\n/);
  assert.match(status, /upload \(1\):\n.*\(Acme — Analyst\): resume upload did not attach \(since \d{4}-\d{2}-\d{2}\) \[again \d{4}-\d{2}-\d{2}\] \[retry when: a fresh page next activation\]\n/);
  assert.doesNotMatch(status, /tried:/);
}));

test("a step waiting for the person keeps its form tab only while they are there; skip and submit name the tabs to close; a sent application's pending step needs no attempt", fixture((fx, cli) => {
  const ready = cli(["app", "new", "--company", "Beta", "--role", "Analyst", "--url", "https://beta.example/jobs/2"]).out.trim();
  assert.match(cli(["app", "hold", ready, "--reason", "binding arbitration terms", "--tried", "filled every field; stopped at the terms", "--unsettled", "the approval leaves out arbitration", "--kind", "confirmation"]).out,
    /tabs: keep this posting's form tab \(https:\/\/beta\.example\/jobs\/2\) only while the person is here to confirm the step; otherwise close it/);
  assert.match(cli(["app", "skip", ready, "--reason", "the role closed"]).out, /tabs: close the tabs this posting opened \(https:\/\/beta\.example\/jobs\/2\)/);

  const sent = cli(["app", "new", "--company", "Gamma", "--role", "Analyst", "--url", "https://gamma.example/jobs/3"]).out.trim();
  verifyFixtureApplication(fx.root, sent);
  cli(["app", "submitting", sent, "--no-tailor", "the fixture form takes no resume file", "--no-letter", "the fixture form has no place for a letter"]);
  assert.match(cli(["app", "submit", sent, "--confirmation", "Thanks for applying"]).out, /tabs: close the tabs this posting opened \(https:\/\/gamma\.example\/jobs\/3\)/);
  assert.match(cli(["app", "hold", sent, "--reason", "assessment link emailed", "--kind", "person-step"]).out, /stays submitted; pending: assessment link emailed/);
}));

test("an account step handed to the agent is held only with the refusal an attempt met; the person's own account steps hold as before", fixture((fx, cli) => {
  cli(["onboarding", "answer", "accounts.handling", "The agent with a session password"]);
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  const before = readFileSync(join(fx.root, dir, "record.md"), "utf8");
  assert.match(cli(["app", "hold", dir, "--reason", "needs an account", "--tried", "reached the sign-in page", "--kind", "account"], 1).err, /accounts\.handling hands sign-ins and new accounts to you[\s\S]*--refused/);
  assert.equal(readFileSync(join(fx.root, dir, "record.md"), "utf8"), before);
  cli(["app", "hold", dir, "--reason", "sign-up blocked", "--tried", "filled the sign-up form", "--refused", "the site said account creation is unavailable", "--kind", "account"]);
  const { data, body } = readDoc<{ hold_refused: string }>(join(fx.root, dir, "record.md"));
  assert.equal(data.hold_refused, "the site said account creation is unavailable");
  assert.match(body, /held — sign-up blocked; tried: filled the sign-up form; refused: the site said account creation is unavailable/);
  cli(["onboarding", "answer", "accounts.handling", "The person"]);
  const theirs = cli(["app", "new", "--company", "Beta", "--role", "Analyst", "--url", "https://beta.example/jobs/2"]).out.trim();
  cli(["app", "hold", theirs, "--reason", "needs the person's account", "--tried", "found the account step at capture", "--kind", "account"]);
}));
