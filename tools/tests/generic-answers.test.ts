// One answer per general question, found again whatever a form calls it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadAnswers } from "../src/lib/catalog.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: (args: string[], expected?: number) => { out: string; err: string }) => void) {
  return () => {
    const fx = makeFixture();
    const cli = (args: string[], expected = 0) => {
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    try { fn(fx, cli); } finally { fx.cleanup(); }
  };
}

const score = (out: string, id: string) => Number(out.match(new RegExp(`^${id.replace(/\./g, "\\.")} \\([a-z]+, match ([\\d.]+)\\)`, "m"))?.[1] ?? 0);

test("a wording a form used is kept with its answer, and a later wording close to it finds the same answer first", fixture((fx, cli) => {
  cli(["onboarding", "start"]);
  const asked = "Is any coworker at this firm a friend of yours?";
  const before = score(cli(["onboarding", "find", asked]).out, "company.relatives");
  cli(["onboarding", "answer", "company.relatives", "No", "--seen", "Is anyone at this firm a friend or coworker of yours?"]);
  const found = cli(["onboarding", "find", asked]).out;
  assert.match(found.split("\n")[0], /^company\.relatives \(confirm, match [\d.]+\): answer: No$/);
  assert.ok(score(found, "company.relatives") > before, "the recorded wording raises the match");
  cli(["onboarding", "answer", "company.relatives", "No", "--seen", "Do you know anyone employed here?", "--save"]);
  assert.deepEqual(loadAnswers(join(fx.root, "people/pat-lee/answers.md")).get("company.relatives")?.phrasings, ["Is anyone at this firm a friend or coworker of yours?", "Do you know anyone employed here?"]);
  cli(["onboarding", "start"]);
  assert.equal(loadAnswers(join(fx.root, "people/pat-lee/session.local.md")).get("company.relatives")?.phrasings?.length, 2, "a new session keeps the wordings");
}));

test("a question the catalog lacks becomes an entry for any employer, for the person's review, and later forms find it", fixture((fx, cli) => {
  assert.match(cli(["onboarding", "answer", "crypto.ownership", "No"], 2).err, /not in the catalog[\s\S]*--ask/);
  cli(["onboarding", "answer", "crypto.ownership", "No", "--ask", "Do you own cryptocurrency?", "--seen", "Do you currently hold any crypto assets?"]);
  cli(["onboarding", "answer", "crypto.ownership", "No", "--ask", "Do you own cryptocurrency?"]);
  const custom = readFileSync(join(fx.root, "custom/onboarding.md"), "utf8");
  assert.equal(custom.match(/^### crypto\.ownership$/gm)?.length, 1, "added once");
  assert.match(custom, /## Added during runs\n\n### crypto\.ownership\n- Ask: Do you own cryptocurrency\?\n- Seen as: "Do you currently hold any crypto assets\?"\n- Shape: the value forms take\n- Policy: confirm\n- Added: \d{4}-\d{2}-\d{2}, during a run; for the person's review\n/);
  assert.match(readFileSync(join(fx.root, "people/pat-lee/inbox.md"), "utf8"), /"Do you currently hold any crypto assets\?"\n- Answer used: No\n[\s\S]*Suggested id: crypto\.ownership/);
  assert.match(cli(["onboarding", "find", "Do you hold digital assets like crypto?"]).out.split("\n")[0], /^crypto\.ownership .*answer: No$/);
}));

test("a refused answer leaves nothing behind", fixture((fx, cli) => {
  const files = ["custom/onboarding.md", "people/pat-lee/inbox.md", "people/pat-lee/session.local.md"];
  assert.match(cli(["onboarding", "answer", "crypto.ownership", "x".repeat(201), "--ask", "Do you own cryptocurrency?"], 2).err, /the value a form takes \(201 characters/);
  assert.deepEqual(files.filter((f) => existsSync(join(fx.root, f))), []);
}));

test("an answer is the value a form takes: an explanation is refused unless it is a free-text field's wording", fixture((fx, cli) => {
  const long = "No relatives, friends, or acquaintances currently or formerly employed by the employer or its named affiliates; this answer covers every relationship question of this kind on any application form, whether it names relatives, friends, or acquaintances.";
  assert.ok(long.length > 200);
  assert.match(cli(["onboarding", "answer", "company.relatives", long], 2).err, /the value a form takes .*--notes/);
  cli(["onboarding", "answer", "company.relatives", "No", "--notes", long]);
  cli(["onboarding", "answer", "comp.strategy", long, "--free-text"]);
  const session = loadAnswers(join(fx.root, "people/pat-lee/session.local.md"));
  assert.equal(session.get("company.relatives")?.answer, "No");
  assert.equal(session.get("comp.strategy")?.answer, long);
}));
