// Public CLI regressions for transitions with unknown dates, terminal reminders, and safe retry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { Record_ } from "../src/lib/applications.ts";
import { readDoc, stringify } from "../src/lib/frontmatter.ts";
import { makeFixture, REAL_ROOT, answerEssentials, verifyFixtureApplication } from "./helpers/fixture.ts";

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: (args: string[], expected?: number, stderr?: RegExp) => string) => void) {
  return () => {
    const fx = makeFixture();
    answerEssentials(fx.root);
    const cli = (args: string[], expected = 0, stderr?: RegExp) => {
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], {
        cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8",
      });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      if (stderr) assert.match(r.stderr, stderr);
      return r.stdout;
    };
    try { fn(fx, cli); } finally { fx.cleanup(); }
  };
}

function withCheckpointProbe(fx: ReturnType<typeof makeFixture>) {
  const probes = fx.write("checkpoint-probes.txt", "");
  // Observe a checkpoint attempt in the CLI child without invoking Git or touching any repository.
  const probe = fx.write("checkpoint-probe.mjs", `
    import childProcess from "node:child_process";
    import { appendFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    childProcess.spawnSync = (command) => {
      if (command !== "git") throw new Error("Unexpected child: " + command);
      appendFileSync(${JSON.stringify(probes)}, "git\\n");
      return { status: 1, stdout: "", stderr: "" };
    };
    syncBuiltinESMExports();
  `);
  const cli = (args: string[]) => {
    const r = spawnSync(process.execPath, [
      "--import", pathToFileURL(probe).href, join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee",
    ], { cwd: join(fx.root, "people", "pat-lee"), env: { ...process.env, RESUMES_ROOT: fx.root, RESUMES_WORKER: "" }, encoding: "utf8" });
    assert.ifError(r.error);
    assert.equal(r.signal, null);
    return r;
  };
  return { cli, probes };
}

test("CLI retains known interaction counts after hired and custom outcomes without inventing applied dates", fixture((fx, cli) => {
  const dir = cli(["app", "new", "--company", "Example Works", "--role", "Analyst"]).trim();
  cli(["risk", "resolve", dir, "cleared", "--official-url", "https://employer.example/careers", "--trusted-domains", "example.com", "--source", "Fictional independently verified employer fixture", "--reason", "This ordinary-flow test uses a verified employer."]);
  const record = () => JSON.parse(cli(["export", "--format", "json"]))[0];
  cli(["outcome", dir, "interviewing", "--on", "2025-03-01"]);
  const before = cli(["stats"]);
  for (const status of ["hired", "started", "not-hired", "withdrawn", "work-not-available"]) {
    cli(["outcome", dir, status, "--on", "2025-03-02"]);
    assert.equal(cli(["stats"]), before, `${status} must retain the known response/interview`);
    assert.equal(record().applied, undefined);
    assert.equal(record().date_contacted, undefined);
  }
  cli(["outcome", dir, "talent-pool", "--custom", "--on", "2025-03-03"]);
  assert.equal(cli(["stats"]), before, "historical evidence survives a custom current status");
  assert.equal(record().applied, undefined);
  cli(["dashboard"]);
  const dashboard = readFileSync(join(fx.root, "people/pat-lee/dashboard.md"), "utf8");
  assert.match(dashboard, /Submission date unknown: 1 application/);
  const weeks = dashboard.split("## Applications per week")[1].split("## Held")[0];
  assert.doesNotMatch(weeks, /\| \d{4}-\d{2}-\d{2} \|/, "record creation is not a submission date");
  const other = cli(["app", "new", "--company", "Closed Posting", "--role", "Engineer"]).trim();
  cli(["outcome", other, "work-not-available"]);
  assert.equal(cli(["stats"]), before, "a closed posting alone is not evidence of submission");
  assert.ok(existsSync(join(fx.root, dir, "record.md")));
}));

test("CLI adds notes before custom trailing sections and exports the same dated entries", fixture((fx, cli) => {
  const templatePath = "shared/templates/documents/application-record.md.hbs";
  const template = readFileSync(join(fx.root, templatePath), "utf8");
  const trailing = '## Review links\n\n- Reference: "A, B"  \n\n';
  fx.write("custom/templates/documents/application-record.md.hbs", `${template}\n${trailing}`);
  const dir = cli(["app", "new", "--company", "Example Works", "--role", "Analyst"]).trim();
  const path = join(fx.root, dir, "record.md");
  const body = () => readFileSync(path, "utf8").split("\n---\n")[1];
  const before = body();
  const boundary = before.indexOf(trailing);
  assert.ok(boundary > 0);
  const prefix = before.slice(0, boundary);
  cli(["app", "note", dir, 'Logged "A, B"', "--on", "2025-07-16"]);
  cli(["app", "event", dir, "contacted", "--note", "Received a reply", "--on", "2025-07-15"]);
  cli(["outcome", dir, "portfolio-reviewed", "--custom", "--on", "2025-07-17"]);
  const saved = body();
  assert.ok(saved.startsWith(prefix));
  assert.ok(saved.endsWith(trailing), "the unrelated section must be left byte-for-byte intact");
  const [row] = JSON.parse(cli(["export", "--format", "json"]));
  assert.equal(row.record_notes, [
    '- 2025-07-16: Logged "A, B"',
    "- 2025-07-15: contacted — Received a reply",
    "- 2025-07-17: portfolio-reviewed",
  ].join("\n\n"));
  const csv = cli(["export", "--format", "csv"]);
  assert.ok(csv.trimEnd().endsWith(`,"${row.record_notes.replaceAll('"', '""')}"`));
  const events = JSON.parse(cli(["app", "history", dir, "--format", "json"]));
  assert.deepEqual(row.events, events);
  assert.deepEqual(events.slice(1).map((e: { kind: string; on: string }) => [e.kind, e.on]), [
    ["note", "2025-07-16"], ["contacted", "2025-07-15"], ["portfolio-reviewed", "2025-07-17"],
  ]);
  assert.equal(body(), saved, "exports and structured history must not edit the record");
}));

