// An activation starts from a short brief; an employer is verified once, not once per application.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { employerRoute } from "../src/lib/verified-employers.ts";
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

const state = (cli: (args: string[]) => { out: string }, dir: string) => cli(["risk", "show", dir]).out.split("\n")[0].match(/scam review: ([a-z-]+)/)?.[1];

test("an employer verified once clears later applications on its own routes only, and a confirmed scam withdraws it", fixture((fx, cli) => {
  const create = (role: string, url: string, posting?: string) => cli(["app", "new", "--company", "Acme", "--role", role, "--url", url, ...(posting ? ["--posting-file", posting] : [])]).out.trim();
  const first = create("Analyst", "https://boards.greenhouse.io/acme/jobs/1");
  assert.equal(state(cli, first), "needs-review");
  cli(["risk", "resolve", first, "cleared", "--official-url", "https://acme.example/careers", "--trusted-domains", "boards.greenhouse.io", "--source", "The official careers page links this board", "--reason", "Verified"]);
  assert.match(readFileSync(join(fx.root, "custom/companies/acme.md"), "utf8"), /verification:\n  official_url: https:\/\/acme\.example\/careers\n  routes:\n    - boards\.greenhouse\.io\/acme\n/);

  assert.equal(state(cli, create("Engineer", "https://boards.greenhouse.io/acme/jobs/2")), "cleared", "the same employer page");
  assert.equal(state(cli, create("Manager", "https://acme.example/careers/4")), "cleared", "the employer's own site");
  assert.equal(state(cli, create("Clerk", "https://boards.greenhouse.io/acme-hiring/jobs/3")), "needs-review", "another page on the shared applicant system");
  const bad = fx.write("bad.txt", "Remote clerk. We will mail you a check; deposit it and purchase equipment from our vendor.\n");
  const suspicious = create("Remote Clerk", "https://boards.greenhouse.io/acme/jobs/9", bad);
  assert.equal(state(cli, suspicious), "needs-review", "the posting's own warning signs still hold it");

  cli(["risk", "resolve", suspicious, "confirmed-scam", "--source", "The employer says it never posted this", "--reason", "Impersonation"]);
  assert.equal(state(cli, create("Director", "https://boards.greenhouse.io/acme/jobs/10")), "needs-review", "a confirmed scam under the name withdraws the verification");
}));

test("run start prints a brief, and says when the person's answers changed since the last activation", fixture((_fx, cli) => {
  const first = cli(["run", "start", "--worker", "chrome"]);
  assert.match(first.out.trim(), /^people\/pat-lee\/runs\/\S+_chrome\.md$/, "stdout stays the run log's path");
  assert.match(first.err, /since the last activation:\n  queue 0 open; searches due 0; held 0;/);
  cli(["run", "end", "--worker", "chrome"]);
  cli(["onboarding", "answer", "comp.minimum", "$70,000"]);
  assert.match(cli(["run", "start", "--worker", "chrome"]).err, /the person's answers changed since the last activation: read people\/pat-lee\/session\.local\.md/);
}));

test("an employer route keeps the employer's page on shared applicant systems", () => {
  assert.equal(employerRoute("https://boards.greenhouse.io/Acme/jobs/1"), "boards.greenhouse.io/acme");
  assert.equal(employerRoute("https://acme.wd1.myworkdayjobs.com/en-US/careers"), "acme.wd1.myworkdayjobs.com/en-us");
  assert.equal(employerRoute("https://acme.example/"), "acme.example");
  assert.equal(employerRoute("not a url"), undefined);
});
