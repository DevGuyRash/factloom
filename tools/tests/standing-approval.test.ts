// Someone who has already said it is not asked again, and nothing but their recorded yes sends anything.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { answerEssentials, makeFixture, REAL_ROOT, verifyFixtureApplication } from "./helpers/fixture.ts";

type Fx = ReturnType<typeof makeFixture>;
const PROFILE = "people/pat-lee/profile.md";

function fixture(profileBody: string, fn: (fx: Fx, cli: (args: string[], expected?: number) => { out: string; err: string }) => void) {
  return () => {
    const fx = makeFixture();
    answerEssentials(fx.root);
    const answers = join(fx.root, "people/pat-lee/answers.md");
    fx.write("people/pat-lee/answers.md", readFileSync(answers, "utf8").replace(/### consent\.standing-approval\n(?:- .*\n)+\n?/, ""));
    fx.write(PROFILE, `${readFileSync(join(fx.root, PROFILE), "utf8")}\n${profileBody}`);
    const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root };
    delete env.RESUMES_WORKER;
    const cli = (args: string[], expected = 0) => {
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    try { fn(fx, cli); } finally { fx.cleanup(); }
  };
}

test("approval already in the profile is quoted to be recorded, and sends nothing until it is", fixture(`## Standing instruction

On October 3 Pat said: "You are now approved for autonomous applications indefinitely." An agent noted that approval seems wide.
Later: “don’t ask per resume. Just submit”. Asked "Do you approve each one?", and about "a blue theme".
<!-- "I approve everything", an example in a comment -->
`, (fx, cli) => {
  const list = cli(["onboarding"]).out;
  assert.match(list, /they may have answered this already, in people\/pat-lee\/profile\.md[\s\S]*"You are now approved for autonomous applications indefinitely\."\n\s+"don’t ask per resume\. Just submit"/);
  assert.doesNotMatch(list, /seems wide|Do you approve each|blue theme|I approve everything/, "their own statements only");
  assert.match(cli(["run", "start"]).err, /nothing can be sent until consent\.standing-approval is answered; people\/pat-lee\/profile\.md quotes them on it: read that/);
  assert.match(cli(["status"]).out, /profile\.md quotes them on it/);

  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  const submitting = ["app", "submitting", dir, "--no-tailor", "no upload", "--no-letter", "no place for one"];
  assert.match(cli(submitting, 1).err, /consent\.standing-approval/, "words found are not a yes");
  cli(["onboarding", "answer", "consent.standing-approval", "You are now approved for autonomous applications indefinitely.", "--free-text", "--grants", "yes", "--save"]);
  assert.doesNotMatch(cli(["onboarding"]).out, /may have answered this already/);
  assert.doesNotMatch(cli(["status"]).out, /standing-approval/);
  cli(submitting);
}));

test("a refusal in the profile is shown as said, for whoever records it", fixture(`## Standing instruction

- 2026-10-01: "Always ask me before you send anything"
`, (_fx, cli) => {
  assert.match(cli(["onboarding"]).out, /where two disagree the later ones stand[\s\S]*"Always ask me before you send anything"/);
  cli(["onboarding", "answer", "consent.standing-approval", "Always ask me before you send anything", "--save"], 2);
}));

test("someone who said nothing about it is asked", fixture('## Notes\n\nPat said: "I like mornings."\n', (_fx, cli) => {
  assert.doesNotMatch(cli(["onboarding"]).out, /may have answered/);
  assert.match(cli(["status"]).out, /consent\.standing-approval is answered: ask for it first/);
}));
