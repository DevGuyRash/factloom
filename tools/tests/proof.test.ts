import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import appCommand from "../src/commands/app.ts";
import command from "../src/commands/proof.ts";
import { readDoc, stringify } from "../src/lib/frontmatter.ts";
import { makeFixture, verifyFixtureApplication } from "./helpers/fixture.ts";

function withFixture(files: Record<string, string>, fn: (fx: ReturnType<typeof makeFixture>) => Promise<void> | void) {
  return async () => {
    const fx = makeFixture(files);
    const prev = process.env.RESUMES_ROOT;
    process.env.RESUMES_ROOT = fx.root;
    try {
      await fn(fx);
    } finally {
      if (prev === undefined) delete process.env.RESUMES_ROOT;
      else process.env.RESUMES_ROOT = prev;
      fx.cleanup();
    }
  };
}

test(
  "proof copies the confirmation file into the application directory and records it",
  withFixture({}, async (fx) => {
    await appCommand.run(["new", "--company", "Acme", "--role", "Engineer", "--person", "pat-lee"]);
    const dir = `${fx.root}/people/pat-lee/applications`;
    const appDir = `${dir}/${readdirSync(dir)[0]}`;
    const proofFile = join(fx.root, "confirmation-source.txt");
    writeFileSync(proofFile, "Confirmation #12345");

    const code = await command.run([appDir, proofFile, "--person", "pat-lee"]);
    assert.equal(code, 0);
    const { data } = readDoc(`${appDir}/record.md`);
    assert.equal(data.confirmation, "confirmation.txt");
    assert.equal(data.proof, "confirmation.txt");
    assert.equal(readFileSync(join(appDir, "confirmation.txt"), "utf8"), "Confirmation #12345");
  }),
);

test(
  "proof requires an exact application path before replacing a local confirmation",
  withFixture({}, (fx) => {
    const name = "2025-07-15_fictional-proof_analyst";
    const app = `people/pat-lee/applications/${name}`;
    const fields = { type: "application", person: "pat-lee", company: "Fictional Proof", role: "Analyst", status: "drafted", updated: "2025-07-15" };
    const record = fx.write(`${app}/record.md`, stringify(fields, "# Fictional record\n"));
    const dest = fx.write(`${app}/confirmation.txt`, "Existing fictional proof bytes.");
    const source = fx.write("input.txt", "Different fictional proof bytes.");
    const before = [record, dest, source].map((file) => readFileSync(file));
    const other = `people/jordan-rivera/applications/${name}`;
    fx.write(`${other}/record.md`, stringify({ ...fields, person: "jordan-rivera" }, "# Other fictional record\n"));

    for (const ref of [`archive/${name}`, join(fx.root, other), "archive/fictional-proof"]) {
      assert.throws(() => command.run([ref, source, "--person", "pat-lee"]), /no applications match/);
      assert.deepEqual([record, dest, source].map((file) => readFileSync(file)), before);
      assert.equal(existsSync(join(fx.root, other, "confirmation.txt")), false);
    }

    for (const ref of [`./${app}/`, name, "fictional-proof"]) {
      writeFileSync(source, ref);
      assert.equal(command.run([ref, source, "--person", "pat-lee"]), 0);
      assert.equal(readFileSync(dest, "utf8"), ref);
      assert.equal(readDoc(record).data.proof, "confirmation.txt");
    }
  }),
);

test(
  "proof refuses conflicting typed records before replacing a local confirmation",
  withFixture({}, (fx) => {
    const app = "people/pat-lee/applications/2025-07-15_fictional-proof_analyst";
    const fields = { type: "application", person: "pat-lee", company: "Fictional Proof", role: "Analyst", status: "drafted", updated: "2025-07-15" };
    const canonical = fx.write(`${app}/record.md`, stringify(fields, "# Canonical fictional record\n"));
    const older = fx.write(`${app}/old-copy.md`, stringify(fields, "# Old fictional record\n"));
    const dest = fx.write(`${app}/confirmation.txt`, "Existing fictional proof bytes.");
    const source = fx.write("input.txt", "Different fictional proof bytes.");
    const files = [canonical, older, dest, source];
    const before = files.map((file) => readFileSync(file));

    assert.throws(() => command.run([join(fx.root, app), source, "--person", "pat-lee"]), (error: unknown) =>
      error instanceof Error && /multiple application records/.test(error.message)
      && [canonical, older].every((file) => error.message.includes(JSON.stringify(relative(fx.root, file)))));
    assert.deepEqual(files.map((file) => readFileSync(file)), before);
  }),
);

test(
  "proof leaves no local confirmation when the selected record is unreadable",
  withFixture({}, (fx) => {
    const app = "people/pat-lee/applications/2025-07-15_fictional-proof_analyst";
    const malformed = "---\ntype: application\ncompany: [\n---\n";
    const record = fx.write(`${app}/record.md`, malformed);
    const source = fx.write("input.txt", "Fictional proof bytes.");

    assert.throws(() => command.run([join(fx.root, app), source, "--person", "pat-lee"]), /invalid application frontmatter/);
    assert.equal(existsSync(join(fx.root, app, "confirmation.txt")), false);
    assert.equal(readFileSync(record, "utf8"), malformed);
    assert.equal(readFileSync(source, "utf8"), "Fictional proof bytes.");
  }),
);

test(
  "proof keeps a confirmation number recorded at submit and records the file beside it",
  withFixture({}, async (fx) => {
    await appCommand.run(["new", "--company", "Acme", "--role", "Engineer", "--person", "pat-lee"]);
    const dir = `${fx.root}/people/pat-lee/applications`;
    const appDir = `${dir}/${readdirSync(dir)[0]}`;
    verifyFixtureApplication(fx.root, appDir);
    await appCommand.run(["submit", appDir, "--confirmation", "Application #A-778", "--person", "pat-lee"]);
    const shot = join(fx.root, "page.png");
    writeFileSync(shot, "png");
    assert.equal(await command.run([appDir, shot, "--person", "pat-lee"]), 0);
    const { data } = readDoc(`${appDir}/record.md`);
    assert.equal(data.confirmation, "Application #A-778");
    assert.equal(data.proof, "confirmation.png");
  }),
);
