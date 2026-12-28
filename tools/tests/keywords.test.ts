// keywords: compares a posting snapshot against the resume variant used and the person's facts.
import assert from "node:assert";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import YAML from "yaml";
import { render } from "../src/render/docx.ts";
import { loadTheme } from "../src/render/theme.ts";
import { loadFacts, loadVariant, resolveContent, factEvidence } from "../src/render/spec.ts";
import test from "node:test";
import { join, relative } from "node:path";
import keywordCommand, { keywordReport } from "../src/commands/keywords.ts";
import { readDoc, writeDoc } from "../src/lib/frontmatter.ts";
import { extractDocumentText, extractDocumentTextFromBytes } from "../src/lib/pii.ts";
import { freezeSubmissionArtifact, readSubmissionArtifact, writeBuildManifest } from "../src/lib/tailored-artifact.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

function seed(fx: ReturnType<typeof makeFixture>): string {
  fx.write("shared/lexicon.yaml", readFileSync(join(REAL_ROOT, "shared", "lexicon.yaml"), "utf8"));
  fx.write("shared/templates/themes/classic-blue.json", readFileSync(join(REAL_ROOT, "shared", "templates", "themes", "classic-blue.json"), "utf8"));
  fx.write("people/pat-lee/resumes/source/facts.yaml", `
person: pat-lee
name: Pat Lee
contact: [{ text: "Phoenix, AZ" }]
skills:
  data: { label: "Data", items: "SQL, Python" }
  systems: { label: "Systems", items: "Rust" }
projects:
  widgets:
    title: "Widgets"
    bullets:
      - text: "Built a pipeline in Python and SQL."
lines: {}
`);
  fx.write("people/pat-lee/resumes/source/variants/data-analyst.yaml", `
variant: data-analyst
theme: classic-blue
headline: "Data Analyst"
output: Pat_Lee_Resume
sections:
  - title: Technical Skills
    labeled: [data]
  - title: Projects
    entries:
      - project: widgets
`);
  const appDir = "people/pat-lee/applications/2026-10-01_acme_data-analyst";
  fx.write(`${appDir}/record.md`, `---\ntype: application\nperson: pat-lee\ncompany: "Acme"\nrole: "Data Analyst"\nstatus: drafted\nupdated: 2026-10-01\nresume: data-analyst\n---\n`);
  fx.write(`${appDir}/posting.md`, `---\ntype: posting\nperson: pat-lee\ncompany: "Acme"\nrole: "Data Analyst"\ncaptured: 2026-10-01\n---\n\n## Description\n\nLooking for Python, Rust, and Go experience.\n`);
  return join(fx.root, appDir);
}

test("keywords refuses a different declared facts owner without replacing the saved report", () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const factsRel = "people/pat-lee/resumes/source/facts.yaml";
    const ownFacts = YAML.parse(readFileSync(join(fx.root, factsRel), "utf8"));
    const report = join(dir, "keywords.md");
    const run = (...args: string[]) => spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), "keywords", relative(fx.root, dir), ...args], {
      env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8", // run elsewhere, with the path as the commands print it
    });

    for (const person of [undefined, null, "pat-lee"]) {
      // Older facts files can lack a declaration; current well-formed sources name the selected person.
      fx.write(factsRel, YAML.stringify({ ...ownFacts, person }));
      const ordinary = run("--variant", "data-analyst");
      assert.strictEqual(ordinary.status, 0, ordinary.stderr);
      assert.match(readDoc(report).body, /## Matched terms\n\n- Python/);
    }
    const saved = readFileSync(report);
    const wrong = YAML.stringify({ ...ownFacts, person: "fictional-other", skills: {
      ...ownFacts.skills, data: { label: "Data", items: "Go" },
    } });
    fx.write(factsRel, wrong);

    const mismatch = run("--variant", "data-analyst");
    assert.strictEqual(mismatch.status, 1, `unexpected success: ${mismatch.stdout}`);
    assert.strictEqual(mismatch.stdout, "");
    assert.match(mismatch.stderr, /facts owner does not match the application person/);
    assert.deepStrictEqual(readFileSync(report), saved);
    assert.strictEqual(readFileSync(join(fx.root, factsRel), "utf8"), wrong);
  } finally { fx.cleanup(); }
});

