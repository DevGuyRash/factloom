import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { join } from "node:path";
import YAML from "yaml";
import { rebuildTailored, tailorApplication } from "../src/commands/tailor.ts";
import { extractDocumentText } from "../src/lib/pii.ts";
import { readDoc } from "../src/lib/frontmatter.ts";
import { answerEssentials, makeFixture, REAL_ROOT, verifyFixtureApplication } from "./helpers/fixture.ts";

function seed(fx: ReturnType<typeof makeFixture>, confirm = false): string {
  fx.write("shared/lexicon.yaml", readFileSync(join(REAL_ROOT, "shared", "lexicon.yaml"), "utf8"));
  fx.write("shared/templates/themes/classic-blue.json", readFileSync(join(REAL_ROOT, "shared", "templates", "themes", "classic-blue.json"), "utf8"));
  fx.write("people/pat-lee/resumes/source/facts.yaml", `
person: pat-lee
name: Pat Lee
contact: [{ text: "Phoenix, AZ" }]
skills: {}
projects:
  widgets:
    title: "Widgets"
    bullets:
      - text: "Shipped a Python data pipeline."${confirm ? "\n        confirm: [\"needs confirmation\"]" : ""}
      - text: "Organized the office supply closet."
lines: {}
`);
  fx.write("people/pat-lee/resumes/source/variants/general.yaml", `
variant: general
theme: classic-blue
headline: "Generalist"
output: Pat_Lee_Resume
sections:
  - title: Projects
    entries:
      - project: widgets
        bullets: [1, 0]
`);
  const appDir = "people/pat-lee/applications/2026-10-01_acme_python-role";
  fx.write(`${appDir}/record.md`, `---\ntype: application\nperson: pat-lee\ncompany: "Acme"\nrole: "Python Role"\nstatus: drafted\nupdated: 2026-10-01\nresume: general\n---\n`);
  fx.write(`${appDir}/posting.md`, `---\ntype: posting\nperson: pat-lee\ncompany: "Acme"\nrole: "Python Role"\ncaptured: 2026-10-01\n---\n\n## Description\n\nWe need strong Python experience.\n`);
  return join(fx.root, appDir);
}

test("tailor reorders bullets toward the posting's keywords without adding new text", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const { specPath, files } = await tailorApplication(dir, {}, fx.root);
    const spec = YAML.parse(readFileSync(specPath, "utf8")) as { sections: { entries: { bullets: number[] }[] }[] };
    assert.deepStrictEqual(spec.sections[0].entries[0].bullets, [0, 1], "the Python bullet (index 0) now leads, matching the posting");
    assert.ok(files.some((f) => f.endsWith(".docx")), "a docx was rendered beside the spec");
    // The employer's name tells this upload apart from other tailored copies on boards that list them by name.
    assert.ok(files.every((f) => /_acme\.(docx|pdf)$/.test(f)), files.join(", "));
  } finally {
    fx.cleanup();
  }
});

test("the CLI ranks inline and shared claims and records the rendered upload and letter", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx, true);
    verifyFixtureApplication(fx.root, dir);
    answerEssentials(fx.root);
    assert.doesNotMatch(readFileSync(join(fx.root, "people/pat-lee/answers.md"), "utf8"), /experience\.years-total/);
    fx.write("people/pat-lee/resumes/source/research-controls.yaml", "mode: genuine_career\nevidence_only: true\n");
    const posting = join(dir, "posting.md");
    writeFileSync(posting, readFileSync(posting, "utf8") + "Rust experience desired.\n");
    const variant = join(fx.root, "people/pat-lee/resumes/source/variants/general.yaml");
    const spec = YAML.parse(readFileSync(variant, "utf8"));
    spec.sections.push(
      { title: "Skills", labeled: [{ label: "Design", items: "Figma" }, { label: "Models", items: "Python" }] },
      { title: "Experience", entries: [
        { title: "Program Director", dates: "2025", bullets: ["Opened a new observatory."] },
        { title: "Research Lead", dates: "2024", bullets: ["Led two teams.", "Built Python models."] },
      ] },
      { title: "Education", lines: [{ left: "Hill College", rest: " | Applied Statistics" }] },
    );
    writeFileSync(variant, YAML.stringify(spec));
    const cli = (...args: string[]) => {
      const result = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args], { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
    };
    cli("tailor", dir);
    const path = join(dir, "resume-tailored.yaml");
    const tailored = YAML.parse(readFileSync(path, "utf8"));
    assert.equal(tailored.sections[1].labeled[0].label, "Models");
    assert.equal(tailored.sections[2].entries[0].title, "Program Director");
    assert.deepEqual(tailored.sections[2].entries[1].bullets, ["Built Python models.", "Led two teams."]);
    tailored.headline = "Senior Python Architect";
    tailored.sections.unshift({ title: "Summary", paragraph: "I build climate forecasts." });
    tailored.sections[1].entries[0].bullets = ["0", { text: "Raised coverage by 38% using Rust." }];
    tailored.sections[1].entries.push({ project: "snow", title: "Snowfall Atlas", bullets: ["Mapped 52 winter storms."] });
    writeFileSync(path, YAML.stringify(tailored));
    cli("tailor", dir, "--spec");
    const report = readDoc(join(dir, "keywords.md")).body;
    assert.match(report, /## Matched terms\n\n- Python\n- Rust\n/);
    assert.doesNotMatch(report, /Absent from both the resume and shared facts\n\n- Rust/);
    const file = join(dir, "Pat_Lee_Resume_acme.docx");
    const letter = join(dir, "cover-letter.md");
    writeFileSync(letter, "---\ntype: cover-letter\nperson: pat-lee\n---\nDear Acme team, this fictional candidate needs confirmation.\n");
    cli("letter", letter);
    const wrong = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), "app", "submitting", dir, "--artifact", join(dir, "Pat_Lee_Cover_Letter.docx")],
      { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /names a cover letter/);
    assert.equal(readDoc(join(dir, "record.md")).data.submit_clicked, undefined);
    cli("app", "submitting", dir, "--artifact", file);
    cli("app", "submit", dir, "--confirmation", "Fixture receipt");
    const record = readDoc(join(dir, "record.md")).data;
    assert.equal(record.status, "submitted");
    const { readSubmissionArtifact } = await import("../src/lib/tailored-artifact.ts");
    const frozen = readSubmissionArtifact(dir, record);
    const text = await extractDocumentText(frozen.selected_file!);
    for (const claim of ["Senior Python Architect", "I build climate forecasts.", "Python data pipeline", "Raised coverage by 38%", "Snowfall Atlas", "Mapped 52 winter storms", "Research Lead", "Hill College", "Applied Statistics"]) assert.ok(text?.includes(claim), claim);
  } finally { fx.cleanup(); }
});

