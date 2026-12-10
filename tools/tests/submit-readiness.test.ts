// app submitting sends the person's best application: onboarding settled, a tailored resume, a finished letter.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readDoc } from "../src/lib/frontmatter.ts";
import { makeFixture, REAL_ROOT, verifyFixtureApplication, answerEssentials } from "./helpers/fixture.ts";

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: (args: string[], expected?: number) => { out: string; err: string }) => void) {
  return () => {
    const fx = makeFixture();
    answerEssentials(fx.root);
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

const catalog = "---\ntype: onboarding-catalog\n---\n\n# Onboarding catalog\n\n## Work authorization\n\n### work-auth.sponsorship (essential)\n- Ask: Will you need sponsorship?\n- Shape: yes / no\n- Policy: auto\n";

test("submitting waits for the essential answers, then for a tailored resume and a cover letter or the reason each was left out", fixture((fx, cli) => {
  fx.write("shared/onboarding.md", catalog);
  fx.write("people/pat-lee/answers.md", "---\ntype: answers\nperson: pat-lee\n---\n\n# Answers\n");
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  const record = join(fx.root, dir, "record.md");
  const before = readFileSync(record, "utf8");

  const first = cli(["app", "submitting", dir], 1).err;
  assert.match(first, /essential onboarding answers are open \(work-auth\.sponsorship\)/);
  assert.match(first, /no tailored resume/);
  assert.match(first, /no cover letter/);
  assert.equal(readFileSync(record, "utf8"), before, "a refused submit click changes nothing");

  cli(["onboarding", "answer", "work-auth.sponsorship", "No"]);
  const second = cli(["app", "submitting", dir], 1).err;
  assert.doesNotMatch(second, /essential/);
  assert.match(cli(["app", "submitting", dir, "--no-tailor", ""], 1).err, /--no-tailor needs the reason/);

  cli(["app", "submitting", dir, "--no-tailor", "quick apply sends the site's saved resume", "--no-letter", "the form has no place for a letter"]);
  const { data } = readDoc<{ untailored_reason: string; no_letter_reason: string; submit_clicked: string }>(record);
  assert.equal(data.untailored_reason, "quick apply sends the site's saved resume");
  assert.equal(data.no_letter_reason, "the form has no place for a letter");
  assert.ok(data.submit_clicked);
}));

test("a tailoring spec without its built document is no tailored resume", fixture((fx, cli) => {
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  fx.write(join(dir, "resume-tailored.yaml"), "type: tailored-resume\nperson: pat-lee\nvariant: general\noutput: Pat_Lee_Resume_acme\n");
  const submitting = ["app", "submitting", dir, "--no-letter", "no place for one"];
  assert.match(cli(submitting, 1).err, /no tailored resume file \(resume-tailored\.yaml is there, its DOCX or PDF is not\)/);
  assert.equal(readDoc<any>(join(fx.root, dir, "record.md")).data.submit_clicked, undefined);
  fx.write(join(dir, "Pat_Lee_Resume_acme.docx"), "built");
  cli([...submitting, "--artifact", join(fx.root, dir, "Pat_Lee_Resume_acme.docx")]);
}));

test("a cover letter goes out finished: an unfinished one stops the submit click, a finished one passes", fixture((fx, cli) => {
  const dir = cli(["app", "new", "--company", "Acme", "--role", "Analyst", "--url", "https://acme.example/jobs/1"]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  const letter = (body: string) => fx.write(join(dir, "cover-letter.md"), `---\ntype: cover-letter\nperson: pat-lee\ncompany: Acme\nrole: Analyst\ndate: 2026-12-09\n---\n\n${body}\n`);
  letter("Dear Hiring Team,\n\n<!-- Opening: the role and one specific reason. -->\n\nSincerely,\nPat Lee");
  assert.match(cli(["app", "submitting", dir, "--no-tailor", "the form takes no resume file"], 1).err, /cover letter not finished/);
  letter("Dear Hiring Team,\n\nI am applying for the Analyst role at Acme because its reporting work matches what I have built.\n\nSincerely,\nPat Lee");
  cli(["app", "submitting", dir, "--no-tailor", "the form takes no resume file"]);
}));