test("keywords reports matched terms, facts-not-resume gaps, and posting gaps with no evidence", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const { path } = await keywordReport(dir, fx.root);
    const { data, body } = readDoc(path);
    assert.strictEqual(data.type, "keyword-report");
    assert.strictEqual(data.person, "pat-lee");
    assert.strictEqual(data.resume, "data-analyst");
    assert.match(body, /Matched terms[\s\S]*- Python/, "Python matched (in posting and resume)");
    assert.match(body, /missing from this resume[\s\S]*- Rust/, "Rust is in facts but not this resume");
    assert.match(body, /Absent from both the resume and shared facts\n\n- Go/, "Go has no evidence anywhere in facts");
  } finally {
    fx.cleanup();
  }
});

test("keywords ranks every variant when the record names no resume, and an explicit variant wins", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    fx.write("people/pat-lee/resumes/source/variants/systems.yaml", `variant: systems\ntheme: classic-blue\nheadline: "Systems Engineer"\noutput: Pat_Lee_Resume\nsections:\n  - title: Technical Skills\n    labeled: [systems]\n`);
    fx.write("people/pat-lee/applications/2026-10-01_acme_data-analyst/record.md", `---\ntype: application\nperson: pat-lee\ncompany: "Acme"\nrole: "Engineer"\nstatus: drafted\nupdated: 2026-10-01\n---\n`);
    fx.write("people/pat-lee/applications/2026-10-01_acme_data-analyst/posting.md", `---\ntype: posting\nperson: pat-lee\ncompany: "Acme"\nrole: "Engineer"\ncaptured: 2026-10-01\n---\n\nLooking for Rust and Go experience.\n`);
    const ranked = await keywordReport(dir, fx.root);
    assert.strictEqual(readDoc(ranked.path).data.resume, "systems", "the best-matching variant is reported");
    assert.deepStrictEqual(ranked.ranking, [{ variant: "systems", matched: 1 }, { variant: "data-analyst", matched: 0 }]);
    assert.match(ranked.body, /Variant ranking[\s\S]*`systems`: 1 matched[\s\S]*`data-analyst`: 0 matched/);
    const chosen = await keywordReport(dir, fx.root, "data-analyst");
    assert.strictEqual(readDoc(chosen.path).data.resume, "data-analyst");
    assert.strictEqual(chosen.ranking, undefined);
    assert.doesNotMatch(chosen.body, /Variant ranking/);
  } finally {
    fx.cleanup();
  }
});


test("a successful final render exposes a relevant omitted fact without rejecting unrelated omissions", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const source = "people/pat-lee/resumes/source/facts.yaml";
    fx.write(source, readFileSync(join(fx.root, source), "utf8").replace("lines: {}", `jobs:
  service:
    title: Service assistant
    bullets:
      - text: Built Rust scheduling tools for the support team.
        sources: [evidence.md#scheduling]
      - text: Coordinated the staff picnic.
lines: {}`));
    const variant = loadVariant("pat-lee", "data-analyst", fx.root);
    const artifact = join(dir, "final.docx");
    await render(loadTheme("classic-blue", fx.root), resolveContent(loadFacts("pat-lee", fx.root), variant), artifact);
    const report = await keywordReport(dir, fx.root, undefined, { artifact });
    assert.ok(report.coverage.some(x => x.id === "jobs.service.bullets.0" && x.state === "confirmed" && !x.present && x.relevant));
    assert.ok(!report.coverage.find(x => x.id === "jobs.service.bullets.1")?.relevant);
    assert.match(report.body, /evidence.md#scheduling/);
    const omitted = await keywordReport(dir, fx.root, undefined, { artifact, omissions: { "jobs.service.bullets.0": "Outside this role's required scope" } });
    assert.match(omitted.body, /Deliberate omission[\s\S]*Outside this role/);
  } finally { fx.cleanup(); }
});

