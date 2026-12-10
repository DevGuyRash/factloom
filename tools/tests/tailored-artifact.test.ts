import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import YAML from "yaml";
import appCommand from "../src/commands/app.ts";
import { rebuildTailored, tailorApplication } from "../src/commands/tailor.ts";
import { readDoc, writeDoc } from "../src/lib/frontmatter.ts";
import { extractDocumentText } from "../src/lib/pii.ts";
import { lockArtifact } from "../src/lib/tailored-artifact.ts";
import { makeFixture, verifyFixtureApplication, answerEssentials } from "./helpers/fixture.ts";

function seed() {
  const fx = makeFixture();
  answerEssentials(fx.root);
  const person = "people/pat-lee";
  const facts = `${person}/resumes/source/facts.yaml`;
  fx.write(facts, `person: pat-lee
name: Pat Lee
contact: [{ text: pat@example.com }]
skills: {}
jobs: {}
projects:
  widget:
    title: Fictional Widgets
    bullets: [{ text: Built a Python pipeline for a fictional demonstration. }]
lines: {}
`);
  fx.write(`${person}/resumes/source/variants/general.yaml`, `variant: general
theme: classic-blue
headline: Fictional engineer
output: Pat_Lee_Resume
sections:
  - title: Projects
    entries: [{ project: widget }]
`);
  const app = `${person}/applications/2026-10-01_example_python`;
  fx.write(`${app}/record.md`, `---
type: application
person: pat-lee
company: Example
role: Python
status: drafted
updated: 2026-10-01
resume: general
---
`);
  fx.write(`${app}/posting.md`, `---
type: posting
person: pat-lee
company: Example
role: Python
captured: 2026-10-01
---
Python work for this fictional fixture.
`);
  verifyFixtureApplication(fx.root, app);
  return { ...fx, dir: join(fx.root, app), facts: join(fx.root, facts) };
}

function withRoot<T>(root: string, fn: () => T): T {
  const before = process.env.RESUMES_ROOT;
  process.env.RESUMES_ROOT = root;
  try { return fn(); } finally {
    if (before === undefined) delete process.env.RESUMES_ROOT;
    else process.env.RESUMES_ROOT = before;
  }
}

test("tailor and --spec refuse all sent or pending-click overwrites before touching historical bytes", async () => {
  for (const fields of [{ status: "submitted", applied: "2026-10-01" }, { status: "rejected" }, { status: "withdrawn" }, { status: "drafted", events: [{ kind: "submitted" }] }, { submit_clicked: "2026-10-01T12:00:00Z" }]) {
    const fx = seed();
    try {
      const built = await tailorApplication(fx.dir, {}, fx.root);
      const before = new Map([built.specPath, ...built.files].map((p) => [p, readFileSync(p)]));
      const rec = readDoc(join(fx.dir, "record.md"));
      writeDoc(join(fx.dir, "record.md"), { ...rec.data, ...fields }, rec.body);
      writeFileSync(fx.facts, readFileSync(fx.facts, "utf8").replace("Built a Python", "Changed a Python"));
      await assert.rejects(tailorApplication(fx.dir, {}, fx.root), /sent|submission|submit click/i);
      await assert.rejects(rebuildTailored(fx.dir, {}, fx.root), /sent|submission|submit click/i);
      for (const [path, bytes] of before) assert.deepEqual(readFileSync(path), bytes);
    } finally { fx.cleanup(); }
  }
});

