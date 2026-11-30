import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

function run(root: string, args: string[], stdout: "pipe" | number = "pipe") {
  const child = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args], {
    cwd: root, env: { ...process.env, RESUMES_ROOT: root },
    stdio: ["ignore", stdout, "pipe"], maxBuffer: 4 * 1024 * 1024,
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  return child;
}

async function runPiped(root: string, args: string[]) {
  const child = spawn(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args], {
    cwd: root, env: { ...process.env, RESUMES_ROOT: root }, stdio: ["ignore", "pipe", "pipe"],
    signal: AbortSignal.timeout(20_000),
  });
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  let writing = false;
  const startReading = () => {
    if (writing) return;
    writing = true;
    // Simulate a consumer that momentarily falls behind as soon as output becomes available.
    setTimeout(() => {
      child.stdout.off("readable", startReading);
      child.stdout.on("data", (data: Buffer) => stdout.push(data));
      child.stdout.resume();
    }, 100);
  };
  child.stdout.on("readable", startReading);
  child.stderr.on("data", (data: Buffer) => stderr.push(data));
  const [status, signal] = await once(child, "close");
  assert.equal(signal, null);
  return { status, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

test("CLI preserves complete exported CSV and JSON when stdout is a pipe", async () => {
  const fx = makeFixture();
  try {
    // Large enough to exceed a pipe buffer while representing ordinary archived application notes.
    const samples = Array.from({ length: 40 }, (_, i) => `Fictional note ${i + 1}: Keep the record of this fictional follow-up unchanged in the exported report. Includes "quotes", commas and Unicode (café).\n`).join("");
    for (let i = 0; i < 160; i++) {
      const suffix = String(i).padStart(3, "0");
      fx.write(`people/pat-lee/applications/2025-07-15_fictional-${suffix}_analyst/record.md`,
        `---\ntype: application\nperson: pat-lee\ncompany: Fictional ${suffix}\nrole: Analyst\nstatus: drafted\nupdated: 2025-07-15\n---\n\n## Notes\n\n${samples}`);
    }

    for (const format of ["json", "csv"]) {
      const args = ["export", "--format", format, "--person", "pat-lee"];
      const target = join(fx.root, `export.${format}`);
      const output = openSync(target, "w");
      try {
        const regular = run(fx.root, args, output);
        assert.equal(regular.status, 0, regular.stderr.toString());
        assert.equal(regular.stderr.length, 0);
      } finally {
        closeSync(output);
      }
      const expected = readFileSync(target);
      assert.ok(expected.length > 512 * 1024);
      const piped = await runPiped(fx.root, args);
      assert.equal(piped.status, 0, piped.stderr.toString());
      assert.equal(piped.stderr.length, 0);
      assert.equal(piped.stdout.length, expected.length, `${format} byte count through a pipe`);
      assert.ok(piped.stdout.equals(expected), `${format} must match the complete regular-file export`);
    }
  } finally {
    fx.cleanup();
  }
});

test("CLI keeps normal success and error exits for small output", () => {
  const fx = makeFixture();
  try {
    const empty = run(fx.root, ["export", "--format", "json"]);
    assert.equal(empty.status, 0);
    assert.equal(empty.stdout.toString(), "[]\n");
    assert.equal(empty.stderr.length, 0);

    const invalid = run(fx.root, ["export", "--format", "not-a-format"]);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout.length, 0);
    assert.match(invalid.stderr.toString(), /^--format must be csv or json\n$/);

    const unknown = run(fx.root, ["no-such-command"]);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stdout.toString(), /^usage: resumes <command> \[args\]/);
    assert.equal(unknown.stderr.length, 0);
  } finally {
    fx.cleanup();
  }
});
