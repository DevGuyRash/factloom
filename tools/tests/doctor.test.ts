import assert from "node:assert";
import childProcess, { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, join } from "node:path";
import test from "node:test";
import doctorCmd from "../src/commands/doctor.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

function withRoot<T>(root: string, fn: () => T): T {
  const prev = process.env.RESUMES_ROOT;
  process.env.RESUMES_ROOT = root;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.RESUMES_ROOT;
    else process.env.RESUMES_ROOT = prev;
  }
}

function captureLog(fn: () => number): { code: number; lines: string[] } {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => lines.push(a.join(" "));
  try {
    return { code: fn(), lines };
  } finally {
    console.log = orig;
  }
}

test("doctor reports every check and exits 0 on a machine with a current Node", ({ mock }) => {
  const fixture = makeFixture({
    "people/pat-lee/profile.md": "---\ntype: profile\nperson: pat-lee\nname: Fictional Profile\nexample: true\napply: disabled\n---\n",
  });
  const spawn = spawnSync;
  const authProbes: unknown[] = [];
  // Never dispatch a real GitHub CLI from this smoke test, even if one is signed in on PATH.
  const subprocess = mock.method(childProcess, "spawnSync", (command: string, ...args: unknown[]) => {
    if (command !== "gh") return Reflect.apply(spawn, childProcess, [command, ...args]);
    authProbes.push(args[0]);
    return { pid: 0, status: 1, signal: null, output: [null, "", ""], stdout: "", stderr: "" };
  });
  try {
    syncBuiltinESMExports();
    const { code, lines } = withRoot(fixture.root, () => captureLog(() => doctorCmd.run([]) as number));
    assert.equal(code, 0, "Node on the test runner satisfies >= 22.18, so doctor should not fail the run");
    for (const name of ["node", "tools/node_modules", "soffice", "pandoc", "pdftotext", "git hooks path", "gh auth status"]) {
      assert.ok(lines.some((l) => l.includes(name)), `expected a check line for ${name}`);
    }
    assert.ok(lines.every((l) => /^\[(OK|MISSING|NOTE|DANGER)\]/.test(l)), "every line has a status");
    assert.ok(!lines.some((l) => l.startsWith("[DANGER]")), "the example fixture has no real applicant data");
    assert.deepEqual(authProbes, [["auth", "status"]]);
    assert.ok(lines.some((l) => /^\[MISSING\] gh auth status: not logged in\b/.test(l)));
  } finally {
    subprocess.mock.restore();
    syncBuiltinESMExports();
    fixture.cleanup();
  }
});

test("doctor and guard status share actual local push-hook readiness", { skip: process.platform === "win32" }, () => {
  const fixture = makeFixture();
  try {
    const shim = fixture.write("bin/gh", "#!/bin/sh\nexit 1\n");
    chmodSync(shim, 0o700);
    const env = { ...process.env, RESUMES_ROOT: fixture.root, HOME: fixture.root, USERPROFILE: fixture.root,
      PATH: join(fixture.root, "bin") + delimiter + (process.env.PATH ?? ""), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
    const git = (...args: string[]) => {
      const child = spawnSync("git", args, { cwd: fixture.root, env, encoding: "utf8" });
      assert.equal(child.status, 0, child.stderr);
    };
    const cli = (...args: string[]) => {
      const child = spawnSync(process.execPath, [join(REAL_ROOT, "tools", "src", "cli.ts"), ...args],
        { cwd: fixture.root, env, encoding: "utf8" });
      assert.equal(child.status, 0, child.stdout + child.stderr);
      assert.equal(child.stderr, "");
      return child.stdout;
    };
    git("init", "-q");
    git("config", "core.hooksPath", ".githooks");
    // The check must never execute this file, even after it becomes executable.
    const hook = fixture.write(".githooks/pre-push", "#!/bin/sh\nexit 99\n");
    const config = join(fixture.root, ".git", "config");
    const report = (state: "OK" | "MISSING" | "NOTE", expected: RegExp, repair?: RegExp) => {
      const before = readFileSync(config);
      const output = cli("doctor");
      const doctor = output.split("\n").find((l) => l.includes(" push guard:"));
      const status = cli("guard", "status").split("\n").find((l) => l.startsWith("pre-push hook:"));
      assert.ok(doctor && status);
      assert.ok(doctor.startsWith(`[${state}]`), doctor);
      for (const line of [doctor, status]) {
        assert.match(line, expected);
        if (repair) assert.match(line, repair);
      }
      assert.deepEqual(readFileSync(config), before);
      return output;
    };

    chmodSync(hook, 0o644);
    report("MISSING", /off: .*not executable/, /chmod \+x \.githooks\/pre-push/);
    chmodSync(hook, 0o755);
    report("OK", /on: .*configured and executable.*not run/);
    unlinkSync(hook);
    report("MISSING", /off: .*missing/, /restore the tracked \.githooks\/pre-push/);
    mkdirSync(hook);
    report("MISSING", /off: .*not a regular file/, /restore the tracked \.githooks\/pre-push/);
    git("config", "core.hooksPath", ".other-hooks");
    report("MISSING", /off: .*not \.githooks/, /other hooks were not inspected/);
    rmdirSync(hook);
    fixture.write(".githooks/pre-push", "#!/bin/sh\nexit 99\n");
    chmodSync(hook, 0o755);
    for (const setting of [".githooks ", " .githooks"]) {
      git("config", "core.hooksPath", setting);
      const output = report("MISSING", /off: .*not \.githooks/, /other hooks were not inspected/);
      assert.ok(output.includes(`core.hooksPath=${JSON.stringify(setting)}`), output);
    }

    git("config", "core.hooksPath", ".githooks");
    const standard = join(fixture.root, ".githooks");
    const redirected = join(fixture.root, "redirected-hooks");
    renameSync(standard, redirected);
    symlinkSync(redirected, standard, "dir");
    report("NOTE", /configured: \.githooks is a symlink; the standard directory was not verified/);
  } finally {
    fixture.cleanup();
  }
});