test("explicit revision builds separately, never overwrites sent files or changes their application association", async () => {
  const fx = seed();
  try {
    const built = await tailorApplication(fx.dir, {}, fx.root);
    const oldSpec = readFileSync(built.specPath);
    const oldDocx = readFileSync(built.files.find((p) => p.endsWith(".docx"))!);
    const recordPath = join(fx.dir, "record.md");
    const rec = readDoc(recordPath);
    writeDoc(recordPath, { ...rec.data, status: "submitted", applied: "2026-10-01" }, rec.body);
    const record = readFileSync(recordPath);
    const revised = await tailorApplication(fx.dir, { revision: "follow-up-1" }, fx.root);
    assert.equal(revised.specPath, join(fx.dir, "revisions/follow-up-1/resume-tailored.yaml"));
    assert.ok(revised.files.every((p) => p.startsWith(join(fx.dir, "revisions/follow-up-1/"))));
    assert.deepEqual(readFileSync(built.specPath), oldSpec);
    assert.deepEqual(readFileSync(built.files.find((p) => p.endsWith(".docx"))!), oldDocx);
    assert.deepEqual(readFileSync(recordPath), record);
    await assert.rejects(tailorApplication(fx.dir, { revision: "follow-up-1" }, fx.root), /exists|revision/i);
    await assert.rejects(tailorApplication(fx.dir, { revision: "../outside" }, fx.root), /revision/i);
  } finally { fx.cleanup(); }
});

test("tailor --spec rejects owner mismatch and output traversal before writing", async () => {
  const fx = seed();
  try {
    const built = await tailorApplication(fx.dir, {}, fx.root);
    const spec = YAML.parse(readFileSync(built.specPath, "utf8"));
    writeFileSync(built.specPath, YAML.stringify({ ...spec, person: "someone-else" }));
    await assert.rejects(rebuildTailored(fx.dir, {}, fx.root), /owner|person/i);
    writeFileSync(built.specPath, YAML.stringify({ ...spec, output: "../escape" }));
    await assert.rejects(rebuildTailored(fx.dir, {}, fx.root), /output|basename/i);
    assert.equal(existsSync(join(fx.dir, "../escape.docx")), false);
  } finally { fx.cleanup(); }
});

