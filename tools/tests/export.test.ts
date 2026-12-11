import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import command from "../src/commands/export.ts";
import { stringify } from "../src/lib/frontmatter.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

function withFixture(files: Record<string, string>, fn: (fx: ReturnType<typeof makeFixture>) => Promise<void> | void) {
  return async () => {
    const fx = makeFixture(files);
    const prev = process.env.RESUMES_ROOT;
    process.env.RESUMES_ROOT = fx.root;
    try {
      await fn(fx);
    } finally {
      if (prev === undefined) delete process.env.RESUMES_ROOT;
      else process.env.RESUMES_ROOT = prev;
      fx.cleanup();
    }
  };
}

async function captureLog(fn: () => Promise<number> | number): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    const code = await fn();
    return { code, lines };
  } finally {
    console.log = orig;
  }
}

test(
  "export emits a CSV header and one row per application, and valid JSON",
  withFixture(
    {
      "people/pat-lee/applications/2026-01-01_a_role/record.md":
        '---\ntype: application\nperson: pat-lee\ncompany: "A Co"\nrole: "Role"\nstatus: drafted\nupdated: "2026-01-01"\n---\n',
    },
    async () => {
      const csv = await captureLog(() => command.run(["--format", "csv", "--person", "pat-lee"]));
      assert.equal(csv.code, 0);
      assert.match(csv.lines[0], /^company,role,status/);
      assert.ok(csv.lines[1].includes("A Co"));

      const json = await captureLog(() => command.run(["--format", "json", "--person", "pat-lee"]));
      assert.equal(json.code, 0);
      const parsed = JSON.parse(json.lines[0]);
      assert.equal(parsed[0].company, "A Co");
    },
  ),
);

test("CLI export refuses multiple valid records without emitting a partial CSV or JSON", withFixture({}, (fx) => {
  const base = "people/pat-lee/applications/";
  const folder = base + "2026-01-02_synthetic-second_analyst/";
  const input = (company: string, status: string) => stringify({
    type: "application", person: "pat-lee", company, role: "Analyst", status, updated: "2026-01-02",
  });
  const healthy = fx.write(base + "2026-01-01_synthetic-first_analyst/record.md", input("Healthy Synthetic", "drafted"));
  const current = fx.write(folder + "record.md", input("Current Synthetic", "interviewing"));
  const stale = fx.write(folder + "old-copy.md", input("Stale Synthetic", "drafted"));
  const paths = [healthy, current, stale];
  const before = paths.map((p) => readFileSync(p, "utf8"));
  const run = (format: string) => spawnSync(
    process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), "export", "--format", format, "--person", "pat-lee"],
    { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" },
  );

  for (const format of ["csv", "json"]) {
    const r = run(format);
    assert.ifError(r.error);
    assert.equal(r.status, 1, [format, r.stderr, r.stdout].join("\n"));
    assert.equal(r.stdout, "", "even the CSV header would make the incomplete export look usable");
    assert.match(r.stderr, /multiple application records/);
    for (const p of [current, stale]) assert.ok(r.stderr.includes(JSON.stringify(relative(fx.root, p))), r.stderr);
  }
  assert.deepEqual(paths.map((p) => readFileSync(p, "utf8")), before);

  rmSync(stale);
  const csv = run("csv"), json = run("json");
  assert.equal(csv.status, 0, csv.stderr);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(csv.stdout.trimEnd().split(/\r?\n/).slice(1).map((row) => row.split(",", 1)[0]),
    ["Healthy Synthetic", "Current Synthetic"]);
  assert.deepEqual(JSON.parse(json.stdout).map((row: { company: string; status: string }) => [row.company, row.status]),
    [["Healthy Synthetic", "drafted"], ["Current Synthetic", "interviewing"]]);
}));