test("keywords inspects an explicit document without inferring a current resume variant", async (t) => {
  const fx = makeFixture();
  const previousRoot = process.env.RESUMES_ROOT;
  try {
    process.env.RESUMES_ROOT = fx.root;
    const dir = seed(fx);
    const record = join(dir, "record.md");
    const originalRecord = readFileSync(record, "utf8");
    const unselectedRecord = originalRecord.replace(/^resume: .*\n/m, "");
    const variantFile = join(fx.root, "people/pat-lee/resumes/source/variants/data-analyst.yaml");
    const originalVariant = readFileSync(variantFile);
    const facts = loadFacts("pat-lee", fx.root);
    const variant = loadVariant("pat-lee", "data-analyst", fx.root);
    const artifact = join(dir, "selected.docx");
    await render(loadTheme("classic-blue", fx.root), resolveContent(facts, {
      ...variant, sections: [{ title: "Systems", labeled: ["systems"] }],
    }), artifact);
    const artifactHash = createHash("sha256").update(readFileSync(artifact)).digest("hex");
    const report = join(dir, "keywords.md");
    const sibling = fx.write("people/pat-lee/applications/2026-10-02_sibling_analyst/keywords.md", "sibling report\n");
    writeFileSync(record, unselectedRecord);
    unlinkSync(variantFile);

    const run = async (file: string, ...args: string[]) => {
      const stdout: string[] = [], stderr: string[] = [];
      const log = t.mock.method(console, "log", (line: string) => { stdout.push(line); });
      const error = t.mock.method(console, "error", (line: string) => { stderr.push(line); });
      try {
        const code = await keywordCommand.run([dir, "--artifact", file, ...args]);
        return { code, stdout, stderr };
      } finally { log.mock.restore(); error.mock.restore(); }
    };

    for (const withCurrentVariant of [false, true]) {
      if (withCurrentVariant) writeFileSync(variantFile, originalVariant);
      assert.deepStrictEqual(await run(artifact), { code: 0, stdout: [`wrote ${report}`], stderr: [] });
      const { data, body } = readDoc(report);
      assert.ok(!Object.hasOwn(data, "resume"));
      assert.strictEqual(data.compared, relative(fx.root, artifact));
      assert.match(body, /Resume variant: not specified/);
      assert.ok(body.includes(`Artifact SHA256: ${artifactHash}`));
      assert.match(body, /## Matched terms[^\n]*\n\n- Rust\b/);
      assert.doesNotMatch(body, /Variant ranking/);
      assert.strictEqual(readFileSync(record, "utf8"), unselectedRecord);
    }

    assert.strictEqual((await run(artifact, "--variant", "data-analyst")).code, 0);
    assert.strictEqual(readDoc(report).data.resume, "data-analyst");
    writeFileSync(record, originalRecord);
    assert.strictEqual((await run(artifact)).code, 0);
    assert.strictEqual(readDoc(report).data.resume, "data-analyst");
    const saved = readFileSync(report);
    const invalid = fx.write(relative(fx.root, join(dir, "notes.txt")), "inert fictional note\n");
    for (const [file, message] of [
      [join(dir, "missing.docx"), "artifact text unavailable; comparison remains unverified"],
      [invalid, "final artifacts must be DOCX or PDF"],
    ]) {
      assert.deepStrictEqual(await run(file), { code: 1, stdout: [], stderr: [`${file}: ${message}`] });
      assert.deepStrictEqual(readFileSync(report), saved);
    }
    assert.strictEqual(readFileSync(record, "utf8"), originalRecord);
    assert.strictEqual(readFileSync(sibling, "utf8"), "sibling report\n");
    assert.strictEqual(createHash("sha256").update(readFileSync(artifact)).digest("hex"), artifactHash);
  } finally {
    if (previousRoot === undefined) delete process.env.RESUMES_ROOT;
    else process.env.RESUMES_ROOT = previousRoot;
    fx.cleanup();
  }
});

test("annotated source keywords count in inventory and preserve their original references", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const source = "people/pat-lee/resumes/source/facts.yaml";
    fx.write(source, readFileSync(join(fx.root, source), "utf8").replace("lines: {}", `jobs:
  service:
    title: Service assistant
    bullets:
      - text: Implemented an internal service in Go.
        confirm: [Needs confirmation]
        sources: [evidence.md#earlier-note]
        confirmed_by: [evidence.md#later-confirmation]
lines: {}`));
    fx.write("people/pat-lee/evidence.md", "# Earlier note\nGo duties unknown.\n# Later confirmation\nThe person explicitly confirmed building the internal Go service on 2026-10-12.\n");
    const facts = loadFacts("pat-lee", fx.root);
    assert.match(factEvidence(facts).map(f => f.text).join("\n"), /Implemented an internal service in Go/);
    const report = await keywordReport(dir, fx.root);
    assert.deepEqual(report.missing, ["go", "rust"]);
    assert.match(report.body, /later-confirmation/);
    assert.match(report.body, /explicitly confirmed building/);
    assert.doesNotMatch(report.body, /awaiting confirmation|unconfirmed/i);
  } finally { fx.cleanup(); }
});

