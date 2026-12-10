// Workers in several browsers share one person's onboarding answers.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadAnswers, loadCatalog } from "../src/lib/catalog.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

const CLI = join(REAL_ROOT, "tools/src/cli.ts");

test("answers given by several workers at once are all kept", async () => {
  const fx = makeFixture();
  try {
    const env = { ...process.env, RESUMES_ROOT: fx.root };
    spawnSync(process.execPath, [CLI, "onboarding", "start", "--person", "pat-lee"], { cwd: fx.root, env });
    const ids = Array.from({ length: 30 }, (_, i) => `experience.years.skill-${i}`);
    const answer = (id: string) => new Promise<number>((done) => {
      spawn(process.execPath, [CLI, "onboarding", "answer", id, "Decline to answer", "--person", "pat-lee"], { cwd: fx.root, env, stdio: "ignore" }).on("exit", (code) => done(code ?? 1));
    });
    assert.deepEqual(await Promise.all(ids.map(answer)), ids.map(() => 0));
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