test("CLI history resolves explicit paths without falling back to the application name", (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);
  const name = "2025-07-15_example-works_analyst";
  const dir = `people/pat-lee/applications/${name}`;
  const events = [{ kind: "note", on: "2025-07-15", recorded_at: "2025-07-15T12:00:00Z", note: "Synthetic application history" }];
  fx.write(`${dir}/record.md`, stringify({
    type: "application", person: "pat-lee", company: "Example Works", role: "Analyst",
    status: "drafted", updated: "2025-07-15", events,
  }, ""));
  const history = (ref: string) => {
    const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), "app", "history", ref, "--format", "json", "--person", "pat-lee"], {
      cwd: join(fx.root, "people", "pat-lee"), env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8",
    });
    assert.ifError(r.error);
    assert.equal(r.signal, null);
    return r;
  };
  for (const ref of [join(fx.root, dir), `./${dir}/`, name, "example-works"]) {
    const r = history(ref);
    assert.equal(r.status, 0, `${ref}: ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout), events, ref);
  }

  const archive = `archive/${name}`;
  mkdirSync(join(fx.root, archive), { recursive: true });
  for (const ref of [archive, join(fx.root, archive)]) {
    const r = history(ref);
    assert.notEqual(r.status, 0, `${ref} returned another application's history: ${r.stdout}`);
    assert.equal(r.stdout, "", ref);
    assert.ok(r.stderr.trim(), `${ref}: expected a diagnostic`);
  }
});

test("CLI note rejects a different explicit directory without changing the selected record", (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);
  const name = "2025-07-15_note-fixture_analyst";
  const dir = `people/pat-lee/applications/${name}`;
  const path = fx.write(`${dir}/record.md`, stringify({
    type: "application", person: "pat-lee", company: "Note Fixture", role: "Analyst",
    status: "drafted", updated: "2025-07-15",
  }, "# Fictional application\n\n## Notes\n\n"));
  const note = (ref: string, value: string) => {
    const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), "app", "note", ref, value, "--on", "2025-07-16", "--person", "pat-lee"], {
      cwd: join(fx.root, "people", "pat-lee"), env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8",
    });
    assert.ifError(r.error);
    assert.equal(r.signal, null);
    return r;
  };
  for (const [ref, value] of [[`./${dir}/`, "Relative note"], [join(fx.root, dir), "Absolute note"], [name, "Bare name note"], ["note-fixture", "Bare fragment note"]]) {
    const r = note(ref, value);
    assert.equal(r.status, 0, `${ref}: ${r.stderr}`);
    assert.ok(readFileSync(path, "utf8").includes(`- 2025-07-16: ${value}\n`), ref);
  }

  const archive = `archive/${name}`;
  mkdirSync(join(fx.root, archive), { recursive: true });
  const before = readFileSync(path);
  for (const ref of [archive, join(fx.root, archive)]) {
    const r = note(ref, "Misaddressed note");
    assert.ok(readFileSync(path).equals(before), `${ref} changed the selected record (exit ${r.status}): ${r.stdout}`);
    assert.notEqual(r.status, 0, ref);
    assert.equal(r.stdout, "", ref);
    assert.ok(r.stderr.trim(), `${ref}: expected a diagnostic`);
  }
});

for (const sub of ["details", "event"] as const) {
  test(`CLI ${sub} rejects a different explicit directory before saving`, (t) => {
    const fx = makeFixture();
    t.after(fx.cleanup);
    const name = "2025-07-15_metadata-fixture_analyst";
    const dir = `people/pat-lee/applications/${name}`;
    const path = fx.write(`${dir}/record.md`, stringify({
      type: "application", person: "pat-lee", company: "Metadata Fixture", role: "Analyst",
      status: "drafted", updated: "2025-07-15",
    }, "# Fictional application\n\n## Notes\n\n"));
    const { cli, probes } = withCheckpointProbe(fx);
    const edit = (ref: string, value: string) => {
      const args = sub === "details" ? ["--city", value] : ["contacted", "--on", "2025-07-16", "--note", value];
      return cli(["app", sub, ref, ...args]);
    };
    for (const [ref, value] of [[`./${dir}/`, "Relative marker"], [join(fx.root, dir), "Absolute marker"], [name, "Bare marker"]]) {
      const r = edit(ref, value);
      assert.equal(r.status, 0, `${ref}: ${r.stderr}`);
      const { data } = readDoc<Record_>(path);
      assert.equal(sub === "details" ? data.address_of_record?.city : data.events?.at(-1)?.note, value, ref);
    }

    const archive = `archive/${name}`;
    mkdirSync(join(fx.root, archive), { recursive: true });
    const before = readFileSync(path);
    const beforeProbes = readFileSync(probes);
    assert.ok(beforeProbes.length, "successful CLI writes must exercise the checkpoint probe");
    for (const ref of [archive, join(fx.root, archive)]) {
      const r = edit(ref, "Misaddressed marker");
      assert.deepEqual({
        status: r.status,
        recordUnchanged: readFileSync(path).equals(before),
        probesUnchanged: readFileSync(probes).equals(beforeProbes),
      }, { status: 1, recordUnchanged: true, probesUnchanged: true }, `${ref}: ${r.stderr || r.stdout}`);
      assert.equal(r.stdout, "", ref);
      assert.ok(r.stderr.trim(), `${ref}: expected a diagnostic`);
    }
  });
}

