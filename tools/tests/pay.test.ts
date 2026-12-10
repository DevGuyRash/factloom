import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import command from "../src/commands/pay.ts";
import { readDoc } from "../src/lib/frontmatter.ts";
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

const APP_DIR = "people/pat-lee/applications/2026-01-01_acme_engineer";
const SECOND_DIR = "people/pat-lee/applications/2026-01-02_beta_engineer";

test(
  "pay CLI reports the median of each group's annualized pay endpoints",
  withFixture(
    {
      [`${APP_DIR}/record.md`]: '---\ntype: application\nperson: pat-lee\ncompany: "Acme"\nrole: "Engineer"\nstatus: drafted\nresume: ai-engineer\nupdated: "2026-01-01"\n---\n',
      [`${APP_DIR}/posting.md`]: '---\ntype: posting\nperson: pat-lee\ncompany: "Acme"\nrole: "Engineer"\npay_min: 50\npay_max: 60\npay_period: hour\n---\n',
      [`${SECOND_DIR}/record.md`]: '---\ntype: application\nperson: pat-lee\ncompany: "Beta"\nrole: "Engineer"\nstatus: drafted\nresume: software\nupdated: "2026-01-02"\n---\n',
      [`${SECOND_DIR}/posting.md`]: '---\ntype: posting\nperson: pat-lee\ncompany: "Beta"\nrole: "Engineer"\npay_min: 90000\npay_period: year\n---\n',
    },
    () => {
      const pay = (by: string) => execFileSync(process.execPath,
        [join(REAL_ROOT, "tools/src/cli.ts"), "pay", "--person", "pat-lee", "--by", by], { encoding: "utf8" })
        .trimEnd().split(/\r?\n/).map((line) => line.replace(/ +/g, " "));
      assert.deepEqual(pay("variant"), [
        "by variant:",
        "ai-engineer min=104000 median=114400 max=124800 (n=2)",
        "software min=90000 median=90000 max=90000 (n=1)",
      ]);
      assert.deepEqual(pay("role"), ["by role:", "Engineer min=90000 median=104000 max=124800 (n=3)"]);
      assert.throws(() => command.run(["--by", "bogus", "--person", "pat-lee"]), /--by must be/);
    },
  ),
);