test("keyword comparison uses final tailored bytes and produces a real before-after text diff", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const facts = loadFacts("pat-lee", fx.root);
    const variant = loadVariant("pat-lee", "data-analyst", fx.root);
    const theme = loadTheme("classic-blue", fx.root);
    const baseline = join(dir, "before.docx");
    await render(theme, resolveContent(facts, variant), baseline);
    const spec = { ...variant, output: "final", sections: [{ title: "Systems", labeled: ["systems"] }] };
    fx.write("people/pat-lee/applications/2026-10-01_acme_data-analyst/resume-tailored.yaml", YAML.stringify({ type: "tailored-resume", person: "pat-lee", ...spec }));
    const final = join(dir, "final.docx");
    await render(theme, resolveContent(facts, spec), final);
    const report = await keywordReport(dir, fx.root, undefined, { baseline });
    assert.ok(report.matched.includes("rust"));
    assert.ok(!report.matched.includes("python"), "base variant Python is absent from actual final");
    assert.match(report.compared, /final.docx/);
    assert.ok(report.reviewDiff?.removed.some(x => x.includes("Python")));
    assert.ok(report.reviewDiff?.added.some(x => x.includes("Rust")));
    const output = execFileSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), "keywords", dir, "--artifact", final, "--baseline", baseline], { env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
    assert.match(output, /wrote .*keywords.md/);
    const saved = readDoc(join(dir, "keywords.md")).body;
    assert.match(saved, /Compared:.*final.docx/);
    assert.match(saved, /Actual text review diff[\s\S]*Removed:[\s\S]*Python/);
  } finally { fx.cleanup(); }
});


