// Several agents work one person's records at once, over months: no command loses what another wrote, one that was
// killed blocks nobody, and what is finished stays known without slowing every step.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stringify } from "../src/lib/frontmatter.ts";
import { answerEssentials, makeFixture, REAL_ROOT, verifyFixtureApplication } from "./helpers/fixture.ts";

type Fx = ReturnType<typeof makeFixture>;
type Result = { code: number | null; out: string; err: string };
const PERSON = "people/pat-lee", CLI = join(REAL_ROOT, "tools/src/cli.ts");
const read = (fx: Fx, path: string) => readFileSync(join(fx.root, path), "utf8");

function environment(fx: Fx): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root };
  delete env.RESUMES_WORKER;
  delete env.CODEX_THREAD_ID;
  return env;
}
function cli(fx: Fx, args: string[], expected = 0): { out: string; err: string } {
  const r = spawnSync(process.execPath, [CLI, ...args, "--person", "pat-lee"], { cwd: fx.root, env: environment(fx), encoding: "utf8" });
  assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
  return { out: r.stdout, err: r.stderr };
}
/** Starts every command before waiting for any of them. */
const together = (fx: Fx, commands: string[][]): Promise<Result[]> => Promise.all(commands.map((args) => new Promise<Result>((done) => {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: fx.root, env: environment(fx) });
  let out = "", err = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  child.on("close", (code) => done({ code, out, err }));
})));
const withFixture = (fn: (fx: Fx) => void | Promise<void>) => async () => {
  const fx = makeFixture();
  try { await fn(fx); } finally { fx.cleanup(); }
};
const capture = (fx: Fx, name: string) => cli(fx, ["app", "new", "--company", name, "--role", "Analyst", "--url", `https://jobs.example/${name}`]).out.trim();

test("commands started while another is writing all keep what it wrote, and what each other wrote", withFixture(async (fx) => {
  const dir = capture(fx, "acme"), p = ["--person", "pat-lee"], n = [1, 2, 3];
  for (const i of n) cli(fx, ["searches", "add", `s${i}`, "--url", `https://jobs.example/search/${i}`]);
  cli(fx, ["employers", "block", "Blocked first"]);
  cli(fx, ["sitenote", "jobs.example", "behaviour first"]);
  // The other writer has read these files, and saves its changes a moment after the commands start.
  const changes = [
    [`${dir}/record.md`, /^status: drafted$/m, "status: drafted\nlocation: Springfield"],
    [`${PERSON}/employers.md`, "company: Blocked first", "company: Blocked meanwhile"],
    [`${PERSON}/searches.md`, "id: s1", "id: s1\n    query: analyst"],
    ["custom/site-notes.md", "behaviour first", "behaviour meanwhile"],
  ].map(([path, from, to]) => [path as string, read(fx, path as string).replace(from, to as string)]);
  const owner = JSON.stringify({ host: hostname(), pid: process.pid, started: new Date().toISOString() });
  const locks = [`${PERSON}/.queue.local.lock`, "custom/.site-notes.local.lock"].map((path) => fx.write(path, owner));
  const running = together(fx, n.flatMap((i) => [
    ["app", "note", dir, `observation ${i}`, ...p],
    ["employers", "block", `Blocked ${i}`, ...p],
    ["searches", "mark", `s${i}`, "--new", "1", ...p],
    ["sitenote", "jobs.example", `behaviour ${i}`],
  ]));
  await new Promise((done) => setTimeout(done, 2000));
  for (const [path, text] of changes) fx.write(path, text);
  for (const lock of locks) rmSync(lock);
  assert.deepEqual((await running).filter((r) => r.code !== 0), []);

  const record = read(fx, `${dir}/record.md`), employers = read(fx, `${PERSON}/employers.md`), notes = read(fx, "custom/site-notes.md");
  assert.match(record, /^location: Springfield$/m);
  assert.match(employers, /company: Blocked meanwhile/);
  assert.match(notes, /: behaviour meanwhile$/m);
  for (const i of n) {
    assert.match(record, new RegExp(`^- .*: observation ${i}$`, "m"));
    assert.match(employers, new RegExp(`company: Blocked ${i}\\n`));
    assert.match(notes, new RegExp(`: behaviour ${i}$`, "m"));
  }
  assert.match(read(fx, `${PERSON}/searches.md`), /query: analyst/);
  assert.match(cli(fx, ["searches", "list"]).out, /3 searches, 3 new posting/, "every mark counted toward the pass");
  assert.deepEqual(readdirSync(join(fx.root, PERSON)).filter((f) => f.endsWith(".tmp") || f.endsWith(".lock")), []);
}));