test("app new preserves zero pay endpoints without inventing missing ones", withFixture({}, () => {
  const cli = (...args: string[]) => execFileSync(process.execPath,
    [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { encoding: "utf8" });
  for (const [role, min, max] of [
    ["Stipend", "0", "10000"], ["Unpaid", "0", "0"],
    ["Minimum", "0", undefined], ["Maximum", undefined, "0"],
    ["Unlisted", undefined, undefined], ["Salaried", "40000", "60000"],
  ] as const) {
    cli("app", "new", "--company", role, "--role", role, "--pay-period", "year",
      ...(min === undefined ? [] : ["--pay-min", min]), ...(max === undefined ? [] : ["--pay-max", max]));
  }
  const rows = cli("pay", "--by", "role").trimEnd().split(/\r?\n/).map((line) => line.replace(/ +/g, " "));
  assert.deepEqual(rows, [
    "by role:",
    "Maximum min=0 median=0 max=0 (n=1)",
    "Minimum min=0 median=0 max=0 (n=1)",
    "Salaried min=40000 median=50000 max=60000 (n=2)",
    "Stipend min=0 median=5000 max=10000 (n=2)",
    "Unpaid min=0 median=0 max=0 (n=2)",
  ]);
}));

const runCli = (...args: string[]) => spawnSync(process.execPath,
  [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { encoding: "utf8" });

test("app new rejects an unsupported or missing pay period before creating an application", withFixture({}, (fx) => {
  for (const args of [["--pay-period", "fortnightly"], ["--pay-period="], ["--pay-period"]]) {
    const run = runCli("app", "new", "--company", "Acme", "--role", "Engineer", "--pay-min", "50", ...args);
    assert.equal(run.status, 1, run.stdout || run.stderr);
    assert.match(run.stderr, /--pay-period must be hour\|week\|month\|year/);
    assert.equal(existsSync(join(fx.root, "people", "pat-lee", "applications")), false);
  }
}));

test("app new stores canonical pay periods and reports annual pay for all recognized units", withFixture({}, (fx) => {
  const cases = [
    ["Annual", "annual", "year", 50],
    ["Default", undefined, undefined, 50],
    ["Hourly", "Hourly", "hour", 104000],
    ["Month", "month", "month", 600],
    ["Monthly", "monthly", "month", 600],
    ["Week", "week", "week", 2600],
    ["Weekly", "weekly", "week", 2600],
    ["Yearly", "yearly", "year", 50],
  ] as const;
  for (const [role, period, canonical] of cases) {
    const run = runCli("app", "new", "--company", role, "--role", role, "--pay-min", "50",
      ...(period === undefined ? [] : ["--pay-period", period]));
    assert.equal(run.status, 0, run.stderr);
    const posting = readDoc(join(fx.root, run.stdout.trim(), "posting.md")).data;
    assert.equal(posting.pay_period ?? undefined, canonical, role);
  }
  const pay = runCli("pay", "--by", "role");
  assert.equal(pay.status, 0, pay.stderr);
  assert.equal(pay.stderr, "");
  assert.deepEqual(pay.stdout.trimEnd().split(/\r?\n/).map((line) => line.replace(/ +/g, " ")), [
    "by role:",
    ...cases.map(([role, , , amount]) => `${role} min=${amount} median=${amount} max=${amount} (n=1)`),
  ]);
}));

test("pay diagnoses unsupported historical periods without counting them as yearly", withFixture({}, (fx) => {
  const dirs = [
    ["legacy-alias", "pay_period: hourly\n", 50],
    ["legacy-bad-text", "pay_period: fortnightly\n", 7],
    ["legacy-bad-number", "pay_period: 52\n", 9],
    ["legacy-omitted", "", 90000],
  ] as const;
  for (const [dir, unit, value] of dirs) {
    const app = join("people", "pat-lee", "applications", dir);
    const common = "person: pat-lee\ncompany: Example\nrole: Engineer\n";
    fx.write(join(app, "record.md"), `---\ntype: application\n${common}status: drafted\nupdated: "2026-01-01"\n---\n`);
    fx.write(join(app, "posting.md"), `---\ntype: posting\n${common}pay_min: ${value}\n${unit}---\n`);
  }
  const pay = runCli("pay", "--by", "role");
  assert.equal(pay.status, 0, pay.stderr);
  assert.match(pay.stderr, /legacy-bad-text[\\/]posting\.md:.*unsupported pay_period "fortnightly"/);
  assert.match(pay.stderr, /legacy-bad-number[\\/]posting\.md:.*unsupported pay_period \(expected text\)/);
  assert.equal(pay.stderr.trimEnd().split(/\r?\n/).length, 2);
  assert.equal(pay.stdout.trimEnd().replace(/ +/g, " "), "by role:\nEngineer min=90000 median=97000 max=104000 (n=2)");
}));

test("app new rejects blank or missing amounts without recording a zero or a posting", withFixture({}, (fx) => {
  for (const field of ["pay-min", "pay-max"]) {
    for (const value of [undefined, "", " \t ", "$, ,$"]) {
      const args = value === undefined ? [`--${field}`] : [`--${field}`, value];
      const run = runCli("app", "new", "--company", "Acme", "--role", "Engineer", ...args);
      assert.equal(run.status, 1, `${JSON.stringify(args)}: ${run.stdout || run.stderr}`);
      assert.equal(run.stderr.trim(), `--${field} takes a number`);
      assert.equal(existsSync(join(fx.root, "people", "pat-lee", "applications")), false);
    }
  }
  for (const [role, args, min, max] of [
    ["Stipend", ["--pay-min", "0", "--pay-max", "$10,000"], 0, 10000],
    ["Unpaid", ["--pay-max", "$0"], undefined, 0],
    ["Unlisted", [], undefined, undefined],
  ] as const) {
    const run = runCli("app", "new", "--company", role, "--role", role, ...args);
    assert.equal(run.status, 0, run.stderr);
    const { data } = readDoc(join(fx.root, run.stdout.trim(), "posting.md"));
    assert.deepEqual([data.pay_min ?? undefined, data.pay_max ?? undefined], [min, max], role);
  }
}));

function payWithHoursConfig(config: string, includeHourly = true) {
  const common = "person: pat-lee\ncompany: Example\nrole: Engineer\n";
  const record = `---\ntype: application\n${common}status: drafted\n---\n`;
  const fixture = makeFixture({
    "custom/pipeline.yaml": config,
    ...(includeHourly ? {
      [`${APP_DIR}/record.md`]: record,
      [`${APP_DIR}/posting.md`]: `---\ntype: posting\n${common}pay_min: 50\npay_max: 60\npay_period: hour\n---\n`,
    } : {}),
    [`${SECOND_DIR}/record.md`]: record,
    [`${SECOND_DIR}/posting.md`]: `---\ntype: posting\n${common}pay_min: 90000\npay_period: year\n---\n`,
  });
  const root = fixture.root;
  const names = () => [".", ...readdirSync(root, { recursive: true, encoding: "utf8" }).sort()];
  const snapshot = () => names().map((name) => {
    const path = join(root, name), metadata = statSync(path);
    return [name, metadata.mtimeMs, metadata.mode, metadata.isFile() ? readFileSync(path) : null];
  });
  try {
    const before = snapshot();
    const result = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"),
      "pay", "--person", "pat-lee", "--by", "role"], {
      cwd: root, encoding: "utf8", timeout: 10_000,
      env: { RESUMES_ROOT: root, HOME: root, USERPROFILE: root, PATH: root, TMPDIR: root,
        TEMP: root, TMP: root, SystemRoot: process.env.SystemRoot },
    });
    assert.ifError(result.error);
    assert.deepEqual(snapshot(), before, "pay must not change the fixture's configuration or records");
    return result;
  } finally {
    fixture.cleanup();
  }
}

test("pay retains default hours when omitted and honors a valid custom work year", () => {
  for (const [config, expected] of [
    ["guide_research_days: 30\n", "min=90000 median=104000 max=124800 (n=3)"],
    ["hours_per_year: 2000\n", "min=90000 median=100000 max=120000 (n=3)"],
  ]) {
    const result = payWithHoursConfig(config);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.trimEnd().replace(/ +/g, " "), `by role:\nEngineer ${expected}`);
  }
});

for (const [kind, config] of [["blank", "hours_per_year:\n"], ["null", "hours_per_year: null\n"]]) {
  test(`pay refuses a ${kind} work year rather than annualizing hourly pay as zero`, () => {
    const result = payWithHoursConfig(config);
    assert.equal(result.status, 1, `${config.trim()}: ${result.stdout}${result.stderr}`);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /hours_per_year.*positive number/);
  });
}

test("pay does not need hours_per_year for an annual-only report", () => {
  const result = payWithHoursConfig("hours_per_year:\n", false);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trimEnd().replace(/ +/g, " "),
    "by role:\nEngineer min=90000 median=90000 max=90000 (n=1)");
});
