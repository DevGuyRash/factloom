// A worker whose run keeps failing on one capability backs off instead of retrying every activation.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { capabilityBackoff, capabilityStreak } from "../src/lib/runlog.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: (args: string[], expected?: number) => { out: string; err: string }) => void) {
  return () => {
    const fx = makeFixture();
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

const failedActivation = (cli: (args: string[], expected?: number) => unknown) => {
  cli(["run", "start", "--worker", "chrome"]);
  cli(["run", "log", "--kind", "error", "--capability", "browser", "Chrome connection timed out", "--worker", "chrome"]);
  cli(["run", "end", "--worker", "chrome"]);
};

test("after three failed activations on the browser, run start backs off, says once to tell the person, and other workers carry on", fixture((fx, cli) => {
  for (let i = 0; i < 3; i++) failedActivation(cli);
  const first = cli(["run", "start", "--worker", "chrome"], 1).err;
  assert.match(first, /browser failed 3 times in a row for worker chrome .*backing off until .*End this activation without changes\. Tell the person once now/);
  const second = cli(["run", "start", "--worker", "chrome"], 1).err;
  assert.match(second, /The person has been told\./);
  assert.doesNotMatch(second, /Tell the person once/);
  const runs = join(fx.root, "people/pat-lee/runs");
  const chromeLog = readFileSync(join(runs, readdirSync(runs).find((f) => f.endsWith("_chrome.md"))!), "utf8");
  assert.equal(chromeLog.match(/capability alert: browser/g)?.length, 1, "one alert per streak");
  assert.equal(chromeLog.match(/\[error:browser\]/g)?.length, 3, "a refused activation adds no failure");

  cli(["run", "start", "--worker", "brave"]);
  cli(["run", "start", "--worker", "chrome", "--retry-now"]);
  cli(["run", "log", "--kind", "applied", "Acme — Analyst", "--worker", "chrome"]);
  cli(["run", "end", "--worker", "chrome"]);
  cli(["run", "start", "--worker", "chrome"]);
}));

test("a capability names only an error line", fixture((_fx, cli) => {
  assert.match(cli(["run", "log", "--kind", "note", "--capability", "browser", "x"], 1).err, /--capability names what failed in an error line/);
  assert.match(cli(["run", "log", "--kind", "error", "--capability", "Browser!", "x"], 1).err, /--capability names what failed/);
}));

test("a streak counts one capability's failures back to the last outcome or other error; notes between them do not break it", () => {
  const fx = makeFixture();
  try {
    const log = (lines: string[]) => fx.write("people/pat-lee/runs/2026-12-09_0900.md", `---\ntype: run-log\nperson: pat-lee\nstarted: 2026-12-09T09:00:00.000Z\nstatus: finished\ncounts:\n  submitted: 0\n  held: 0\n  skipped: 0\n  errors: 0\n---\n\n# Run\n\n## Log\n\n${lines.join("\n")}\n`);
    log([
      "- 2026-12-09T09:00:00.000Z [error:browser] timed out",
      "- 2026-12-09T09:05:00.000Z [applied] Acme",
      "- 2026-12-09T09:10:00.000Z [error:browser] timed out",
      "- 2026-12-09T09:11:00.000Z [note] continued by a later activation",
      "- 2026-12-09T09:15:00.000Z [error:browser] timed out",
    ]);
    assert.deepEqual(capabilityStreak("pat-lee", undefined, fx.root), { capability: "browser", count: 2, lastAt: new Date("2026-12-09T09:15:00.000Z"), alerted: false });
    log(["- 2026-12-09T09:10:00.000Z [error:mail] no route", "- 2026-12-09T09:15:00.000Z [error:browser] timed out"]);
    assert.equal(capabilityStreak("pat-lee", undefined, fx.root)?.count, 1, "another capability's failure breaks it");
    log(["- 2026-12-09T09:10:00.000Z [error] something else", "- 2026-12-09T09:15:00.000Z [note] waiting"]);
    assert.equal(capabilityStreak("pat-lee", undefined, fx.root), null, "an error naming no capability is no streak");
  } finally { fx.cleanup(); }
});

test("the backoff starts at the limit, doubles with each further failure, and stops at the maximum", () => {
  const cfg = { capability_failure_limit: 3, capability_backoff_minutes: 30, capability_backoff_max_minutes: 240 };
  const lastAt = new Date("2026-12-09T12:00:00.000Z");
  const now = lastAt.getTime() + 60000;
  const until = (count: number) => capabilityBackoff({ capability: "browser", count, lastAt, alerted: false }, cfg, now)?.until.toISOString();
  assert.equal(until(2), undefined, "below the limit");
  assert.equal(until(3), "2026-12-09T12:30:00.000Z");
  assert.equal(until(4), "2026-12-09T13:00:00.000Z");
  assert.equal(until(5), "2026-12-09T14:00:00.000Z");
  assert.equal(until(9), "2026-12-09T16:00:00.000Z", "capped at four hours");
  assert.equal(capabilityBackoff({ capability: "browser", count: 3, lastAt, alerted: false }, cfg, lastAt.getTime() + 31 * 60000), null, "over once the backoff passes");
});
