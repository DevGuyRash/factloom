import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import command from "../src/commands/pay.ts";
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
