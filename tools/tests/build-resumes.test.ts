// build-resumes: fixture tests for the render pipeline and guide derivation.
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import test from "node:test";
import { join } from "node:path";
import JSZip from "jszip";
import { buildVariant } from "../src/commands/build-resumes.ts";
import { readDoc } from "../src/lib/frontmatter.ts";
import { listGenerated, staleGenerated } from "../src/lib/generated.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

async function documentXml(file: string): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(file));
  const entry = zip.file("word/document.xml");
  if (!entry) throw new Error(`${file}: word/document.xml missing`);
  return entry.async("string");
}
const textOf = (xml: string) => xml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

type Fixture = ReturnType<typeof makeFixture>;

function seedFixture(fx: Fixture): void {
  fx.write("shared/templates/themes/classic-blue.json", readFileSync(join(REAL_ROOT, "shared", "templates", "themes", "classic-blue.json"), "utf8"));
  fx.write("people/pat-lee/resumes/source/facts.yaml", `
person: pat-lee
name: Pat Lee
contact:
  - text: Phoenix, AZ
skills:
  data: { label: "Data", items: "SQL, Python" }
projects:
  widgets:
    title: "Widgets Inc | Internal Tooling"
    dates: "2024 - Present"
    bullets:
      - text: "Shipped a **widget** pipeline that needs confirmation."
        confirm: ["needs confirmation"]
      - text: "Shipped a second widget with no open questions."
lines:
  edu1: { left: "State University", rest: " | B.S. Computer Science" }
`);
  fx.write("people/pat-lee/resumes/source/variants/test-variant.yaml", `
variant: test-variant
theme: classic-blue
headline: "Data Analyst"
output: Pat_Lee_Resume
sections:
  - title: Technical Skills
    labeled: [data]
  - title: Projects
    entries:
      - project: widgets
  - title: Education
    lines: [edu1]
`);
  fx.write("people/pat-lee/resumes/active/test-variant/guide.md", `---
type: resume-guide
person: pat-lee
status: ready
use_for: [placeholder]
review: ["Confirm: obsolete note"]
---
Placeholder guide body, kept as-is by the builder.
`);
}

test("build-resumes renders a variant from facts.yaml + variant YAML and derives the guide", async () => {
  const fx = makeFixture();
  try {
    seedFixture(fx);
    const dir = join(fx.root, "people", "pat-lee", "resumes", "active", "test-variant");
    const files = await buildVariant("pat-lee", "test-variant", dir, fx.root);
    const docx = files.find((f) => f.endsWith(".docx"));
    assert.ok(docx, "a .docx was written");
    const text = textOf(await documentXml(docx!));
    for (const s of ["Pat Lee", "Data Analyst", "Data: SQL, Python", "Widgets Inc", "widget pipeline", "State University"]) assert.ok(text.includes(s), s);

    const { data } = readDoc(join(dir, "guide.md"));
    assert.deepStrictEqual(data.review, []);
    assert.strictEqual(data.status, "ready", "legacy and current source notes do not create review tasks");
    assert.strictEqual(data.generated, true, "the guide records that its files are built from source");
    assert.deepStrictEqual(data.use_for, ["placeholder"], "unrelated fields stay untouched");
  } finally {
    fx.cleanup();
  }
});