const fixtureDate = "2025-07-15";
for (const { sub, start, args, end, event } of [
  { sub: "hold", start: { status: "drafted" }, args: ["--reason", "Fixture blocker", "--tried", "Checked the fictional form"], end: "blocked", event: "held" },
  { sub: "skip", start: { status: "drafted" }, args: ["--reason", "Fixture posting closed"], end: "skipped", event: "skipped" },
  { sub: "reopen", start: { status: "blocked", hold_kind: "site" }, args: ["--reason", "Fixture blocker resolved"], end: "drafted", event: "reopened" },
  { sub: "follow-up", start: { status: "submitted", applied: fixtureDate, follow_up: fixtureDate }, args: ["--none", "Fixture needs no follow-up"], end: "submitted", event: "note" },
  { sub: "resolve", start: { status: "submitted", applied: fixtureDate, pending: "Fixture pending step", pending_since: fixtureDate }, args: [], end: "submitted", event: "pending-resolved" },
] as const) {
  test(`CLI ${sub} rejects a different explicit lifecycle directory before saving`, (t) => {
    const fx = makeFixture();
    t.after(fx.cleanup);
    const name = `${fixtureDate}_lifecycle-fixture_analyst`;
    const dir = `people/pat-lee/applications/${name}`;
    const recordPath = `${dir}/record.md`, queuePath = "people/pat-lee/queue.md", runPath = "people/pat-lee/runs/fixture.md";
    const { cli, probes } = withCheckpointProbe(fx);
    const seed = () => {
      fx.write(recordPath, stringify({
        type: "application", person: "pat-lee", company: "Lifecycle Fixture", role: "Analyst", updated: fixtureDate, ...start,
      }, "# Fictional application\n\n## Notes\n\n"));
      if (sub === "reopen") verifyFixtureApplication(fx.root, dir);
      fx.write(queuePath, stringify({
        type: "queue", person: "pat-lee", items: [{
          url: `application:${name}`, application: name, found: fixtureDate,
          ...(start.status === "drafted" ? { status: "in-progress" } : { status: "done", outcome: start.status === "blocked" ? "held" : "submitted" }),
        }],
      }, "# Fictional queue\n"));
      fx.write(runPath, stringify({
        type: "run-log", person: "pat-lee", status: "running", started: `${fixtureDate}T12:00:00Z`,
        counts: { submitted: 0, held: 0, skipped: 0, errors: 0 },
      }, "# Fictional run log\n"));
    };
    const change = (ref: string) => cli(["app", sub, ref, ...args]);
    const record = join(fx.root, recordPath);
    for (const ref of [`./${dir}/`, join(fx.root, dir), name]) {
      seed();
      const r = change(ref);
      assert.equal(r.status, 0, `${ref}: ${r.stderr}`);
      const { data } = readDoc<Record_>(record);
      assert.equal(data.status, end, ref);
      assert.equal(data.events?.at(-1)?.kind, event, ref);
      if (sub === "follow-up") assert.equal(data.follow_up, undefined, ref);
      if (sub === "resolve") assert.equal(data.pending, undefined, ref);
    }
    assert.ok(readFileSync(probes).length > 0, "successful writes must exercise the checkpoint probe");

    // Restore each verb's eligible state; a successful control may have already closed it.
    seed();
    const archive = `archive/${name}`;
    mkdirSync(join(fx.root, archive), { recursive: true });
    const observed = { record, queue: join(fx.root, queuePath), run: join(fx.root, runPath), checkpoint: probes };
    const before = Object.entries(observed).map(([label, file]) => [label, file, readFileSync(file)] as const);
    const runFiles = readdirSync(join(fx.root, "people/pat-lee/runs"));
    for (const ref of [archive, join(fx.root, archive)]) {
      const r = change(ref);
      const changed = before.filter(([, file, bytes]) => !readFileSync(file).equals(bytes)).map(([label]) => label);
      assert.deepEqual({ status: r.status, changed }, { status: 1, changed: [] }, `${ref}: ${r.stderr || r.stdout}`);
      assert.equal(r.stdout, "", ref);
      assert.ok(r.stderr.includes(ref), `${ref}: expected a diagnostic naming the rejected path`);
      assert.deepEqual(readdirSync(join(fx.root, "people/pat-lee/runs")), runFiles, ref);
    }
  });
}

