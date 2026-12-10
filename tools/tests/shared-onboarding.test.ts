// Workers in several browsers share one person's onboarding answers.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadAnswers, loadCatalog } from "../src/lib/catalog.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

const CLI = join(REAL_ROOT, "tools/src/cli.ts");
const STDERR_PREVIEW_BYTES = 2048;

type WorkerReceipt = {
  id: string;
  status: number | null;
  signal: NodeJS.Signals | null;
  spawnError: string | null;
  stderr: string;
};

function spawnErrorDetail(error: unknown): string {
  try {
    const message = error instanceof Error
      ? `${(error as NodeJS.ErrnoException).code ?? error.name}: ${error.message}`
      : String(error);
    return message.slice(0, STDERR_PREVIEW_BYTES);
  } catch {
    return "launch failed with an unprintable error";
  }
}

function observeWorker(id: string, launch: () => ChildProcess): Promise<WorkerReceipt> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = launch();
    } catch (error) {
      // One failed launch must not interrupt the fan-out or bypass waiting for other workers.
      resolve({ id, status: null, signal: null, spawnError: spawnErrorDetail(error), stderr: "" });
      return;
    }
    const preview = Buffer.alloc(STDERR_PREVIEW_BYTES);
    let length = 0, truncated = false, spawnError: string | null = null;
    child.stderr?.on("data", (chunk: Buffer) => {
      const take = Math.min(chunk.length, preview.length - length);
      if (take > 0) length += chunk.copy(preview, length, 0, take);
      // Keep draining after the preview is full so a child cannot block on stderr.
      truncated ||= take < chunk.length;
    });
    child.on("error", (error) => {
      spawnError ??= spawnErrorDetail(error);
    });
    child.once("close", (status, signal) => {
      const receipt: WorkerReceipt = { id, status, signal, spawnError, stderr: "" };
      if (workerFailed(receipt)) {
        receipt.stderr = preview.subarray(0, length).toString("utf8") + (truncated ? " [truncated]" : "");
      }
      resolve(receipt);
    });
  });
}

const workerFailed = ({ status, signal, spawnError }: WorkerReceipt) =>
  status !== 0 || signal !== null || spawnError !== null;

test("answers given by several workers at once are all kept", async () => {
  const fx = makeFixture();
  try {
    const env = { ...process.env, RESUMES_ROOT: fx.root };
    const run = (id: string, ...args: string[]) => observeWorker(id, () => spawn(
      process.execPath, [CLI, ...args, "--person", "pat-lee"],
      { cwd: fx.root, env, stdio: ["ignore", "ignore", "pipe"] },
    ));
    const setup = await run("setup", "onboarding", "start");
    if (workerFailed(setup)) assert.fail(`onboarding setup failed: ${JSON.stringify(setup)}`);
    const ids = Array.from({ length: 30 }, (_, i) => `experience.years.skill-${i}`);
    const answers = await Promise.all(ids.map((id) =>
      run(id, "onboarding", "answer", id, "Decline to answer")));
    const failures = answers.filter(workerFailed);
    assert.equal(failures.length, 0,
      `onboarding answer workers failed:\n${failures.map((failure) => JSON.stringify(failure)).join("\n")}`);
    const session = loadAnswers(join(fx.root, "people/pat-lee/session.local.md"));
    assert.deepEqual(ids.filter((id) => session.get(id)?.answer !== "Decline to answer"), []);
    assert.equal(existsSync(join(fx.root, "people/pat-lee/.answers.local.lock")), false);
  } finally { fx.cleanup(); }
});

test("a fresh onboarding start is refused while another worker's run is open; a plain start keeps the session's answers", () => {
  const fx = makeFixture();
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root };
    delete env.RESUMES_WORKER;
    const cli = (args: string[]) => spawnSync(process.execPath, [CLI, ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
    cli(["onboarding", "start"]);
    cli(["onboarding", "answer", "prefs.schedule.weekends", "One weekend day"]);
    cli(["run", "start", "--worker", "chrome"]);
    const fresh = cli(["onboarding", "start", "--fresh"]);
    assert.equal(fresh.status, 1);
    assert.match(fresh.stderr, /another worker's run is open .*its session answers stand/);
    assert.equal(cli(["onboarding", "start"]).status, 0);
    assert.equal(loadAnswers(join(fx.root, "people/pat-lee/session.local.md")).get("prefs.schedule.weekends")?.answer, "One weekend day");
  } finally { fx.cleanup(); }
});

test("onboarding asks the scheduling, relationship, demographic, and driving questions applications ask", () => {
  const essential = new Set(loadCatalog(REAL_ROOT).filter((e) => e.essential).map((e) => e.id));
  for (const id of ["work-auth.us-authorized", "work-auth.sponsorship", "availability.in-person", "prefs.schedule", "prefs.schedule.weekends", "company.relatives", "eeo.race-ethnicity", "eeo.other-demographics", "background.drivers-license", "driving.record", "driving.transportation"]) {
    assert.ok(essential.has(id), `${id} is essential`);
  }
});

test("an answer waits for the answers lock another worker holds, then reports it busy without writing", () => {
  const fx = makeFixture();
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root };
    const lock = fx.write("people/pat-lee/.answers.local.lock", JSON.stringify({ host: "other", pid: 1 }) + "\n");
    const r = spawnSync(process.execPath, [CLI, "onboarding", "answer", "company.relatives", "No", "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /answers are busy/);
    assert.equal(existsSync(join(fx.root, "people/pat-lee/session.local.md")), false);
    assert.equal(existsSync(lock), true, "another process's lock is never removed");
  } finally { fx.cleanup(); }
});