test("tailor --spec brings in an omitted job and diagnoses a reference with no content", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    // A second job the variant leaves out: the agent may bring it in for this posting.
    const factsPath = join(fx.root, "people/pat-lee/resumes/source/facts.yaml");
    writeFileSync(factsPath, readFileSync(factsPath, "utf8").replace("lines: {}", "jobs:\n  acme:\n    title: \"Data Analyst\"\n    bullets:\n      - text: \"Automated weekly reports in Python.\"\nlines: {}"));
    const { specPath } = await tailorApplication(dir, {}, fx.root);
    const spec = YAML.parse(readFileSync(specPath, "utf8"));
    spec.sections.unshift({ title: "Experience", entries: [{ job: "acme" }] });
    writeFileSync(specPath, YAML.stringify(spec));
    const { files } = await rebuildTailored(dir, {}, fx.root);
    assert.ok(files.some((f) => f.endsWith(".docx")), "rendered from the edited spec");

    spec.sections[0].entries = [{ job: "nowhere" }];
    writeFileSync(specPath, YAML.stringify(spec));
    await assert.rejects(rebuildTailored(dir, {}, fx.root), /provide a title/);
  } finally {
    fx.cleanup();
  }
});

test("a quick apply sends this application's own copy, named for the role so the site never shows another employer's name", () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    verifyFixtureApplication(fx.root, dir);
    answerEssentials(fx.root);
    const cli = (...args: string[]) => {
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args], { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    cli("tailor", dir, "--neutral");
    const files = readdirSync(dir).filter((f) => /\.(?:docx|pdf)$/.test(f));
    assert.ok(files.length);
    for (const file of files) assert.match(file, /^Pat_Lee_Resume_python-role\.(?:docx|pdf)$/);
    cli("app", "submitting", dir, "--artifact", join(dir, files[0]), "--no-letter", "the quick apply has no place for a letter");
    const { data } = readDoc<{ submission_artifact: { snapshot: string }; untailored_reason?: string }>(join(dir, "record.md"));
    assert.equal(JSON.parse(readFileSync(join(dir, data.submission_artifact.snapshot), "utf8")).selected_file, files[0], "the copy that was uploaded is the one kept as sent");
    assert.equal(data.untailored_reason, undefined);
  } finally {
    fx.cleanup();
  }
});

test("tailor leaves jobs newest first and moves only what is inside them, and projects", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx), source = join(fx.root, "people/pat-lee/resumes/source");
    writeFileSync(join(source, "facts.yaml"), readFileSync(join(source, "facts.yaml"), "utf8").replace("lines: {}", `  reports:
    title: "Reports"
    bullets:
      - text: "Automated reports with Python and Python tests."
jobs:
  current:
    title: "Beta | Coordinator"
    dates: "2024 – Present"
    bullets:
      - text: "Ran the front desk."
      - text: "Wrote Python scripts for the schedule."
  earlier:
    title: "Gamma | Analyst"
    dates: "2020 – 2024"
    bullets:
      - text: "Built Python reports."
      - text: "Moved a Python service to a new host."
lines: {}`));
    writeFileSync(join(source, "variants/general.yaml"), `${readFileSync(join(source, "variants/general.yaml"), "utf8").replace("bullets: [1, 0]", "bullets: [1]")}      - project: reports\n  - title: Experience\n    entries:\n      - job: current\n      - job: earlier\n`);
    const { specPath } = await tailorApplication(dir, {}, fx.root);
    const [projects, experience] = (YAML.parse(readFileSync(specPath, "utf8")) as { sections: { entries: { job?: string; project?: string; bullets: number[] }[] }[] }).sections;
    assert.deepStrictEqual(projects.entries.map((e) => e.project), ["reports", "widgets"], "the project that answers the posting leads");
    assert.deepStrictEqual(experience.entries.map((e) => e.job), ["current", "earlier"], "the earlier job matches more, and still comes second");
    assert.deepStrictEqual(experience.entries[0].bullets, [1, 0], "inside a job the matching bullet leads");
  } finally {
    fx.cleanup();
  }
});
