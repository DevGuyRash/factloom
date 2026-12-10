// The standing instruction holds the person's own words, verbatim and dated.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

test("person instruct appends the person's words to the standing instruction, and the automation prompt carries them", () => {
  const fx = makeFixture();
  try {
    const env = { ...process.env, RESUMES_ROOT: fx.root };
    const cli = (args: string[]) => spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
    fx.write("people/pat-lee/profile.md", `${readFileSync(join(fx.root, "people/pat-lee/profile.md"), "utf8")}\n# Pat Lee\n\n## Standing instruction\n\n<!-- The person's own words on how autonomously to apply for them. -->\n\n## Search focus\n\nData roles.\n`);
    assert.equal(cli(["person", "instruct", "Apply without asking me.", "--on", "2026-12-01", "--via", "chat"]).status, 0);
    assert.equal(cli(["person", "instruct", "Keep going   until I say stop."]).status, 0);
    const profile = readFileSync(join(fx.root, "people/pat-lee/profile.md"), "utf8");
    const section = profile.slice(profile.indexOf("## Standing instruction"), profile.indexOf("## Search focus"));
    assert.match(section, /- 2026-12-01 \(chat\): "Apply without asking me\."\n- \d{4}-\d{2}-\d{2}: "Keep going until I say stop\."\n/);
    assert.match(profile, /## Search focus\n\nData roles\./, "the next section is untouched");
    const prompt = cli(["template", "automation-prompt"]).stdout;
    assert.match(prompt, /- 2026-12-01 \(chat\): "Apply without asking me\."/);
    const empty = cli(["person", "instruct"]);
    assert.equal(empty.status, 2);
    assert.match(empty.stderr, /needs the person's own words/);
  } finally { fx.cleanup(); }
});