test("a copied inline-only work history builds without further intake", async () => {
  const fx = makeFixture();
  try {
    seedFixture(fx);
    fx.write("people/pat-lee/resumes/source/facts.yaml", "person: pat-lee\nname: Pat Lee\ncontact: [{text: pat@example.com}]\njobs: {}\nprojects: {}\nskills: {}\nlines: {}\n");
    const cli = (...args: string[]) => {
      const result = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args], { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    assert.match(cli("status"), /resume intake:/);
    fx.write("people/pat-lee/resumes/source/variants/test-variant.yaml", `variant: test-variant
theme: classic-blue
headline: Flight Director
output: Pat_Lee_Resume
sections:
  - title: Missions
    entries:
      - job: lunar
        title: Lunar Program Director
        dates: "2022 – 2025"
        bullets: ["Led the first polar landing."]
`);
    const log = cli("variant", "new", "missions", "--from", "test-variant");
    assert.doesNotMatch(log, /has no dates/);
    const docx = join(fx.root, "people/pat-lee/resumes/active/missions/Pat_Lee_Resume.docx");
    assert.match(textOf(await documentXml(docx)), /Lunar Program Director.*first polar landing/);
    assert.doesNotMatch(cli("status"), /resume intake:/);
  } finally { fx.cleanup(); }
});

test("build-resumes clears review and marks ready when no bullet needs confirmation", async () => {
  const fx = makeFixture();
  try {
    seedFixture(fx);
    // Drop the confirm flag so this variant's only bullet needs no review.
    fx.write("people/pat-lee/resumes/source/facts.yaml", readFileSync(join(fx.root, "people/pat-lee/resumes/source/facts.yaml"), "utf8").replace(/\n\s*confirm: \[.*\]\n/, "\n"));
    const dir = join(fx.root, "people", "pat-lee", "resumes", "active", "test-variant");
    await buildVariant("pat-lee", "test-variant", dir, fx.root);
    const { data } = readDoc(join(dir, "guide.md"));
    assert.deepStrictEqual(data.review, []);
    assert.strictEqual(data.status, "ready");
  } finally {
    fx.cleanup();
  }
});

test("build-resumes keeps hand-written review items and leaves guides alone for review copies", async () => {
  const fx = makeFixture();
  try {
    seedFixture(fx);
    const guide = join(fx.root, "people/pat-lee/resumes/active/test-variant/guide.md");
    fx.write("people/pat-lee/resumes/active/test-variant/guide.md", readFileSync(guide, "utf8").replace('review: ["Confirm: obsolete note"]', 'review:\n  - "Confirm with Pat that this resume is current."'));
    const outDir = join(fx.root, "review-copy");
    mkdirSync(outDir, { recursive: true });
    await buildVariant("pat-lee", "test-variant", outDir, fx.root);
    assert.deepStrictEqual(readDoc(guide).data.review, ["Confirm with Pat that this resume is current."], "a review copy leaves the guide untouched");
    fx.write("people/pat-lee/resumes/source/facts.yaml", readFileSync(join(fx.root, "people/pat-lee/resumes/source/facts.yaml"), "utf8").replace(/\n\s*confirm: \[.*\]\n/, "\n"));
    await buildVariant("pat-lee", "test-variant", join(fx.root, "people/pat-lee/resumes/active/test-variant"), fx.root);
    const { data } = readDoc(guide);
    assert.deepStrictEqual(data.review, ["Confirm with Pat that this resume is current."]);
    assert.strictEqual(data.status, "needs-review", "a hand-written item still gates the resume");
  } finally {
    fx.cleanup();
  }
});

// Every resume whose guide says `generated: true` must rebuild to exactly the committed .docx (the
// document XML, with Word's random link ids normalized), in this checkout's people/ and in the demo.
// A failure after an engine update means the renderer changed the output: rebuild, review, commit.
test("generated resumes rebuild to exactly the committed files", async (t) => {
  const roots = [REAL_ROOT, join(REAL_ROOT, "examples", "demo")];
  const checked = roots.flatMap((root) => listGenerated(root));
  if (!checked.length) { t.skip("no generated resumes to check"); return; }
  for (const root of roots) {
    const stale = await staleGenerated(root);
    assert.deepStrictEqual(stale.map((g) => `${g.person}/${g.variant}`), [], "rebuild these with `resumes build-resumes --person <p> --variant <v>` and review");
  }
});

test("build-resumes --check lists generated resumes that would render differently, and writes nothing", async () => {
  const fx = makeFixture();
  const prev = process.env.RESUMES_ROOT;
  process.env.RESUMES_ROOT = fx.root;
  const lines: string[] = [];
  const log = console.log;
  try {
    seedFixture(fx);
    const active = join(fx.root, "people", "pat-lee", "resumes", "active", "test-variant");
    await buildVariant("pat-lee", "test-variant", active, fx.root);
    const before = readFileSync(join(active, "Pat_Lee_Resume.docx"));
    const command = (await import("../src/commands/build-resumes.ts")).default;
    console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    assert.strictEqual(await command.run(["--check"]), 0);
    assert.match(lines.join("\n"), /all 1 generated resume\(s\) render exactly as their files/);
    lines.length = 0;
    const facts = join(fx.root, "people", "pat-lee", "resumes", "source", "facts.yaml");
    fx.write("people/pat-lee/resumes/source/facts.yaml", readFileSync(facts, "utf8").replace("a second widget", "a third widget"));
    assert.strictEqual(await command.run(["--check"]), 1);
    assert.match(lines.join("\n"), /1 of 1 generated resume\(s\) would render differently[\s\S]*pat-lee\/test-variant/);
    lines.length = 0;
    assert.strictEqual(await command.run(["--report"]), 0);
    assert.match(lines.join("\n"), /would render differently[\s\S]*pat-lee\/test-variant/);
    assert.ok(readFileSync(join(active, "Pat_Lee_Resume.docx")).equals(before), "the active file is untouched");
  } finally {
    console.log = log;
    if (prev === undefined) delete process.env.RESUMES_ROOT; else process.env.RESUMES_ROOT = prev;
    fx.cleanup();
  }
});

function checkActive(fx: Fixture, active: string): { status: number | null; message: string } {
  const snapshot = () => readdirSync(active).sort().map((name) => [name, readFileSync(join(active, name))]);
  const before = snapshot();
  const result = spawnSync(process.execPath, [join(REAL_ROOT, "tools", "src", "cli.ts"), "build-resumes", "--check"], {
    cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8", timeout: 15000,
  });
  assert.ifError(result.error);
  assert.strictEqual(result.signal, null);
  assert.deepStrictEqual(snapshot(), before, "--check must not add, replace, or remove active files");
  return { status: result.status, message: result.stdout + result.stderr };
}

function assertMissingOutput(result: ReturnType<typeof checkActive>, expectedName: string): void {
  assert.strictEqual(result.status, 1, result.message);
  assert.match(result.message, /pat-lee\/test-variant/);
  assert.ok(result.message.includes(expectedName), result.message);
  assert.match(result.message, /missing/i);
}

test("build-resumes --check reports a renamed generated output without rewriting the old DOCX or guide", async () => {
  const fx = makeFixture();
  try {
    seedFixture(fx);
    const variant = "people/pat-lee/resumes/source/variants/test-variant.yaml";
    const active = join(fx.root, "people/pat-lee/resumes/active/test-variant");
    await buildVariant("pat-lee", "test-variant", active, fx.root);
    const current = checkActive(fx, active);
    assert.strictEqual(current.status, 0, current.message);
    assert.match(current.message, /all 1 generated resume\(s\) render exactly as their files/);
    fx.write(variant, readFileSync(join(fx.root, variant), "utf8").replace("output: Pat_Lee_Resume", "output: Pat_Lee_Revised"));

    assertMissingOutput(checkActive(fx, active), "Pat_Lee_Revised.docx");
  } finally {
    fx.cleanup();
  }
});

test("build-resumes --check reports the missing DOCX of a generated guide even when its PDF remains", async () => {
  const fx = makeFixture();
  try {
    seedFixture(fx);
    const active = join(fx.root, "people/pat-lee/resumes/active/test-variant");
    await buildVariant("pat-lee", "test-variant", active, fx.root);
    // An existing PDF is only a control; do not require a converter to run the DOCX check.
    copyFileSync(join(REAL_ROOT, "examples/demo/people/jordan-rivera/resumes/active/data-analyst/Jordan_Rivera_Resume.pdf"),
      join(active, "Pat_Lee_Resume.pdf"));
    unlinkSync(join(active, "Pat_Lee_Resume.docx"));

    assertMissingOutput(checkActive(fx, active), "Pat_Lee_Resume.docx");
  } finally {
    fx.cleanup();
  }
});

test("build-resumes --check still excludes a non-generated guide with no DOCX", () => {
  const fx = makeFixture();
  try {
    seedFixture(fx);
    const active = join(fx.root, "people/pat-lee/resumes/active/test-variant");
    const check = checkActive(fx, active);
    assert.strictEqual(check.status, 0, check.message);
    assert.match(check.message, /no generated resumes to check/);
  } finally {
    fx.cleanup();
  }
});

test("a page-fitted resume is reproduced from the fitting step its guide records, with no PDF to measure", async () => {
  const fx = makeFixture();
  try {
    seedFixture(fx);
    const { FIT_STEPS, tighten } = await import("../src/render/fit.ts");
    const { render } = await import("../src/render/docx.ts");
    const { loadTheme } = await import("../src/render/theme.ts");
    const { loadFacts, loadVariant, resolveContent } = await import("../src/render/spec.ts");
    fx.write("people/pat-lee/resumes/source/variants/test-variant.yaml", readFileSync(join(fx.root, "people/pat-lee/resumes/source/variants/test-variant.yaml"), "utf8") + "pages: 1\n");
    const step = FIT_STEPS[3];
    const content = resolveContent(loadFacts("pat-lee", fx.root), loadVariant("pat-lee", "test-variant", fx.root));
    await render(tighten(loadTheme("classic-blue", fx.root), step), content, join(fx.root, "people/pat-lee/resumes/active/test-variant/Pat_Lee_Resume.docx"));
    const guide = "people/pat-lee/resumes/active/test-variant/guide.md";
    const guideText = (fitted: string) => `---\ntype: resume-guide\nperson: pat-lee\nstatus: ready\nuse_for: [a]\ngenerated: true\nfitted: "${fitted}"\n---\n`;
    fx.write(guide, guideText(step.label));
    assert.deepStrictEqual(await staleGenerated(fx.root), [], "rendered with the recorded step, it matches exactly");
    fx.write(guide, guideText(FIT_STEPS[0].label));
    assert.deepStrictEqual((await staleGenerated(fx.root)).map((g) => g.variant), ["test-variant"], "a different recorded step renders differently");
  } finally {
    fx.cleanup();
  }
});
