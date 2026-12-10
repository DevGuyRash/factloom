// A worker whose run keeps failing on one capability backs off instead of retrying every activation.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { capabilityBackoff, capabilityStreak, logEvent, tryStartRun } from "../src/lib/runlog.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

type Fixture = ReturnType<typeof makeFixture>;
type Cli = (args: string[], expected?: number, extraEnv?: NodeJS.ProcessEnv) => { out: string; err: string };

function fixture(fn: (fx: Fixture, cli: Cli) => void) {
  return () => {
    const fx = makeFixture();
    const noTransport = join(fx.root, "empty-bin");
    mkdirSync(noTransport);
    const cli: Cli = (args, expected = 0, extraEnv = {}) => {
      const env: NodeJS.ProcessEnv = {
        PATH: noTransport, HOME: fx.root, USERPROFILE: fx.root, TMPDIR: fx.root,
        TMP: fx.root, TEMP: fx.root, TZ: "UTC", RESUMES_ROOT: fx.root, ...extraEnv,
      };
      if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}\n${r.error?.message ?? ""}`);
      return { out: r.stdout, err: r.stderr };
    };
    try { fn(fx, cli); } finally { fx.cleanup(); }
  };
}

const failedActivation = (cli: Cli, worker = "chrome", capability = "browser") => {
  cli(["run", "start", "--worker", worker]);
  cli(["run", "log", "--kind", "error", "--capability", capability, "Synthetic connection timed out", "--worker", worker]);
  cli(["run", "end", "--worker", worker]);
};

function pendingId(cli: Cli, worker = "chrome"): string {
  const { err } = cli(["run", "start", "--worker", worker], 1);
  assert.match(err, /Notification pending/i);
  assert.doesNotMatch(err, /The person has been told|notification accepted/i);
  const id = err.match(/--breaker-alert ["']?([a-f0-9]{64})\b/)?.[1];
  assert.ok(id, `missing scoped alert id: ${err}`);
  return id;
}

test("after three failed browser activations, backoff stays pending without a notification, and other workers carry on", fixture((fx, cli) => {
  for (let i = 0; i < 3; i++) failedActivation(cli);
  const first = cli(["run", "start", "--worker", "chrome"], 1).err;
  assert.match(first, /browser failed 3 times in a row for worker chrome .*backing off until/);
  const second = cli(["run", "start", "--worker", "chrome"], 1).err;
  assert.doesNotMatch(second, /The person has been told|notification accepted/i);
  assert.match(first, /pending/i);
  assert.match(second, /pending/i);
  const runs = join(fx.root, "people/pat-lee/runs");
  const chromeLog = readFileSync(join(runs, readdirSync(runs).find((f) => f.endsWith("_chrome.md"))!), "utf8");
  assert.equal(chromeLog.match(/\[error:browser\]/g)?.length, 3, "a refused activation adds no failure");

  cli(["run", "start", "--worker", "brave"]);
  cli(["run", "start", "--worker", "chrome", "--retry-now"]);
  cli(["run", "log", "--kind", "applied", "Acme — Analyst", "--worker", "chrome"]);
  cli(["run", "end", "--worker", "chrome"]);
  cli(["run", "start", "--worker", "chrome"]);
}));

test("print-only and dry-run alerts stay pending; only an accepted exact alert suppresses the prompt", {
  skip: process.platform === "win32" ? "injects a Unix shell executable as notify-send" : false,
}, fixture((fx, cli) => {
  // No real desktop executable is reachable through the fixture PATH.
  const fakePath = join(fx.root, "only-fake-transport");
  const invoked = join(fx.root, "fixture-transport-receipt");
  const fake = fx.write("only-fake-transport/notify-send", '#!/bin/sh\nprintf "accepted\\n" >> "$FACTLOOM_TEST_RECEIPT"\n');
  chmodSync(fake, 0o700);
  const transportEnv = { PATH: fakePath, FACTLOOM_TEST_RECEIPT: invoked };

  for (let i = 0; i < 3; i++) failedActivation(cli);
  const id = pendingId(cli);
  const args = ["notify", "--breaker-alert", id, "--worker", "chrome", "Synthetic pending status"];
  const print = cli(args);
  assert.match(`${print.out}\n${print.err}`, /not delivered|only printed/i);
  assert.equal(pendingId(cli), id);

  const dry = cli([...args, "--dry-run"], 0, transportEnv);
  assert.match(`${dry.out}\n${dry.err}`, /dry run/i);
  assert.ok(!existsSync(invoked), "dry run cannot invoke the injected transport");
  assert.equal(pendingId(cli), id);

  // The same id is not valid for another worker's streak.
  for (let i = 0; i < 3; i++) failedActivation(cli, "brave");
  const other = pendingId(cli, "brave");
  assert.notEqual(other, id);
  cli(["notify", "--breaker-alert", id, "--worker", "brave", "Wrong scope"], 1, transportEnv);
  assert.ok(!existsSync(invoked), "a mismatched worker never invokes the transport");

  cli(args, 0, transportEnv);
  assert.equal(readFileSync(invoked, "utf8"), "accepted\n");
  const { err } = cli(["run", "start", "--worker", "chrome"], 1);
  assert.match(err, /Notification accepted by the transport/i);
  assert.doesNotMatch(err, /The person has been told|the person has read/i);
  assert.doesNotMatch(err, /--breaker-alert/);
  const repeat = cli(args, 0, transportEnv);
  assert.match(`${repeat.out}\n${repeat.err}`, /already accepted/i);
  assert.equal(readFileSync(invoked, "utf8"), "accepted\n", "an accepted alert cannot send again");
  assert.equal(pendingId(cli, "brave"), other, "acceptance is scoped to the original worker");

  // A different capability breaks the old streak without touching any real application.
  cli(["run", "start", "--retry-now", "--worker", "chrome"]);
  cli(["run", "log", "--kind", "error", "--capability", "upload", "Synthetic other error", "--worker", "chrome"]);
  cli(["run", "end", "--worker", "chrome"]);
  for (let i = 0; i < 3; i++) failedActivation(cli);
  const fresh = pendingId(cli);
  assert.notEqual(fresh, id);
  cli(args, 1, transportEnv);
  assert.equal(readFileSync(invoked, "utf8"), "accepted\n", "an old id cannot send for the fresh streak");
  assert.equal(pendingId(cli), fresh);
}));

test("an in-flight mock acceptance cannot clear a replacement streak", async () => {
  const { sendBreakerAlert } = await import("../src/commands/notify.ts");
  const fx = makeFixture();
  const person = "pat-lee";
  const worker = "chrome";
  const cfg = { capability_failure_limit: 3, capability_backoff_minutes: 30, capability_backoff_max_minutes: 240 };
  const fail = (capability: string) => logEvent(person, "error", "Synthetic connection timed out", fx.root, worker, capability);
  try {
    for (let i = 0; i < 3; i++) fail("browser");
    assert.equal(tryStartRun(person, 5, { breaker: cfg }, fx.root, worker).started, false);
    const first = capabilityStreak(person, worker, fx.root)!;
    assert.equal(first.alertStatus, "pending");
    let mockAccepted = 0;
    const result = await sendBreakerAlert(person, worker, first.alertId, cfg, "Synthetic pending status", {}, {
      env: {},
      sendDesktop: () => {
        mockAccepted++;
        fail("upload");
        for (let i = 0; i < 3; i++) fail("browser");
        return true;
      },
    }, fx.root);
    assert.equal(mockAccepted, 1);
    assert.equal(result.status, "stale");
    assert.equal(tryStartRun(person, 5, { breaker: cfg }, fx.root, worker).started, false);
    const current = capabilityStreak(person, worker, fx.root)!;
    assert.notEqual(current.alertId, first.alertId);
    assert.equal(current.alertStatus, "pending");
  } finally { fx.cleanup(); }
});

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
    const streak = capabilityStreak("pat-lee", undefined, fx.root);
    assert.ok(streak);
    const { alertId, ...rest } = streak;
    assert.match(alertId, /^[a-f0-9]{64}$/);
    assert.deepEqual(rest, { capability: "browser", count: 2, lastAt: new Date("2026-12-09T09:15:00.000Z"), alertStatus: "none" });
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
  const until = (count: number) => capabilityBackoff({ capability: "browser", count, lastAt }, cfg, now)?.until.toISOString();
  assert.equal(until(2), undefined, "below the limit");
  assert.equal(until(3), "2026-12-09T12:30:00.000Z");
  assert.equal(until(4), "2026-12-09T13:00:00.000Z");
  assert.equal(until(5), "2026-12-09T14:00:00.000Z");
  assert.equal(until(9), "2026-12-09T16:00:00.000Z", "capped at four hours");
  assert.equal(capabilityBackoff({ capability: "browser", count: 3, lastAt }, cfg, lastAt.getTime() + 31 * 60000), null, "over once the backoff passes");
});