function reviewPdf(word: "Python" | "Rust"): Buffer {
  const content = `BT /F1 12 Tf 72 720 Td (${word}) Tj ET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((obj, i) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    + offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test("keyword final and baseline fingerprints use their captured DOCX and PDF bytes", async (t) => {
  if (!["/usr/bin/pdftotext", "pdftotext"].some((bin) =>
    spawnSync(bin, ["-v"], { stdio: "ignore", timeout: 2000 }).status === 0)) {
    t.skip("pdftotext is not available");
    return;
  }
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const facts = loadFacts("pat-lee", fx.root);
    const variant = loadVariant("pat-lee", "data-analyst", fx.root);
    const theme = loadTheme("classic-blue", fx.root);
    const docx = join(dir, "source.docx"), pdf = join(dir, "source.pdf"), other = join(dir, "other.docx");
    await render(theme, resolveContent(facts, variant), docx);
    await render(theme, resolveContent(facts, { ...variant, sections: [{ title: "Systems", labeled: ["systems"] }] }), other);
    const docxBytes = readFileSync(docx), pdfBytes = reviewPdf("Rust");
    writeFileSync(pdf, pdfBytes);

    // The byte reader must trust the content handed to it, not current bytes at the nominal name.
    assert.match(await extractDocumentText(docx) ?? "", /Python/);
    assert.match(await extractDocumentText(pdf) ?? "", /Rust/);
    assert.match(await extractDocumentTextFromBytes(docx, readFileSync(other)) ?? "", /Rust/);
    assert.match(await extractDocumentTextFromBytes(pdf, reviewPdf("Python")) ?? "", /Python/);
    const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    for (const [artifact, baseline, finalBytes, baselineBytes, finalWord, baselineWord] of [
      [docx, pdf, docxBytes, pdfBytes, "Python", "Rust"],
      [pdf, docx, pdfBytes, docxBytes, "Rust", "Python"],
    ] as const) {
      const report = await keywordReport(dir, fx.root, undefined, { artifact, baseline });
      assert.ok(report.matched.includes(finalWord.toLowerCase()));
      assert.ok(!report.matched.includes(baselineWord.toLowerCase()));
      assert.ok(report.reviewDiff?.removed.includes(baselineWord)
        || report.reviewDiff?.removed.some((line) => line.includes(baselineWord)));
      assert.ok(report.reviewDiff?.added.some((line) => line.includes(finalWord)));
      assert.ok(report.body.includes(`Artifact SHA256: ${sha(finalBytes)}`));
      assert.ok(report.body.split("\n").find((line) => line.startsWith("Baseline:"))?.includes(`SHA256: ${sha(baselineBytes)}`));
    }
    assert.deepStrictEqual(readFileSync(docx), docxBytes);
    assert.deepStrictEqual(readFileSync(pdf), pdfBytes);
  } finally { fx.cleanup(); }
});

test("keywords refuses facts replaced during document extraction without changing the saved report", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const factsFile = join(fx.root, "people/pat-lee/resumes/source/facts.yaml");
    const artifact = join(dir, "review.docx");
    const variant = loadVariant("pat-lee", "data-analyst", fx.root);
    const original = readFileSync(factsFile);
    await render(loadTheme("classic-blue", fx.root), resolveContent(loadFacts("pat-lee", fx.root), variant), artifact);
    const saved = await keywordReport(dir, fx.root, undefined, { artifact });
    const previous = readFileSync(saved.path);
    assert.match(saved.body, /## Matched terms\n\n- Python/);
    assert.ok(saved.body.includes(`Current facts SHA256: ${createHash("sha256").update(original).digest("hex")}`));

    const replacement = Buffer.from(original.toString("utf8").replaceAll("Python", "Go"));
    const running = keywordReport(dir, fx.root, undefined, { artifact });
    // The DOCX is read synchronously, then decompressed asynchronously.
    writeFileSync(factsFile, replacement);
    await assert.rejects(running, /facts changed during review/);
    assert.deepStrictEqual(readFileSync(saved.path), previous);

    const updated = await keywordReport(dir, fx.root, undefined, { artifact });
    assert.ok(updated.matched.includes("python"), "the artifact still contains Python after the inventory edit");
    assert.ok(updated.missing.includes("go"));
    assert.ok(updated.body.includes(`Current facts SHA256: ${createHash("sha256").update(replacement).digest("hex")}`));
  } finally { fx.cleanup(); }
});

test("keywords refuses a document replaced during inspection and preserves the saved review", async (t) => {
  const fx = makeFixture();
  const previous = process.env.RESUMES_ROOT;
  process.env.RESUMES_ROOT = fx.root;
  const errors: string[] = [];
  const reporter = t.mock.method(console, "error", (message: string) => errors.push(message));
  try {
    const dir = seed(fx);
    const facts = loadFacts("pat-lee", fx.root);
    const variant = loadVariant("pat-lee", "data-analyst", fx.root);
    const theme = loadTheme("classic-blue", fx.root);
    const artifact = join(dir, "review.docx");
    const out = join(dir, "keywords.md");
    const replacement = join(dir, "replacement.docx");
    await render(theme, resolveContent(facts, variant), artifact);
    await render(theme, resolveContent(facts, { ...variant, sections: [{ title: "Systems", labeled: ["systems"] }] }), replacement);
    await keywordReport(dir, fx.root, undefined, { artifact });
    const previousReport = readFileSync(out);
    const replacementBytes = readFileSync(replacement);
    const running = keywordCommand.run([dir, "--artifact", artifact]);
    // The DOCX reader takes its bytes synchronously, then awaits ZIP extraction.
    writeFileSync(artifact, replacementBytes);
    assert.strictEqual(await running, 1);
    assert.match(errors[0], /artifact changed during review; comparison remains unverified/);
    assert.deepStrictEqual(readFileSync(out), previousReport);

    const stable = await keywordReport(dir, fx.root, undefined, { artifact });
    assert.match(stable.body, /## Matched terms\n\n- Rust\b/);
    assert.ok(stable.body.includes(`Artifact SHA256: ${createHash("sha256").update(replacementBytes).digest("hex")}`));
  } finally {
    reporter.mock.restore();
    if (previous === undefined) delete process.env.RESUMES_ROOT;
    else process.env.RESUMES_ROOT = previous;
    fx.cleanup();
  }
});

test("explicit keyword specs use retained bytes without ranking current variants", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const recordPath = join(dir, "record.md");
    const record = readDoc(recordPath).data;
    delete record.resume;
    writeDoc(recordPath, record);
    const variantPath = join(fx.root, "people/pat-lee/resumes/source/variants/data-analyst.yaml");
    const variantBytes = readFileSync(variantPath);
    const variant = loadVariant("pat-lee", "data-analyst", fx.root);
    const facts = loadFacts("pat-lee", fx.root);
    const theme = loadTheme("classic-blue", fx.root);
    const spec = {
      ...variant, variant: "explicit-spec-base", output: "retained",
      sections: [{ title: "Systems", labeled: ["systems"] }],
    };
    const revisionDir = join(dir, "revisions", "selected");
    const yamlFor = (person: string) => YAML.stringify({ ...spec, type: "tailored-resume", person });
    const specPath = fx.write(relative(fx.root, join(revisionDir, "resume-tailored.yaml")), yamlFor("pat-lee"));
    const retained = join(revisionDir, "retained.docx");
    await render(theme, resolveContent(facts, spec), retained);
    const retainedHash = createHash("sha256").update(readFileSync(retained)).digest("hex");
    const explicit = join(dir, "explicit.docx");
    await render(theme, resolveContent(facts, variant), explicit);
    unlinkSync(variantPath);

    for (const withCurrentVariant of [false, true]) {
      if (withCurrentVariant) writeFileSync(variantPath, variantBytes);
      const report = await keywordReport(dir, fx.root, undefined, { spec: specPath });
      const { data, body } = readDoc(report.path);
      assert.equal(report.compared, relative(fx.root, retained));
      assert.ok(report.matched.includes("rust") && !report.matched.includes("python"));
      assert.equal(report.ranking, undefined);
      assert.ok(!Object.hasOwn(data, "resume"));
      assert.match(body, /Resume variant: not specified/);
      assert.ok(body.includes("Artifact SHA256: " + retainedHash));
      assert.doesNotMatch(body, /Variant ranking/);

      const saved = readFileSync(report.path);
      writeFileSync(specPath, yamlFor("fictional-other"));
      for (const artifact of [undefined, explicit]) {
        await assert.rejects(keywordReport(dir, fx.root, undefined, { spec: specPath, artifact }), /expected this person's tailored-resume spec/);
        assert.deepEqual(readFileSync(report.path), saved);
      }
      writeFileSync(specPath, yamlFor("pat-lee"));
    }

    const chosen = await keywordReport(dir, fx.root, "manually-chosen", { spec: specPath, artifact: explicit });
    assert.equal(chosen.compared, relative(fx.root, explicit));
    assert.ok(chosen.matched.includes("python") && !chosen.matched.includes("rust"));
    assert.equal(readDoc(chosen.path).data.resume, "manually-chosen");

    const saved = readFileSync(chosen.path);
    writeDoc(recordPath, { ...record, status: "rejected" });
    unlinkSync(variantPath);
    unlinkSync(retained);
    await assert.rejects(keywordReport(dir, fx.root, undefined, { spec: specPath }), /historical tailored spec has no exact retained artifact/);
    assert.deepEqual(readFileSync(chosen.path), saved);
  } finally { fx.cleanup(); }
});


test("retained historical keywords use the frozen artifact without ranking current variants", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const recordPath = join(dir, "record.md");
    const record = readDoc(recordPath).data;
    delete record.resume;
    const variantFile = join(fx.root, "people/pat-lee/resumes/source/variants/data-analyst.yaml");
    const variantBytes = readFileSync(variantFile);
    const facts = loadFacts("pat-lee", fx.root);
    const spec = {
      ...loadVariant("pat-lee", "data-analyst", fx.root), output: "selected",
      sections: [{ title: "Systems", labeled: ["systems"] }],
    };
    writeFileSync(join(dir, "resume-tailored.yaml"), YAML.stringify({ type: "tailored-resume", person: "pat-lee", ...spec }));
    const prepared = join(dir, "selected.docx");
    await render(loadTheme("classic-blue", fx.root), resolveContent(facts, spec), prepared);
    const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
    const revision = "fixture-source-before-current-variants";
    writeBuildManifest(dir, dir, "pat-lee", { mode: "unknown" }, {
      head: null, revision, facts: YAML.stringify(facts), variant: variantBytes.toString("utf8"), controls: null,
    }, [prepared]);
    const association = freezeSubmissionArtifact(dir, record, prepared);
    const historical = { ...record, status: "rejected", submission_artifact: { ...association, state: "submitted" } };
    writeDoc(recordPath, historical);
    const frozen = readSubmissionArtifact(dir, historical);
    assert.ok(frozen.selected_file);
    assert.ok(association.snapshot);
    const retained = frozen.selected_file;
    const expectedHash = digest(readFileSync(retained));
    unlinkSync(prepared);
    unlinkSync(variantFile);

    for (const withCurrentVariant of [false, true]) {
      if (withCurrentVariant) writeFileSync(variantFile, variantBytes);
      const report = await keywordReport(dir, fx.root);
      assert.equal(report.compared, relative(fx.root, retained));
      assert.deepEqual(report.matched, ["rust"]);
      assert.equal(report.ranking, undefined);
      const { data, body } = readDoc(report.path);
      assert.ok(!Object.hasOwn(data, "resume"));
      assert.match(body, /Resume variant: not specified/);
      assert.match(body, /Artifact identity: unknown \(captured at submit click\)/);
      assert.ok(body.includes(`Artifact SHA256: ${expectedHash}`));
      assert.ok(body.includes(`Sent source revision: ${revision}`));
    }

    writeDoc(recordPath, { ...historical, resume: "recorded-historical-variant" });
    const recorded = await keywordReport(dir, fx.root);
    assert.equal(readDoc(recorded.path).data.resume, "recorded-historical-variant");
    assert.equal(recorded.compared, relative(fx.root, retained));

    const saved = readFileSync(recorded.path);
    const manifestPath = join(dir, association.snapshot);
    // Replace only the synthetic owner marker and update its checksum to reach the owner check.
    const wrongOwner = JSON.stringify({ ...JSON.parse(readFileSync(manifestPath, "utf8")), person: "fictional-other" });
    writeFileSync(manifestPath, wrongOwner);
    writeDoc(recordPath, { ...historical, submission_artifact: { ...historical.submission_artifact, sha256: digest(wrongOwner) } });
    await assert.rejects(keywordReport(dir, fx.root), /snapshot does not match the application owner/);
    assert.deepEqual(readFileSync(recorded.path), saved);
  } finally { fx.cleanup(); }
});


test("unknown historical keywords cannot use a current tailored artifact, even without current variants", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const recordPath = join(dir, "record.md");
    const record = readDoc(recordPath).data;
    delete record.resume;
    writeDoc(recordPath, { ...record, status: "rejected" });
    const variantFile = join(fx.root, "people/pat-lee/resumes/source/variants/data-analyst.yaml");
    const variantBytes = readFileSync(variantFile);
    const variant = loadVariant("pat-lee", "data-analyst", fx.root);
    writeFileSync(join(dir, "resume-tailored.yaml"), YAML.stringify({ type: "tailored-resume", person: "pat-lee", ...variant }));
    await render(loadTheme("classic-blue", fx.root), resolveContent(loadFacts("pat-lee", fx.root), variant), join(dir, `${variant.output}.docx`));
    const report = join(dir, "keywords.md");
    const saved = Buffer.from("Saved report must not be replaced.\n");
    writeFileSync(report, saved);
    unlinkSync(variantFile);
    for (const withCurrentVariant of [false, true]) {
      if (withCurrentVariant) writeFileSync(variantFile, variantBytes);
      await assert.rejects(keywordReport(dir, fx.root), /historical sent artifact unknown: the historical submission has no exact artifact association/);
      assert.deepEqual(readFileSync(report), saved);
    }
    const current = await keywordReport(dir, fx.root, "data-analyst");
    assert.match(current.compared, /current-source projection; final file unverified/);
  } finally { fx.cleanup(); }
});


test("actual review diff detects ordering changes even when every line is retained", async () => {
  const fx = makeFixture();
  try {
    const dir = seed(fx);
    const facts = loadFacts("pat-lee", fx.root), variant = loadVariant("pat-lee", "data-analyst", fx.root);
    const theme = loadTheme("classic-blue", fx.root);
    const baseline = join(dir, "old-order.docx"), artifact = join(dir, "new-order.docx");
    await render(theme, resolveContent(facts, variant), baseline);
    await render(theme, resolveContent(facts, { ...variant, sections: [...variant.sections].reverse() }), artifact);
    const report = await keywordReport(dir, fx.root, undefined, { artifact, baseline });
    assert.ok(report.reviewDiff?.removed.length, "moved text is visible as removed at its old position");
    assert.ok(report.reviewDiff?.added.length, "moved text is visible as added at its new position");
  } finally { fx.cleanup(); }
});