test("CLI hold refuses conflicting typed records before changing local state", (t) => {
  const fx = makeFixture();
  t.after(fx.cleanup);
  const name = `${fixtureDate}_conflicting-fixture_analyst`;
  const dir = `people/pat-lee/applications/${name}`;
  const fields = { type: "application", person: "pat-lee", company: "Conflicting Fixture", role: "Analyst", updated: fixtureDate };
  const stale = fx.write(`${dir}/old-copy.md`, stringify({
    ...fields, status: "drafted", url: "https://example.invalid/old-copy",
  }, "# Old fictional record\n\n## Notes\n\n"));
  const canonical = fx.write(`${dir}/record.md`, stringify({
    ...fields, status: "submitted", applied: fixtureDate, url: "https://example.invalid/canonical",
  }, "# Canonical fictional record\n\n## Notes\n\n"));
  const queue = fx.write("people/pat-lee/queue.md", stringify({
    type: "queue", person: "pat-lee", items: [{
      url: `application:${name}`, application: name, found: fixtureDate, status: "in-progress",
    }],
  }, "# Fictional queue\n"));
  const runs = join(fx.root, "people/pat-lee/runs");
  const run = fx.write("people/pat-lee/runs/fixture.md", stringify({
    type: "run-log", person: "pat-lee", status: "running", started: `${fixtureDate}T12:00:00Z`,
    counts: { submitted: 0, held: 0, skipped: 0, errors: 0 },
  }, "# Fictional run log\n"));
  const { cli, probes } = withCheckpointProbe(fx);
  const observed = { stale, canonical, queue, run, checkpoint: probes };
  const before = Object.entries(observed).map(([label, file]) => [label, file, readFileSync(file)] as const);
  const runFiles = readdirSync(runs);
  for (const ref of [`./${dir}/`, name, "conflicting-fixture"]) {
    const r = cli(["app", "hold", ref, "--kind", "site", "--reason", "Fixture blocker", "--tried", "Reviewed the fictional fixture"]);
    const changed = before.filter(([, file, bytes]) => !readFileSync(file).equals(bytes)).map(([label]) => label);
    assert.deepEqual({ status: r.status, changed }, { status: 1, changed: [] }, `${ref}: ${r.stderr || r.stdout}`);
    assert.equal(r.stdout, "", ref);
    assert.match(r.stderr, /multiple application records/);
    for (const file of ["old-copy.md", "record.md"]) assert.ok(r.stderr.includes(`${dir}/${file}`), r.stderr);
    assert.deepEqual(readdirSync(runs), runFiles, ref);
  }
});

test("CLI adds a Notes section to a legacy record only when a new note is recorded", fixture((fx, cli) => {
  const dir = "people/pat-lee/applications/2025-07-15_legacy_analyst";
  const body = '# Legacy history\r\n\r\n## References\r\n\r\nUnrelated text  \r\n';
  const path = fx.write(`${dir}/record.md`, [
    "---", "type: application", "person: pat-lee", "company: Legacy", "role: Analyst",
    "status: drafted", "updated: 2025-07-15", "---", "",
  ].join("\n") + body);
  const before = readFileSync(path, "utf8");
  assert.equal(JSON.parse(cli(["export", "--format", "json"]))[0].record_notes, "");
  assert.equal(readFileSync(path, "utf8"), before, "readback must not migrate a legacy record");
  cli(["app", "note", dir, "Remember the portfolio", "--on", "2025-07-16"]);
  const [, written] = readFileSync(path, "utf8").split("\n---\n");
  assert.ok(written.startsWith(body));
  assert.equal(written.slice(body.length), "\r\n## Notes\r\n\r\n- 2025-07-16: Remember the portfolio\r\n");
  const [row] = JSON.parse(cli(["export", "--format", "json"]));
  assert.equal(row.record_notes, "- 2025-07-16: Remember the portfolio");
  assert.deepEqual(row.events.map((e: { kind: string }) => e.kind), ["note"]);
}));

test("CLI notes ignore literal headings and stay in the first real Notes section", fixture((fx, cli) => {
  const template = readFileSync(join(fx.root, "shared/templates/documents/application-record.md.hbs"), "utf8");
  const exampleBefore = ["## Examples", "", "````md", "## Notes", "```", "Literal syntax", "````", ""].join("\n");
  const exampleInNotes = ["~~~md", "## Literal sibling", "Title is example content.", "~~~"].join("\n");
  const commentBefore = "<!--\n## Notes\n-->\n";
  const commentInNotes = "<!--\n## Another literal heading\n-->\n";
  const trailing = "## Notes\n\nA duplicate section remains untouched.\n\n## Review links\n\nReference.  \n\n";
  const customized = template.replace("## Notes\n", `${exampleBefore}\n${commentBefore}\n## Notes\n\n${exampleInNotes}\n\n${commentInNotes}`);
  fx.write("custom/templates/documents/application-record.md.hbs", `${customized}\n${trailing}`);
  const dir = cli(["app", "new", "--company", "Example Works", "--role", "Analyst"]).trim();
  const path = join(fx.root, dir, "record.md");
  const body = () => readFileSync(path, "utf8").split("\n---\n")[1];
  const before = body();
  assert.ok(before.endsWith(trailing));
  cli(["app", "note", dir, "New dated entry", "--on", "2025-07-16"]);
  assert.ok(body().startsWith(before.slice(0, -trailing.length)));
  assert.ok(body().endsWith(trailing));
  const [row] = JSON.parse(cli(["export", "--format", "json"]));
  assert.ok(row.record_notes.startsWith(exampleInNotes + "\n"));
  assert.ok(row.record_notes.endsWith("- 2025-07-16: New dated entry"));
  assert.ok(!row.record_notes.includes("## Another literal heading"));
  const csv = cli(["export", "--format", "csv"]);
  assert.ok(csv.trimEnd().endsWith(`,"${row.record_notes}"`));
}));