test("a submission recorded while the records are busy changes nothing, so it can be recorded again", withFixture((fx) => {
  answerEssentials(fx.root);
  const dir = capture(fx, "acme");
  verifyFixtureApplication(fx.root, dir);
  cli(fx, ["app", "submitting", dir, "--no-tailor", "no resume here", "--no-letter", "no field for it"]);
  const before = read(fx, `${dir}/record.md`), lock = `${PERSON}/.queue.local.lock`;
  fx.write(lock, JSON.stringify({ host: "another-computer", pid: 1, started: new Date().toISOString() }));
  assert.match(cli(fx, ["app", "submit", dir, "--confirmation", "Thank you"], 1).err, /queue is busy: .*Nothing was changed/);
  assert.equal(read(fx, `${dir}/record.md`), before);
  rmSync(join(fx.root, lock));
  cli(fx, ["app", "submit", dir, "--confirmation", "Thank you"]);
  assert.match(read(fx, `${dir}/record.md`), /^status: submitted$/m);
}));

test("two workers that capture the same opening at the same moment make one application", withFixture(async (fx) => {
  // One is seen half made: its directory is there, its record is not yet.
  const made = cli(fx, ["app", "new", "--company", "Beta", "--role", "Analyst", "--requisition", "REQ-1", "--url", "https://one.example/1"]).out.trim(), record = read(fx, `${made}/record.md`);
  rmSync(join(fx.root, made, "record.md"));
  const held = fx.write(`${PERSON}/.queue.local.lock`, JSON.stringify({ host: hostname(), pid: process.pid, started: new Date().toISOString() }));
  const second = together(fx, [["app", "new", "--company", "Beta", "--role", "Analyst", "--requisition", "REQ-1", "--url", "https://two.example/1", "--person", "pat-lee"]]);
  await new Promise((done) => setTimeout(done, 2500));
  fx.write(`${made}/record.md`, record);
  rmSync(held);
  assert.match((await second)[0].err, /another worker captured .* a moment ago/);
  rmSync(join(fx.root, made), { recursive: true });

  const lock = fx.write(`${PERSON}/.queue.local.lock`, JSON.stringify({ host: hostname(), pid: process.pid, started: new Date().toISOString() }));
  const running = together(fx, [["chrome", "Data Analyst"], ["brave", "Reporting Specialist"]].map(([worker, role]) =>
    ["app", "new", "--company", "Acme", "--role", role, "--requisition", "REQ-7", "--url", `https://${worker}.example/7`, "--worker", worker, "--person", "pat-lee"]));
  await new Promise((done) => setTimeout(done, 2500));
  rmSync(lock);
  const results = await running;
  assert.deepEqual(results.map((r) => r.code).sort(), [0, 1], JSON.stringify(results));
  assert.match(results.find((r) => r.code === 1)!.err, /same requisition|captured .* a moment ago/);
  assert.equal(readdirSync(join(fx.root, PERSON, "applications")).length, 1);
}));

test("an answer that frees a hold leaves alone what another worker recorded meanwhile", withFixture(async (fx) => {
  const dir = capture(fx, "acme");
  cli(fx, ["onboarding", "answer", "availability.start", "In a month"]);
  cli(fx, ["app", "hold", dir, "--reason", "asks for a date", "--tried", "the form", "--kind", "answer", "--waits", "availability.start", "--unsettled", "wants an exact date"]);
  const lock = fx.write(`${PERSON}/.queue.local.lock`, JSON.stringify({ host: hostname(), pid: process.pid, started: new Date().toISOString() }));
  const running = together(fx, [["onboarding", "answer", "availability.start", "On 1 March", "--person", "pat-lee"]]);
  await new Promise((done) => setTimeout(done, 2500));
  fx.write(`${dir}/record.md`, read(fx, `${dir}/record.md`).replace("status: blocked", "status: submitted\napplied: 2026-02-01"));
  rmSync(lock);
  assert.deepEqual((await running).map((r) => r.code), [0]);
  assert.match(read(fx, `${dir}/record.md`), /status: submitted\napplied: 2026-02-01/);
}));

test("a posting is skipped once, and not while another worker has it in hand", withFixture((fx) => {
  const url = "https://jobs.example/acme", skip = (worker: string) => cli(fx, ["queue", "skip", "--url", url, "--company", "Acme", "--role", "Analyst", "--reason", "too far", "--worker", worker]).out;
  for (const worker of ["chrome", "brave"]) cli(fx, ["run", "start", "--worker", worker]);
  cli(fx, ["queue", "add", "--url", url, "--company", "Acme", "--role", "Analyst"]);
  cli(fx, ["queue", "start", url, "--worker", "chrome"]);
  assert.match(skip("brave"), /not skipped: worker chrome is working it/);
  assert.match(skip("chrome"), /^skipped /);
  assert.match(skip("brave"), /not skipped: already skipped/);
  assert.match(cli(fx, ["run", "end", "--worker", "chrome"]).out, /1 skipped/);
  assert.match(cli(fx, ["run", "end", "--worker", "brave"]).out, /0 skipped/);
}));

