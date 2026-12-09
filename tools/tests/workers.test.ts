// Several workers (one agent in one browser each) applying for one fictional person at once.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readDoc } from "../src/lib/frontmatter.ts";
import { withFileLock } from "../src/lib/lock.ts";
import { heldClaim, type QueueItem } from "../src/lib/queue.ts";
import { workerOf } from "../src/lib/runlog.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

const CLI = join(REAL_ROOT, "tools/src/cli.ts");

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: (args: string[], expected?: number) => { out: string; err: string }) => Promise<void> | void) {
  return async () => {
    const fx = makeFixture();
    const cli = (args: string[], expected = 0) => {
      const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root };
      delete env.RESUMES_WORKER;
      const r = spawnSync(process.execPath, [CLI, ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    try { await fn(fx, cli); } finally { fx.cleanup(); }
  };
}

const queueItems = (root: string) => readDoc<{ items: QueueItem[] }>(join(root, "people/pat-lee/queue.md")).data.items;

test("two workers keep their own run logs, never block each other, and share one queue without taking the same posting", fixture((fx, cli) => {
  cli(["queue", "add", "--url", "https://jobs.example/a", "--company", "Acme", "--role", "Analyst"]);
  cli(["queue", "add", "--url", "https://jobs.example/b", "--company", "Beta", "--role", "Analyst"]);

  cli(["run", "start", "--worker", "chrome"]);
  cli(["run", "start", "--worker", "brave"]);
  assert.match(cli(["run", "start", "--worker", "brave"], 1).err, /another activation of worker brave/);
  const runs = readdirSync(join(fx.root, "people/pat-lee/runs")).filter((f) => f.endsWith(".md")).sort();
  assert.equal(runs.length, 2);
  assert.ok(runs.some((f) => f.endsWith("_brave.md")) && runs.some((f) => f.endsWith("_chrome.md")), runs.join(", "));

  cli(["queue", "start", "https://jobs.example/a", "--worker", "chrome"]);
  assert.match(cli(["queue", "start", "https://jobs.example/a", "--worker", "brave"], 1).err, /being worked by worker chrome/);
  const braveNext = cli(["queue", "next", "--count", "5", "--worker", "brave"]).out;
  assert.doesNotMatch(braveNext, /jobs\.example\/a/, "another worker's claimed posting is left out");
  assert.match(braveNext, /jobs\.example\/b/);
  assert.match(cli(["queue", "next", "--worker", "chrome"]).out, /in-progress by chrome[\s\S]*why: in progress/, "the claiming worker continues its own posting first");
  assert.match(cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://jobs.example/a", "--worker", "brave"], 1).err, /being worked by worker chrome/);
  assert.equal(readdirSync(join(fx.root, "people/pat-lee")).includes("applications"), false, "a refused app new creates nothing");

  // With two runs open, an outcome that names no worker refuses before changing anything.
  const before = readFileSync(join(fx.root, "people/pat-lee/queue.md"), "utf8");
  assert.match(cli(["queue", "skip", "--url", "https://jobs.example/c", "--reason", "contract only"], 1).err, /several workers have a run open \(brave, chrome\)/);
  assert.equal(readFileSync(join(fx.root, "people/pat-lee/queue.md"), "utf8"), before);
  cli(["queue", "skip", "--url", "https://jobs.example/c", "--reason", "contract only", "--worker", "brave"]);
  const brave = readDoc<{ counts: { skipped: number }; worker: string }>(join(fx.root, "people/pat-lee/runs", runs.find((f) => f.endsWith("_brave.md"))!));
  const chrome = readDoc<{ counts: { skipped: number } }>(join(fx.root, "people/pat-lee/runs", runs.find((f) => f.endsWith("_chrome.md"))!));
  assert.equal(brave.data.worker, "brave");
  assert.equal(brave.data.counts.skipped, 1);
  assert.equal(chrome.data.counts.skipped, 0);

  assert.match(cli(["run", "end"], 1).err, /several workers have a run open/);
  cli(["run", "end", "--worker", "brave"]);
  cli(["run", "end", "--worker", "chrome"]);
}));

test("a claim lapses after the lease, and the next worker takes the posting over", fixture((fx, cli) => {
  cli(["queue", "add", "--url", "https://jobs.example/a", "--company", "Acme", "--role", "Analyst"]);
  cli(["queue", "start", "https://jobs.example/a", "--worker", "chrome"]);
  const path = join(fx.root, "people/pat-lee/queue.md");
  // The chrome worker stopped mid-posting two hours ago; the default lease is an hour.
  const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
  writeFileSync(path, readFileSync(path, "utf8").replace(/claimed: \S+/, `claimed: ${twoHoursAgo}`));
  assert.match(cli(["queue", "next", "--worker", "brave"]).out, /claim by chrome lapsed/);
  cli(["queue", "start", "https://jobs.example/a", "--worker", "brave"]);
  assert.equal(queueItems(fx.root)[0].worker, "brave");
}));

test("queue writes from several processes at once lose nothing", fixture(async (fx) => {
  const env = { ...process.env, RESUMES_ROOT: fx.root };
  const add = (url: string) => new Promise<number>((done) => {
    spawn(process.execPath, [CLI, "queue", "add", "--url", url, "--person", "pat-lee"], { cwd: fx.root, env, stdio: "ignore" }).on("exit", (code) => done(code ?? 1));
  });
  const urls = Array.from({ length: 12 }, (_, i) => `https://jobs.example/${i}`);
  assert.deepEqual(await Promise.all(urls.map(add)), urls.map(() => 0));
  assert.deepEqual(queueItems(fx.root).map((i) => i.url).sort(), [...urls].sort());
  assert.equal(existsSync(join(fx.root, "people/pat-lee/.queue.local.lock")), false, "the lock is released");
}));

test("a claim binds only while live, only against other workers, and never on items claimed before claims existed", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const item = (patch: Partial<QueueItem>): QueueItem => ({ url: "u", found: "2026-12-09", status: "in-progress", ...patch });
  assert.deepEqual(heldClaim(item({ worker: "chrome", claimed: "2026-12-09T11:30:00Z" }), "brave", 60, now), { worker: "chrome", claimed: "2026-12-09T11:30:00Z" });
  assert.equal(heldClaim(item({ worker: "chrome", claimed: "2026-12-09T11:30:00Z" }), "chrome", 60, now), null, "a worker's own claim");
  assert.equal(heldClaim(item({ worker: "chrome", claimed: "2026-12-09T10:59:00Z" }), "brave", 60, now), null, "lapsed after the lease");
  assert.equal(heldClaim(item({}), "brave", 60, now), null, "in progress from before claims existed");
  assert.deepEqual(heldClaim(item({ claimed: "2026-12-09T11:30:00Z" }), "brave", 60, now), { worker: undefined, claimed: "2026-12-09T11:30:00Z" }, "the unnamed worker's claim binds named workers");
  assert.equal(heldClaim(item({ status: "done", worker: "chrome", claimed: "2026-12-09T11:30:00Z" }), "brave", 60, now), null);
});

test("worker names are short lowercase words, from --worker or RESUMES_WORKER", () => {
  const prev = process.env.RESUMES_WORKER;
  try {
    delete process.env.RESUMES_WORKER;
    assert.equal(workerOf(undefined), undefined);
    assert.equal(workerOf("Brave-Codex"), "brave-codex");
    process.env.RESUMES_WORKER = "chrome";
    assert.equal(workerOf(undefined), "chrome");
    assert.equal(workerOf("brave"), "brave", "the flag wins over the environment");
    assert.throws(() => workerOf("2"), /starting with a letter/);
    assert.throws(() => workerOf("../x"), /lowercase name/);
  } finally {
    if (prev === undefined) delete process.env.RESUMES_WORKER;
    else process.env.RESUMES_WORKER = prev;
  }
});

test("a lock nests inside the process that holds it and is released after", () => {
  const fx = makeFixture();
  try {
    const lock = join(fx.root, "x.local.lock");
    const result = withFileLock(lock, () => "busy", () => withFileLock(lock, () => "busy", () => existsSync(lock) && "inner"));
    assert.equal(result, "inner");
    assert.equal(existsSync(lock), false);
  } finally { fx.cleanup(); }
});