test("submission freezes exact existing tailored bytes and original source, then associates that snapshot with confirmation", async () => {
  const fx = seed();
  try {
    const originalFacts = readFileSync(fx.facts, "utf8");
    const built = await tailorApplication(fx.dir, {}, fx.root);
    const docx = built.files.find((p) => p.endsWith(".docx"))!;
    const bytes = readFileSync(docx);
    writeFileSync(fx.facts, originalFacts.replace("Built a Python", "Later mutable Python"));
    assert.equal(withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--artifact", docx, "--person", "pat-lee"])), 0);
    const clicked = readDoc(join(fx.dir, "record.md")).data;
    const association = clicked.submission_artifact as { snapshot: string; state: string };
    assert.equal(association?.state, "pending");
    const manifestPath = join(fx.dir, association.snapshot);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.equal(manifest.person, "pat-lee");
    assert.equal(manifest.identity.mode, "genuine_career");
    assert.equal(manifest.selected_file, "Pat_Lee_Resume_example.docx");
    assert.deepEqual(readFileSync(join(manifestPath, "..", "files", "Pat_Lee_Resume_example.docx")), bytes);
    assert.equal(manifest.source.facts, originalFacts);
    assert.equal(withRoot(fx.root, () => appCommand.run(["submit", fx.dir, "--confirmation", "Fictional receipt", "--person", "pat-lee"])), 0);
    const submitted = readDoc(join(fx.dir, "record.md")).data.submission_artifact as typeof association;
    assert.equal(submitted.snapshot, association.snapshot);
    assert.equal(submitted.state, "submitted");
    assert.deepEqual(readFileSync(docx), bytes);
  } finally { fx.cleanup(); }
});

test("recording an old submission without a click snapshot preserves unknown artifact history", () => {
  const fx = seed();
  try {
    assert.equal(withRoot(fx.root, () => appCommand.run(["submit", fx.dir, "--on", "2024-01-01", "--person", "pat-lee"])), 0);
    const association = readDoc(join(fx.dir, "record.md")).data.submission_artifact as { state: string; snapshot: null };
    assert.equal(association?.state, "unknown");
    assert.equal(association.snapshot, null);
    assert.equal(existsSync(join(fx.dir, "sent-artifacts")), false);
  } finally { fx.cleanup(); }
});

test("synthetic identity survives evidence-only controls and cannot be submitted through a genuine application or relabeled", async () => {
  const fx = seed();
  try {
    writeFileSync(fx.facts, `mode: synthetic_research\nbatch_id: demo-batch\n${readFileSync(fx.facts, "utf8")}`);
    fx.write("people/pat-lee/resumes/source/research-controls.yaml", "mode: synthetic_research\nbatch_id: demo-batch\nevidence_only: true\n");
    const built = await tailorApplication(fx.dir, {}, fx.root);
    const spec = YAML.parse(readFileSync(built.specPath, "utf8"));
    assert.equal(spec.mode, "synthetic_research");
    assert.equal(spec.batch_id, "demo-batch");
    const recordPath = join(fx.dir, "record.md");
    const original = readFileSync(recordPath);
    assert.throws(() => withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--artifact", built.files[0], "--person", "pat-lee"])), /research_batch|synthetic/i);
    assert.throws(() => withRoot(fx.root, () => appCommand.run(["submit", fx.dir, "--person", "pat-lee"])), /research_batch|synthetic/i);
    assert.deepEqual(readFileSync(recordPath), original);
    assert.equal(existsSync(join(fx.dir, "sent-artifacts")), false);
    const rec = readDoc(recordPath);
    writeDoc(recordPath, { ...rec.data, url: "https://example.test/test-route", research_batch: "demo-batch", research_scope: {
      authorized: true, company_authorized: true, companies: ["Example"], routes: ["https://example.test/test-route"], actions: ["submit"], stopping_condition: "One fictional authorized test attempt",
    } }, rec.body);
    verifyFixtureApplication(fx.root, fx.dir);
    assert.equal(withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--artifact", built.files[0], "--person", "pat-lee"])), 0);
    assert.equal(withRoot(fx.root, () => appCommand.run(["submit", fx.dir, "--person", "pat-lee"])), 0);
  } finally { fx.cleanup(); }
});

test("synthetic and genuine source identity conflicts fail before writing any tailored file", async () => {
  const fx = seed();
  try {
    writeFileSync(fx.facts, `mode: synthetic_research\nbatch_id: demo-batch\n${readFileSync(fx.facts, "utf8")}`);
    fx.write("people/pat-lee/resumes/source/research-controls.yaml", "mode: genuine_career\n");
    await assert.rejects(tailorApplication(fx.dir, {}, fx.root), /conflicting artifact modes/);
    assert.equal(existsSync(join(fx.dir, "resume-tailored.yaml")), false);
  } finally { fx.cleanup(); }
});

test("frozen evidence retains original source revision after current facts change and detects snapshot tampering", async () => {
  const fx = seed();
  try {
    const { readSubmissionArtifact } = await import("../src/lib/tailored-artifact.ts");
    const built = await tailorApplication(fx.dir, {}, fx.root);
    withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--artifact", built.files[0], "--person", "pat-lee"]));
    const record = readDoc(join(fx.dir, "record.md")).data;
    writeFileSync(fx.facts, readFileSync(fx.facts, "utf8").replace("Built a Python", "Changed a Python"));
    const frozen = readSubmissionArtifact(fx.dir, record);
    assert.match(frozen.source_revision!, /^sha256:[a-f0-9]{64}$/);
    const association = record.submission_artifact as { snapshot: string };
    const oldSpec = join(fx.dir, association.snapshot, "..", "resume-tailored.yaml");
    writeFileSync(oldSpec, readFileSync(oldSpec, "utf8") + "\n# changed after freeze\n");
    assert.throws(() => readSubmissionArtifact(fx.dir, record), /integrity mismatch/);
  } finally { fx.cleanup(); }
});

test("legacy tailored bytes with synthetic controls require research scope without inventing original source provenance", async () => {
  const fx = seed();
  try {
    const built = await tailorApplication(fx.dir, {}, fx.root);
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(fx.dir, "tailored-artifact.json"));
    const spec = YAML.parse(readFileSync(built.specPath, "utf8"));
    delete spec.mode;
    writeFileSync(built.specPath, YAML.stringify(spec));
    fx.write("people/pat-lee/resumes/source/research-controls.yaml", "mode: synthetic_research\nbatch_id: legacy-demo\n");
    assert.throws(() => withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--artifact", built.files[0], "--person", "pat-lee"])), /research_batch|synthetic/i);
    assert.equal(existsSync(join(fx.dir, "sent-artifacts")), false);
  } finally { fx.cleanup(); }
});


/** Runs `app submitting` for the fixture application and returns its exit code with what it printed. */
function submitting(fx: ReturnType<typeof seed>, ...flags: string[]) {
  const lines: string[] = [];
  const [log, error] = [console.log, console.error];
  console.log = console.error = (...m: unknown[]) => { lines.push(m.join(" ")); };
  try {
    const code = withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", ...flags, "--person", "pat-lee"]));
    return { code, text: lines.join("\n") };
  } finally { [console.log, console.error] = [log, error]; }
}

test("prepared files alone never count as sent: the click says which one is uploaded, or that the site sends its own", async () => {
  const fx = seed();
  try {
    const { readSubmissionArtifact } = await import("../src/lib/tailored-artifact.ts");
    const built = await tailorApplication(fx.dir, {}, fx.root);
    const docx = built.files.find((p) => p.endsWith(".docx"))!;
    const path = join(fx.dir, "record.md");
    const before = readFileSync(path);
    const silent = submitting(fx);
    assert.equal(silent.code, 1);
    assert.match(silent.text, /which resume goes out is not said: pass --artifact .*Pat_Lee_Resume_example\.docx.*--saved-resume/);
    assert.throws(() => submitting(fx, "--artifact", docx, "--saved-resume", "Resume.pdf"), /give the one that is true/);
    assert.throws(() => submitting(fx, "--no-tailor", "quick apply", "--saved-resume", "Resume.pdf"), /give the one that is true/);
    assert.throws(() => submitting(fx, "--saved-resume", ""), /--saved-resume needs/);
    assert.deepEqual(readFileSync(path), before);

    assert.equal(submitting(fx, "--saved-resume", "Pat_Lee_Resume.pdf, October 30").code, 0);
    const clicked = readDoc(path).data;
    const sent = readSubmissionArtifact(fx.dir, clicked);
    assert.deepEqual([sent.state, sent.files, sent.selected_file], ["unknown", [], null]);
    assert.match(sent.reason!, /^the site sends the resume saved with it \(Pat_Lee_Resume\.pdf, October 30\); its exact bytes are not recorded$/);
    assert.equal(existsSync(join(fx.dir, "sent-artifacts")), false, "nothing is kept as if it had been sent");
    assert.equal(withRoot(fx.root, () => appCommand.run(["submit", fx.dir, "--person", "pat-lee"])), 0);
    assert.equal((readDoc(path).data.submission_artifact as { state: string }).state, "unknown");
  } finally { fx.cleanup(); }
});

test("a click that sent nothing does not decide what the next one sends", async () => {
  const fx = seed();
  try {
    const { readSubmissionArtifact } = await import("../src/lib/tailored-artifact.ts");
    const built = await tailorApplication(fx.dir, {}, fx.root);
    const [docx, notSent] = [built.files.find((p) => p.endsWith(".docx"))!, ["--not-sent", "the form was still open, unsent"]];
    const recorded = () => readDoc(join(fx.dir, "record.md")).data;
    submitting(fx, "--artifact", docx);
    const first = recorded().submission_artifact;
    assert.equal(submitting(fx, "--artifact", docx).code, 1, "not again until the first click is looked up");
    assert.equal(submitting(fx, ...notSent, "--saved-resume", "name unknown").code, 0);
    assert.equal(readSubmissionArtifact(fx.dir, recorded()).state, "unknown");
    assert.match(String(recorded().untailored_reason), /name unknown/);
    const unsaid = submitting(fx, ...notSent);
    assert.equal(unsaid.code, 1, "what the earlier click said does not answer for this one");
    assert.match(unsaid.text, /which resume goes out is not said/);
    assert.equal(submitting(fx, ...notSent, "--artifact", docx).code, 0);
    assert.deepEqual(recorded().submission_artifact, first, "the same file chosen again is the same snapshot");
    assert.equal(recorded().untailored_reason, undefined);

    // One of the two went out and nobody can tell which: both are kept, neither is named.
    assert.equal(submitting(fx, ...notSent, "--artifact", "unknown").code, 0);
    const either = readSubmissionArtifact(fx.dir, recorded());
    assert.deepEqual([either.state, either.files.length, either.selected_file], ["pending", built.files.length, null]);

    // A revision made after that click is an upload of its own, kept with its own bytes.
    const revised = await tailorApplication(fx.dir, { revision: "v2" }, fx.root);
    const v2 = revised.files.find((p) => p.endsWith(".docx"))!;
    assert.match(v2, /revisions\/v2\//);
    assert.equal(submitting(fx, ...notSent, "--artifact", v2).code, 0);
    const sent = readSubmissionArtifact(fx.dir, recorded());
    assert.ok(sent.selected_file);
    assert.deepEqual(readFileSync(sent.selected_file!), readFileSync(v2));
  } finally { fx.cleanup(); }
});

test("tailor rejects dangling output symlinks rather than creating a document outside the application", { skip: process.platform === "win32" }, async () => {
  const fx = seed();
  try {
    const { symlinkSync } = await import("node:fs");
    const target = join(fx.root, "outside-application.docx");
    symlinkSync(target, join(fx.dir, "Pat_Lee_Resume_example.docx"));
    await assert.rejects(tailorApplication(fx.dir, {}, fx.root), /symlink/);
    assert.equal(existsSync(target), false);
  } finally { fx.cleanup(); }
});

test("a pending upload selection cannot be repeated using foreign bytes with the same basename", async () => {
  const fx = seed();
  try {
    const built = await tailorApplication(fx.dir, {}, fx.root);
    const docx = built.files.find((p) => p.endsWith(".docx"))!;
    withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--artifact", docx, "--person", "pat-lee"]));
    const foreign = fx.write("Pat_Lee_Resume_example.docx", "not the selected bytes");
    assert.throws(() => withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--not-sent", "the form was still open, unsent", "--artifact", foreign, "--person", "pat-lee"])), /owner|inside|selected|artifact/i);
  } finally { fx.cleanup(); }
});

test("changing only captured source metadata fails immutable snapshot verification", async () => {
  const fx = seed();
  try {
    const { readSubmissionArtifact } = await import("../src/lib/tailored-artifact.ts");
    const built = await tailorApplication(fx.dir, {}, fx.root);
    withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--artifact", built.files[0], "--person", "pat-lee"]));
    const record = readDoc(join(fx.dir, "record.md")).data;
    const a = record.submission_artifact as { snapshot: string };
    const path = join(fx.dir, a.snapshot);
    const m = JSON.parse(readFileSync(path, "utf8"));
    m.source.facts += "\n# changed after freeze\n";
    writeFileSync(path, JSON.stringify(m));
    assert.throws(() => readSubmissionArtifact(fx.dir, record), /integrity|digest/i);
  } finally { fx.cleanup(); }
});

test("known unconfirmed previews cannot be marked as uploads or recorded as submissions", async () => {
  const fx = seed();
  try {
    const facts = YAML.parse(readFileSync(fx.facts, "utf8"));
    facts.projects.widget.bullets[0].confirm = ["Python pipeline"];
    writeFileSync(fx.facts, YAML.stringify(facts));
    const built = await tailorApplication(fx.dir, { allowUnconfirmed: true }, fx.root);
    assert.throws(() => withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-letter", "the fixture form has no place for a letter", "--artifact", built.files[0], "--person", "pat-lee"])), /preview|unconfirmed/i);
    assert.throws(() => withRoot(fx.root, () => appCommand.run(["submit", fx.dir, "--person", "pat-lee"])), /preview|unconfirmed/i);
    assert.equal(readDoc(join(fx.dir, "record.md")).data.status, "drafted");
  } finally { fx.cleanup(); }
});

test("unknown-byte synthetic history retains its restriction when submission scope is revoked", () => {
  const fx = seed();
  try {
    fx.write("people/pat-lee/resumes/source/research-controls.yaml", "mode: synthetic_research\nbatch_id: no-file-test\n");
    const path = join(fx.dir, "record.md");
    const rec = readDoc(path);
    writeDoc(path, { ...rec.data, url: "https://example.test/research", research_batch: "no-file-test", research_scope: {
      authorized: true, company_authorized: true, companies: ["Example"], routes: ["https://example.test/research"], actions: ["submit"], stopping_condition: "One fictional test",
    } }, rec.body);
    verifyFixtureApplication(fx.root, fx.dir);
    withRoot(fx.root, () => appCommand.run(["submitting", fx.dir, "--no-tailor", "the fixture keeps no tailored files", "--no-letter", "the fixture form has no place for a letter", "--person", "pat-lee"]));
    const clicked = readDoc(path);
    assert.equal((clicked.data.submission_artifact as {state: string}).state, "unknown");
    writeDoc(path, { ...clicked.data, research_scope: { ...(clicked.data.research_scope as object), authorized: false } }, clicked.body);
    assert.throws(() => withRoot(fx.root, () => appCommand.run(["submit", fx.dir, "--person", "pat-lee"])), /synthetic|research/i);
  } finally { fx.cleanup(); }
});


test("an existing unsent revision can be edited and rebuilt without touching sent root files", async () => {
  const fx = seed();
  try {
    const original = await tailorApplication(fx.dir, {}, fx.root);
    const originalBytes = new Map([original.specPath, ...original.files].map(p => [p, readFileSync(p)]));
    const recordPath = join(fx.dir, "record.md"), record = readDoc(recordPath);
    writeDoc(recordPath, { ...record.data, status: "rejected", applied: "2026-10-01" }, record.body);
    const revision = await tailorApplication(fx.dir, { revision: "follow-up" }, fx.root);
    const spec = YAML.parse(readFileSync(revision.specPath, "utf8"));
    spec.sections[0].entries[0].bullets = [];
    writeFileSync(revision.specPath, YAML.stringify(spec));
    const rebuilt = await rebuildTailored(fx.dir, { revision: "follow-up" }, fx.root);
    assert.equal(rebuilt.specPath, revision.specPath);
    const text = await extractDocumentText(rebuilt.files.find(p => p.endsWith(".docx"))!);
    assert.ok(text !== null);
    assert.doesNotMatch(text, /Built a Python pipeline/);
    for (const [path, bytes] of originalBytes) assert.deepEqual(readFileSync(path), bytes);
  } finally { fx.cleanup(); }
});

// A failed owner is a human recovery decision, never permission for a contender to take over.
test("artifact lock: a killed native holder leaves identifiable evidence and contenders stay out", {
  skip: process.platform === "win32", // Test an actual POSIX SIGKILL, not a simulated stale PID.
}, async () => {
  const fx = makeFixture();
  const lock = join(fx.root, ".tailored-artifact.lock"), marker = join(lock, "owner.local.json");
  const source = new URL("../src/lib/tailored-artifact.ts", import.meta.url);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { lockArtifact } from ${JSON.stringify(source.href)};
    lockArtifact(process.argv[1]);
    process.once("disconnect", () => process.exit(0));
    process.send("acquired");
  `, fx.root], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const stopped = once(child, "exit");
  try {
    const [ready] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(15_000) }),
      stopped.then(([code, signal]) => { throw new Error(`lock fixture exited before acquisition: ${code ?? signal}`); }),
    ]);
    assert.equal(ready, "acquired");
    const before = readFileSync(marker);
    const owner = JSON.parse(before.toString());
    assert.equal(owner.host, hostname());
    assert.equal(owner.pid, child.pid);
    assert.equal(new Date(owner.started).toISOString(), owner.started);
    const contend = () => assert.throws(() => lockArtifact(relative(process.cwd(), fx.root)), (err: Error) => {
      assert.ok(err.message.includes(marker), "show where to inspect the owner, even for a relative input");
      assert.match(err.message, /host/i);
      assert.match(err.message, /pid|process/i);
      return true;
    });
    contend();
    assert.deepEqual(readFileSync(marker), before, "a live owner was not displaced");

    assert.ok(child.kill("SIGKILL"));
    assert.deepEqual(await stopped, [null, "SIGKILL"]);
    contend();
    assert.deepEqual(readFileSync(marker), before, "the actual owner's identity survives its process");
    // This test owns this temp dir and has observed that exact child exit. Model manual recovery only here.
    unlinkSync(marker);
    rmdirSync(lock);
    lockArtifact(fx.root)();
    assert.equal(existsSync(lock), false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    try { await stopped; } finally { fx.cleanup(); }
  }
});

test("artifact lock: legacy empty and corrupted owner records stay busy and unchanged", () => {
  const fx = makeFixture();
  const lock = join(fx.root, ".tailored-artifact.lock"), marker = join(lock, "owner.local.json");
  try {
    mkdirSync(lock);
    for (const contents of [null, "{invalid OWNER_TEST_PAYLOAD"]) {
      if (contents !== null) writeFileSync(marker, contents);
      assert.throws(() => lockArtifact(fx.root), (err: Error) => {
        assert.ok(err.message.includes(lock), "identify this exact lock, even when its owner cannot be read");
        assert.doesNotMatch(err.message, /OWNER_TEST_PAYLOAD/);
        return true;
      });
      assert.deepEqual(readdirSync(lock), contents === null ? [] : ["owner.local.json"]);
      if (contents !== null) assert.equal(readFileSync(marker, "utf8"), contents);
    }
  } finally { fx.cleanup(); }
});

test("artifact lock: a failed rebuild and a successful local render both release the lock", async () => {
  const fx = seed();
  const lock = join(fx.dir, ".tailored-artifact.lock");
  try {
    await assert.rejects(rebuildTailored(fx.dir, {}, fx.root), /no resume-tailored\.yaml/i);
    assert.equal(existsSync(lock), false);
    // The renderer is asynchronous. A second call in the same process cannot enter during that await.
    const [rendered, overlapping] = await Promise.allSettled([
      tailorApplication(fx.dir, {}, fx.root),
      rebuildTailored(fx.dir, {}, fx.root),
    ]);
    if (rendered.status === "rejected") throw rendered.reason;
    assert.equal(overlapping.status, "rejected");
    assert.match(overlapping.reason.message, /tailored.artifact/i);
    assert.ok(existsSync(rendered.value.specPath));
    assert.equal(existsSync(lock), false);
  } finally { fx.cleanup(); }
});

test("artifact lock: release does not recursively remove unexpected contents", () => {
  const fx = makeFixture();
  const lock = join(fx.root, ".tailored-artifact.lock"), unexpected = join(lock, "preserve-me.txt");
  try {
    const release = lockArtifact(fx.root);
    writeFileSync(unexpected, "fixture content not owned by the lock");
    assert.throws(release);
    assert.equal(readFileSync(unexpected, "utf8"), "fixture content not owned by the lock");
    assert.throws(() => lockArtifact(fx.root), /tailored.artifact/i);
  } finally { fx.cleanup(); }
});

test("artifact lock: a failed local render reports its work error before a simultaneous release failure", async () => {
  const fx = seed();
  const lock = join(fx.dir, ".tailored-artifact.lock"), unexpected = join(lock, "preserve-me.txt");
  const manifest = join(fx.dir, "tailored-artifact.json");
  try {
    // The renderer writes this file after its first await. The directory makes that write fail.
    mkdirSync(manifest);
    const rendering = tailorApplication(fx.dir, {}, fx.root);
    writeFileSync(unexpected, "unrelated fixture bytes"); // Also prevent nonrecursive release.
    await assert.rejects(rendering, (err: Error) => {
      assert.ok(err instanceof AggregateError, `expected both render and release errors, got: ${err.message}`);
      const [work, cleanup] = err.errors;
      assert.ok(work instanceof Error && work.message.includes(manifest), "keep the original manifest failure");
      assert.ok(cleanup instanceof Error && cleanup.message.includes(lock), "identify the lock that remains");
      assert.ok(err.message.includes(work.message) && err.message.includes(cleanup.message));
      assert.ok(err.message.indexOf(work.message) < err.message.indexOf(cleanup.message), "lead with what failed to render");
      return true;
    });
    assert.equal(readFileSync(unexpected, "utf8"), "unrelated fixture bytes");
  } finally { fx.cleanup(); }
});