test("the lock of a command that was killed is cleared, and one that may still be held is not", withFixture((fx) => {
  const gone = spawnSync(process.execPath, ["--version"]).pid, lock = `${PERSON}/.queue.local.lock`;
  const held = (owner: Record<string, unknown>) => fx.write(lock, JSON.stringify({ host: hostname(), started: new Date().toISOString(), ...owner }));
  held({ pid: gone });
  cli(fx, ["employers", "block", "First"]);
  assert.equal(existsSync(join(fx.root, lock)), false);
  // One that was itself killed while clearing is named, so that a person can remove it.
  held({ pid: gone });
  const clearing = fx.write(`${lock}.clearing`, "");
  assert.match(cli(fx, ["employers", "block", "Second"], 1).err, /queue is busy[\s\S]*remove \S+\.clearing as well/);
  rmSync(clearing);
  cli(fx, ["employers", "block", "Second"]);
  assert.deepEqual(readdirSync(join(fx.root, PERSON)).filter((f) => f.startsWith(".queue")), [], "nothing is left behind");
  held({ pid: process.pid });
  assert.match(cli(fx, ["employers", "block", "Third"], 1).err, /queue is busy/);
  if (process.platform === "linux") {
    // A sandbox counts its processes on its own: a number unknown here says nothing about one inside.
    held({ pid: gone, pids: readlinkSync("/proc/self/ns/pid").replace(/\d+/, "1") });
    assert.match(cli(fx, ["employers", "block", "Third"], 1).err, /queue is busy/);
  }
}));

test("finished postings leave the queue when a run starts, and are still known, counted, and brought back", withFixture((fx) => {
  const url = (name: string) => `https://jobs.example/${name}`;
  fx.write(`${PERSON}/queue.md`, stringify({ type: "queue", person: "pat-lee", items: [
    { url: url("old"), company: "Old", role: "Analyst", found: "2026-01-15", status: "done", outcome: "skipped", note: "travel", rule: "prefs.travel" },
    { url: url("sent"), company: "Sent", role: "Analyst", found: "2026-02-03", status: "done", outcome: "submitted" },
  ] }, "\n# Queue\n"));
  cli(fx, ["queue", "add", "--url", url("open"), "--company", "Open", "--role", "Analyst"]);
  cli(fx, ["run", "start"]);
  const queue = read(fx, `${PERSON}/queue.md`);
  assert.match(queue, /jobs\.example\/open/);
  assert.doesNotMatch(queue, /jobs\.example\/(?:old|sent)/);
  assert.deepEqual(readdirSync(join(fx.root, PERSON, "queue-finished")), ["2026-01.jsonl", "2026-02.jsonl"]);

  // The privacy scan reads them where they went, as it does in the queue.
  const kept = fx.write(`${PERSON}/queue-finished/2026-03.jsonl`, `${JSON.stringify({ url: url("x"), found: "2026-03-01", status: "done", outcome: "skipped", note: `write to ${["742", "Evergreen", "Terrace"].join(" ")}, Springfield` })}\n`);
  assert.match(cli(fx, ["pii", kept], 1).out, /2026-03\.jsonl/);
  rmSync(kept);

  assert.match(cli(fx, ["queue", "add", "--url", `${url("old")}?utm_source=mail`]).out, /not added: already queued \(done, skipped\)/);
  assert.match(cli(fx, ["queue", "list"]).out, /^1 queued, 0 stale .*, 2 done$/m);
  assert.match(cli(fx, ["queue", "list", "--rule", "prefs.travel"]).out, /^1 skipped under prefs\.travel\n.*jobs\.example\/old/);

  cli(fx, ["queue", "reopen", url("old"), "--note", "travel is fine now"]);
  assert.match(cli(fx, ["queue", "list"]).out, /^2 queued, 0 stale .*, 1 done$/m);
  assert.match(cli(fx, ["queue", "list", "--rule", "prefs.travel"]).out, /^0 skipped/);
  // Finished again: the later line holds.
  cli(fx, ["queue", "done", url("old"), "--outcome", "submitted"]);
  cli(fx, ["run", "end"]);
  cli(fx, ["run", "start"]);
  assert.match(cli(fx, ["queue", "add", "--url", url("old")]).out, /already queued \(done, submitted\)/);
  assert.match(cli(fx, ["queue", "list"]).out, /^1 queued, 0 stale .*, 2 done$/m);
}));

test("days that do not exist are refused, and one withdrawn before it was sent does not count as submitted", withFixture((fx) => {
  for (const flag of ["--posted", "--closes"]) assert.match(cli(fx, ["queue", "add", "--url", "https://jobs.example/x", flag, "2027-02-31"], 1).err, new RegExp(`${flag} takes a real YYYY-MM-DD date`));
  cli(fx, ["queue", "add", "--url", "https://jobs.example/acme", "--company", "acme", "--role", "Analyst"]);
  cli(fx, ["outcome", capture(fx, "acme"), "withdrawn"]);
  cli(fx, ["queue", "list"]);
  assert.match(read(fx, `${PERSON}/queue.md`), /outcome: withdrawn/);
}));

test("status shortens long reasons, and --all shows them whole", withFixture((fx) => {
  const reason = `the form fails ${"again and ".repeat(30)}finally`;
  cli(fx, ["app", "hold", capture(fx, "acme"), "--reason", reason, "--tried", "reloaded it", "--kind", "site"]);
  assert.match(cli(fx, ["status"]).out, /the form fails [^\n]{40,90}…/);
  assert.ok(cli(fx, ["status", "--all"]).out.includes(reason));
}));