test("CLI refuses an unfinished Notes insertion without changing record, queue, or run log", fixture((fx, cli) => {
  const company = "Example Works", role = "Analyst", url = "https://example.invalid/job";
  cli(["queue", "add", "--url", url, "--company", company, "--role", role]);
  const run = join(fx.root, cli(["run", "start"]).trim());
  const dir = "people/pat-lee/applications/2025-07-15_example-works_analyst";
  const queue = join(fx.root, "people/pat-lee/queue.md");
  const answers = fx.write("answers.txt", "Only fictional answers for this check.\n");
  const contents = stringify({
    type: "application", person: "pat-lee", company, role, url, status: "drafted", updated: "2025-07-15",
  }, "# Legacy record\n\n## References\n\n~~~markdown\n## Notes\nLiteral example without a closing fence.  \n");
  const record = fx.write(`${dir}/record.md`, contents);
  const paths = [record, queue, run, answers];
  const files = () => paths.map((p) => [readFileSync(p), statSync(p, { bigint: true }).mtimeNs]);
  const before = files();
  const appDirs = readdirSync(join(fx.root, "people/pat-lee/applications"));
  const error = /close the unclosed Markdown code fence/i;
  for (const args of [
    ["app", "note", dir, "Do not hide a note"],
    ["outcome", dir, "rejected", "--note", "Do not change status"],
    ["app", "hold", dir, "--reason", "Do not change the queue", "--tried", "worked this posting's own form", "--answers", answers],
    ["app", "new", "--company", company, "--role", role, "--distinct-from", basename(dir), "--because", "A separate practice posting"],
  ]) {
    assert.equal(cli(args, 1, error), "");
    assert.deepEqual(files(), before);
    assert.deepEqual(readdirSync(join(fx.root, "people/pat-lee/applications")), appDirs);
  }
  for (const format of ["csv", "json"]) assert.doesNotMatch(cli(["export", "--format", format]), /Do not|separate practice/);
  assert.deepEqual(files(), before);
}));

test("CLI preflights the prospective template before creating a reciprocal follow-up", fixture((fx, cli) => {
  const args = ["app", "new", "--company", "Example Works", "--role", "Analyst"];
  const original = cli(args).trim();
  const record = join(fx.root, original, "record.md");
  const before = readFileSync(record, "utf8");
  const apps = join(fx.root, "people/pat-lee/applications");
  const template = "templates/documents/application-record.md.hbs";
  const shared = readFileSync(join(fx.root, "shared", template), "utf8");
  const unfinished = `${shared}\n<!-- Example still being written.\n## Placeholder\n`;
  fx.write(`custom/${template}`, unfinished);
  const followUp = [...args, "--distinct-from", original, "--because", "Distinct synthetic route"];
  assert.equal(cli(followUp, 1, /close the unclosed HTML comment/i), "");
  assert.deepEqual(readdirSync(apps), [basename(original)]);
  assert.equal(readFileSync(record, "utf8"), before);

  fx.write(`custom/${template}`, `${unfinished}-->\n`);
  const created = cli(followUp).trim();
  assert.notEqual(created, original);
  assert.ok(existsSync(join(fx.root, created, "record.md")));
  const rows = JSON.parse(cli(["export", "--format", "json"]));
  assert.equal(rows.length, 2);
  for (const row of rows) assert.match(row.record_notes, /Distinct synthetic route/);
}));

test("CLI still writes to bounded Notes before a later unfinished example", fixture((fx, cli) => {
  const dir = "people/pat-lee/applications/2025-07-15_example-analyst";
  const trailing = "## References\n\n~~~markdown\n## Placeholder\nUnfinished unrelated example.  \n";
  const path = fx.write(`${dir}/record.md`, stringify({
    type: "application", person: "pat-lee", company: "Example Works", role: "Analyst",
    status: "drafted", updated: "2025-07-15",
  }, `# Recorded application\n\n## Notes\n\nExisting note.\n\n${trailing}`));
  cli(["app", "note", dir, "A visible dated entry", "--on", "2025-07-16"]);
  assert.ok(readFileSync(path, "utf8").endsWith(trailing));
  const [row] = JSON.parse(cli(["export", "--format", "json"]));
  assert.equal(row.record_notes, "Existing note.\n\n- 2025-07-16: A visible dated entry");
}));

test("CLI export stops before CSV or JSON output when recognized records are unreadable", fixture((fx, cli) => {
  const base = "people/pat-lee/applications";
  const record = (company: string, type: string | null = "application") => stringify({
    ...(type === null ? {} : { type }), person: "pat-lee", company, role: "Analyst",
    status: "drafted", updated: "2025-07-15",
  }, '## Notes\n\nA short note, with "quotes".\n');
  fx.write(`${base}/2025-07-15_aster_analyst/historical-application.md`, record("Aster Fictional"));
  fx.write(`${base}/2025-07-15_aster_analyst/record.md`, stringify({
    type: "notes", person: "pat-lee",
  }, "Unrelated fictional notes beside a valid typed legacy record.\n"));
  const birch = `${base}/2025-07-15_birch_analyst/record.md`;
  const cedar = `${base}/2025-07-15_cedar_analyst/record.md`;
  fx.write(birch, record("Birch Fictional"));
  fx.write(cedar, record("Cedar Fictional"));
  fx.write(`${base}/2025-07-15_leftover_artifact/posting.md`, stringify({ type: "posting", title: "Not a record" }));
  const formats = ["csv", "json"] as const;
  const before = formats.map((format) => cli(["export", "--format", format]));
  const companies = ["Aster Fictional", "Birch Fictional", "Cedar Fictional"];
  assert.deepEqual(before[0].trimEnd().split(/\r?\n/).slice(1).map((row) => row.split(",", 1)[0]), companies);
  assert.deepEqual(JSON.parse(before[1]).map((r: { company: string }) => r.company), companies);

  const assertBlocked = (birchContent: string, cedarContent: string) => {
    const birchPath = fx.write(birch, birchContent);
    const cedarPath = fx.write(cedar, cedarContent);
    for (const format of formats) {
      const stdout = cli(["export", "--format", format], 1,
        /unreadable application records[\s\S]*2025-07-15_birch_analyst[^\n]*record\.md[\s\S]*2025-07-15_cedar_analyst[^\n]*record\.md/);
      assert.equal(stdout, "", "an incomplete export must not appear valid");
      assert.equal(readFileSync(birchPath, "utf8"), birchContent);
      assert.equal(readFileSync(cedarPath, "utf8"), cedarContent);
    }
  };

  assertBlocked(record("Birch Fictional").replace("role: Analyst", "role: [unfinished"), "# Cedar's frontmatter is missing\n");
  assert.match(cli(["status"]), /unreadable record: .*2025-07-15_birch_analyst/);
  assertBlocked(record("Birch Fictional", "applicaton"), record("Cedar Fictional", null));

  fx.write(birch, record("Birch Fictional"));
  fx.write(cedar, record("Cedar Fictional"));
  assert.deepEqual(formats.map((format) => cli(["export", "--format", format])), before);
}));

