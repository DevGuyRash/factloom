// Every application starts from the person's answers, and a bounded run carries its bound to each activation.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

const run = (root: string, args: string[]) => spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: root, env: { ...process.env, RESUMES_ROOT: root }, encoding: "utf8" });

test("app new starts a missing session from the saved answers and shows the screening answers, keeping stdout to the directory", () => {
  const fx = makeFixture({ "people/pat-lee/answers.md": "---\ntype: answers\nperson: pat-lee\n---\n\n### work-auth.sponsorship\n- Answer: No\n- Policy: auto\n- Confirmed: 2026-01-01\n\n### comp.minimum\n- Answer: $90,000 base\n- Policy: auto\n- Confirmed: 2026-01-01\n" });
  try {
    const r = run(fx.root, ["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout.trim(), /^people\/pat-lee\/applications\/\d{4}-\d{2}-\d{2}_acme_analyst$/);
    assert.ok(existsSync(join(fx.root, "people/pat-lee/session.local.md")));
    assert.match(r.stderr, /no session answers yet: started people\/pat-lee\/session\.local\.md from the saved answers/);
    assert.match(r.stderr, /  work-auth\.sponsorship: No\n/);
    assert.match(r.stderr, /  comp\.minimum: \$90,000 base\n/);
    assert.match(r.stderr, /  prefs\.schedule\.weekends: \(no answer: settle it before applying\)/);
    const again = run(fx.root, ["app", "new", "--company", "Beta", "--role", "Analyst", "--url", "https://beta.example/jobs/2"]);
    assert.doesNotMatch(again.stderr, /no session answers yet/, "an existing session is kept");
  } finally { fx.cleanup(); }
});

test("a bounded run's automation prompt carries its bound and says the activation that reaches it ends the run", () => {
  const fx = makeFixture();
  try {
    const r = run(fx.root, ["template", "automation-prompt", "--set", "worker=chrome", "--set", "bound=40 submissions or December 20"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /--set worker=chrome --set bound="40 submissions or December 20"`/);
    assert.match(r.stdout, /lasts until Pat Lee says stop or it reaches its bound: 40 submissions or December 20\. The activation that reaches the bound ends the session as the skill says and removes this schedule\./);
    assert.doesNotMatch(run(fx.root, ["template", "automation-prompt"]).stdout, /bound/, "an open-ended run has none");
  } finally { fx.cleanup(); }
});