test("CLI app new records source text as written, through export and stats", fixture((_fx, cli) => {
  const sources = [
    'Referral: Engineering group "Platform", East',
    "Community & projects #1",
    "00123",
    "Career fair",
    "https://board.example/jobs/analyst?group=a&campaign=b",
  ];
  const dirs = sources.map((source, i) => cli([
    "app", "new", "--company", `Source fixture ${i}`, "--role", "Analyst", "--source", source,
  ]).trim());
  const rows = JSON.parse(cli(["export", "--format", "json"])) as { company: string; source: string }[];
  const csv = cli(["export", "--format", "csv"]).split(/\r?\n/);
  for (const [i, source] of sources.entries()) {
    const company = `Source fixture ${i}`;
    assert.equal(rows.find((row) => row.company === company)?.source, source);
    const field = /[",]/.test(source) ? `"${source.replace(/"/g, '""')}"` : source;
    assert.ok(csv.find((row) => row.startsWith(`${company},`))?.includes(`,${field},`), csv.join("\n"));
  }
  for (const dir of [dirs[0], dirs[4]]) cli(["outcome", dir, "interviewing", "--on", "2026-01-03"]);
  const stats = cli(["stats"]);
  assert.match(stats, /^Referral: Engineering group "Platform", East\s+n=1/m);
  assert.match(stats, /^board\.example\s+n=1/m);
}));

test("CLI treats a shared source label as provenance, not as the same posting link", fixture((_fx, cli) => {
  const source = 'Referral: Community fair, "West"';
  const primary = "https://aster.example/jobs/17";
  const add = (company: string, url: string, from: string, status = 0) =>
    cli(["app", "new", "--company", company, "--role", "Analyst", "--url", url, "--source", from], status, status ? /has the same link/ : undefined).trim();
  const first = add("Aster Fictional", primary, source);
  const second = add("Birch Fictional", "https://birch.example/jobs/29", source);
  assert.notEqual(first, second);
  for (const dir of [first, second]) cli(["outcome", dir, "interviewing"]);
  const json = JSON.parse(cli(["export", "--format", "json"])) as { company: string; source: string }[];
  assert.deepEqual(json.map(({ company, source }) => [company, source]), [["Aster Fictional", source], ["Birch Fictional", source]]);
  assert.equal(cli(["export", "--format", "csv"]).split('"Referral: Community fair, ""West"""').length, 3);
  assert.match(cli(["stats"]), /^Referral: Community fair, "West"\s+n=2 /m);

  add("Duplicate Primary", `${primary}?utm_source=feed`, "Career fair", 1);
  for (const scheme of ["http", "https"]) {
    const link = `${scheme}://board.example/jobs/81`;
    add(`Board Original ${scheme}`, `https://${scheme}.example/jobs/32`, `${link}?utm_source=feed&ref=sample`);
    add(`Duplicate Board ${scheme}`, "https://alt.example/jobs/44", link, 1);
    add(`Duplicate Board as Primary ${scheme}`, link, "Career fair", 1);
  }
}));

test("CLI stats preserves source labels with colons without changing URL grouping or exports", fixture((fx, cli) => {
  const fixtures = [
    { source: "Referral: Engineering group", status: "submitted" },
    { source: "Newsletter: Careers", status: "interviewing" },
    { source: "Career fair", status: "rejected" },
    { source: "https://www.board.example/jobs/10", status: "submitted" },
    { source: "http://board.example/jobs/11", status: "interviewing" },
    { source: "", status: "submitted" },
    { source: "", url: "https://www.direct.example/jobs/1", status: "submitted" },
  ];
  const records = fixtures.map((fields, i) => {
    const contents = stringify({
      type: "application", person: "pat-lee", company: `Synthetic Example ${i}`,
      role: "Analyst", updated: "2026-01-01", ...fields,
    }, "## Notes\nFictional application fixture.\n");
    const path = fx.write(`people/pat-lee/applications/2026-01-01_example-${i}_analyst/record.md`, contents);
    return { path, contents };
  });
  const exportRows = () => [cli(["export", "--format", "json"]), cli(["export", "--format", "csv"])];
  const before = exportRows();
  const stats = cli(["stats"]);
  assert.deepEqual(exportRows(), before);
  assert.deepEqual(JSON.parse(before[0]).map((row: { source: string }) => row.source), fixtures.map((fields) => fields.source));
  for (const { path, contents } of records) assert.equal(readFileSync(path, "utf8"), contents);

  const section = stats.match(/-- by source --\r?\n([\s\S]*?)\r?\n-- by site --/)?.[1];
  assert.ok(section, stats);
  assert.deepEqual(section.split(/\r?\n/).map((row) => row.replace(/\s+n=/, " n=")).sort(), [
    "(unknown) n=1 responded=0 (0%) interview=0 (0%)",
    "Career fair n=1 responded=1 (100%) interview=0 (0%)",
    "Newsletter: Careers n=1 responded=1 (100%) interview=1 (100%)",
    "Referral: Engineering group n=1 responded=0 (0%) interview=0 (0%)",
    "board.example n=2 responded=1 (50%) interview=1 (50%)",
    "direct.example n=1 responded=0 (0%) interview=0 (0%)",
  ].sort());
}));

test("CLI suppresses terminal pending reminders while retaining the pending information and event history", fixture((_fx, cli) => {
  const dir = cli(["app", "new", "--company", "Example Works", "--role", "Analyst"]).trim();
  cli(["risk", "resolve", dir, "cleared", "--official-url", "https://employer.example/careers", "--trusted-domains", "example.com", "--source", "Fictional independently verified employer fixture", "--reason", "This ordinary-flow test uses a verified employer."]);
  cli(["app", "submit", dir, "--no-log"]);
  cli(["app", "hold", dir, "--reason", "Pending assessment", "--tried", "worked this posting's own form", "--due", "2099-03-01", "--no-log"]);
  assert.match(cli(["status"]), /sent, with a step pending: 1/);
  for (const status of ["rejected", "not-hired", "work-not-available", "withdrawn", "closed", "hired", "started"]) {
    cli(["outcome", dir, status]);
    assert.doesNotMatch(cli(["status"]), /sent, with a step pending|Pending assessment/);
    const record = JSON.parse(cli(["export", "--format", "json"]))[0];
    assert.equal(record.pending, "Pending assessment");
    assert.equal(record.due, "2099-03-01");
    assert.ok(record.events.some((e: { note?: string }) => e.note?.includes("Pending assessment")));
  }
  cli(["app", "skip", dir, "--reason", "No longer pursuing", "--no-log"]);
  assert.doesNotMatch(cli(["status"]), /sent, with a step pending|Pending assessment/);
}));

test("CLI missing answers leave record, proof, queue and run log untouched; corrected retry records submission once", fixture((fx, cli) => {
  const url = "https://example.com/jobs/1";
  cli(["queue", "add", "--url", url, "--company", "Example Works", "--role", "Analyst"]);
  const dir = cli(["app", "new", "--company", "Example Works", "--role", "Analyst", "--url", url]).trim();
  cli(["risk", "resolve", dir, "cleared", "--official-url", "https://employer.example/careers", "--trusted-domains", "example.com", "--source", "Fictional independently verified employer fixture", "--reason", "This ordinary-flow test uses a verified employer."]);
  const recordPath = join(fx.root, dir, "record.md");
  const queuePath = join(fx.root, "people/pat-lee/queue.md");
  const proof = fx.write("input-proof.txt", "Fictional receipt confirmation");
  const recordBefore = readFileSync(recordPath, "utf8");
  const queueBefore = readFileSync(queuePath, "utf8");
  const args = ["app", "submit", dir, "--on", "2025-03-04", "--confirmation", "Receipt", "--proof", proof, "--answers", join(fx.root, "missing-answers.txt")];
  cli(args, 1);
  assert.equal(readFileSync(recordPath, "utf8"), recordBefore);
  assert.equal(readFileSync(queuePath, "utf8"), queueBefore);
  assert.equal(existsSync(join(fx.root, dir, "confirmation.txt")), false);
  assert.equal(existsSync(join(fx.root, "people/pat-lee/runs")), false);

  const answers = fx.write("missing-answers.txt", "Experience: confirmed — source: profile\n");
  assert.equal(answers, args.at(-1));
  cli(args);
  const record = JSON.parse(cli(["export", "--format", "json"]))[0];
  assert.equal(record.status, "submitted");
  assert.equal(record.applied, "2025-03-04");
  assert.equal(record.events.filter((e: { kind: string }) => e.kind === "submitted").length, 1);
  assert.match(readFileSync(recordPath, "utf8"), /Experience: confirmed/);
  assert.equal(readFileSync(join(fx.root, dir, "confirmation.txt"), "utf8"), "Fictional receipt confirmation");
  assert.match(readFileSync(queuePath, "utf8"), /status: done/);
  assert.match(readFileSync(queuePath, "utf8"), /outcome: submitted/);
  assert.equal(existsSync(join(fx.root, "people/pat-lee/runs")), true);
  const after = readFileSync(recordPath, "utf8");
  cli(args, 1);
  assert.equal(readFileSync(recordPath, "utf8"), after, "successful submission cannot be silently re-dated or duplicated");
}));

test("CLI refuses to mark a submit click when an explicit artifact cannot be captured", fixture((fx, cli) => {
  const route = "https://aster.example/jobs/19";
  cli(["queue", "add", "--url", route, "--company", "Aster Fictional", "--role", "Analyst"]);
  const dir = cli(["app", "new", "--company", "Aster Fictional", "--role", "Analyst", "--url", route]).trim();
  cli(["risk", "resolve", dir, "cleared", "--official-url", "https://aster.example/careers",
    "--trusted-domains", "aster.example", "--source", "Offline fictional fixture", "--reason", "Route verified in fictional fixture"]);
  const record = join(fx.root, dir, "record.md");
  const queue = join(fx.root, "people/pat-lee/queue.md");
  const [recordBefore, queueBefore] = [readFileSync(record), readFileSync(queue)];
  const selected = join(fx.root, dir, "Recovery_Resume.docx");
  const mark = ["app", "submitting", dir, "--no-letter", "the fixture form has no place for a letter"];
  const checkNothingRecorded = () => {
    assert.deepEqual(readFileSync(record), recordBefore);
    assert.deepEqual(readFileSync(queue), queueBefore);
    assert.equal(existsSync(join(fx.root, dir, "sent-artifacts")), false);
    assert.equal(existsSync(join(fx.root, dir, ".tailored-artifact.lock")), false);
    assert.equal(existsSync(join(fx.root, "people/pat-lee/runs")), false);
  };

  assert.equal(cli([...mark, "--artifact", selected], 1, /--artifact.*tailored spec/), "");
  checkNothingRecorded();
  assert.equal(cli([...mark, "--artifact="], 1, /--artifact needs/), "");
  checkNothingRecorded();

  const spec = "type: tailored-resume\nperson: pat-lee\noutput: Recovery_Resume\n";
  fx.write(`${dir}/resume-tailored.yaml`, spec);
  assert.equal(cli([...mark, "--artifact", selected], 1, /--artifact.*no matching built DOCX\/PDF/), "");
  checkNothingRecorded();

  assert.equal(fx.write(`${dir}/Recovery_Resume.docx`, "Fictional exact document bytes."), selected);
  const unmatched = fx.write(`${dir}/Unmatched.docx`, "Fictional other document bytes.");
  assert.equal(cli([...mark, "--artifact", unmatched], 1, /selected artifact must be one of this application's/), "");
  checkNothingRecorded();
  assert.doesNotMatch(cli(["status"]), /SUBMIT CLICKED, NOT RECORDED/);

  assert.match(cli([...mark, "--artifact", selected]), /submit marked/);
  const [{ submission_artifact: association }] = JSON.parse(cli(["export", "--format", "json"]));
  assert.equal(association.state, "pending");
  const snapshot = join(fx.root, dir, association.snapshot);
  const manifest = JSON.parse(readFileSync(snapshot, "utf8"));
  assert.equal(manifest.selected_file, "Recovery_Resume.docx");
  assert.deepEqual(readFileSync(join(snapshot, "..", "files", manifest.selected_file)), readFileSync(selected));
  const recorded = readFileSync(record);
  assert.equal(cli([...mark, "--artifact", unmatched], 1, /already clicked at/), "");
  assert.equal(cli([...mark, "--not-sent", "the form was still open, unsent", "--artifact", unmatched], 1, /selected artifact must be one of this application's/), "");
  assert.deepEqual(readFileSync(record), recorded);
  assert.deepEqual(readFileSync(queue), queueBefore);
  assert.match(cli(["status"]), /SUBMIT CLICKED, NOT RECORDED/);
}));

test("CLI held reasons use authored prose, not quoted page content, in status and dashboard", fixture((fx, cli) => {
  const files: string[] = [];
  const addHold = (company: string, reason: string, excerpt: string) => {
    const dir = cli(["app", "new", "--company", company, "--role", "Analyst"]).trim();
    cli(["app", "hold", dir, "--kind", "site", "--reason", "Previous fictional hold", "--tried", "worked this posting's own form", "--no-log"]);
    cli(["app", "hold", dir, "--kind", "site", "--reason", reason, "--tried", "worked this posting's own form", "--due", "2099-03-02", "--no-log"]);
    const path = join(fx.root, dir, "record.md");
    files.push(fx.write(`${dir}/record.md`, readFileSync(path, "utf8") + excerpt));
  };
  addHold("Aster Fictional", "Wait for the confirmed interview address", [
    "", "~~~~page-content", "A fictional quote includes a shorter fence:",
    "~~~", "- 2025-07-08: held — Quoted page sample inside Notes", "~~~~", "",
    "<!--", "- 2025-07-09: held — Comment sample", "-->", "",
  ].join("\n"));
  addHold("Birch Fictional", "Wait for the expected time slot", [
    "", "## Captured page", "", "~~~page-content",
    "- 2025-07-08: held — Quoted page sample after Notes", "~~~", "",
  ].join("\n"));

  const legacy = (company: string, prose: string) => stringify({
    type: "application", person: "pat-lee", company, role: "Analyst", status: "blocked", updated: "2025-07-08",
  }, [
    "# Legacy application", "", "~~~page-content", "- 2025-07-08: held — Legacy quoted sample", "~~~", "", prose, "",
  ].join("\n"));
  files.push(fx.write("people/pat-lee/applications/2025-07-08_cedar_analyst/record.md",
    legacy("Cedar Fictional", "Legacy reason written by hand")));
  files.push(fx.write("people/pat-lee/applications/2025-07-08_dogwood_analyst/record.md",
    legacy("Dogwood Fictional", "- 2025-07-08: held — Legacy dated reason")));
  files.push(fx.write("people/pat-lee/applications/2025-07-08_elm_analyst/record.md",
    legacy("Elm Fictional", "- Open handoff notes:\n    - 2025-07-08: held — Confirm the legacy nested reference")));
  const original = files.map((path) => readFileSync(path));

  const status = cli(["status"]);
  cli(["dashboard"]);
  const dashboard = readFileSync(join(fx.root, "people/pat-lee/dashboard.md"), "utf8");
  for (const output of [status, dashboard]) {
    assert.match(output, /Wait for the confirmed interview address \(since \d{4}-\d{2}-\d{2}\)/);
    assert.match(output, /Wait for the expected time slot \(since \d{4}-\d{2}-\d{2}\)/);
    assert.match(output, /Legacy reason written by hand/);
    assert.match(output, /Legacy dated reason \(since 2025-07-08\)/);
    assert.match(output, /Confirm the legacy nested reference \(since 2025-07-08\)/);
    assert.doesNotMatch(output, /Quoted page sample|Legacy quoted sample|Comment sample|Previous fictional hold/);
  }
  assert.match(status, /site \(2\)/);
  assert.match(status, /\[due 2099-03-02/);
  assert.deepEqual(files.map((path) => readFileSync(path)), original);
}));
