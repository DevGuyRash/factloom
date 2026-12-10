// Close to production: real CLI and real PDF where available; controlled reader outcomes below.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

const NAME = "Active Resume.pdf";
const ACTIVE = "people/pat-lee/resumes/active/data";
const DEMO = join(REAL_ROOT, "examples/demo/people/jordan-rivera/resumes/active/data-analyst/Jordan_Rivera_Resume.pdf");
const GUIDE = "---\ntype: resume-guide\nperson: pat-lee\nstatus: ready\nuse_for: [Data roles]\n---\n";
const NO_READER = /no (?:PDF |working )*(?:text )?(?:extractor|reader)|pdftotext[^\n]*(?:not available|not found)/i;
const RAW_READER_ERROR = "fixture extractor read failure";

const PRELOAD = String.raw`
const fs = require("node:fs");
const child = require("node:child_process");
const original = { existsSync: fs.existsSync, execFileSync: child.execFileSync, spawnSync: child.spawnSync };
const dist = "/usr/bin/pdftotext";
const caseName = process.env.PDF_CLI_TEST_CASE;
fs.existsSync = (file) => file === dist ? true : original.existsSync(file);
function result(bin) {
  if (typeof bin !== "string" || !/(?:^|[\\/])pdftotext(?:\.exe)?$/i.test(bin)) return null;
  fs.appendFileSync(process.env.PDF_CLI_TEST_LOG, (bin === dist ? "distro" : "path") + "\n");
  if (caseName === "unavailable" || (caseName === "reject-then-unavailable" && bin !== dist)) {
    return {error: Object.assign(new Error("fixture binary missing"), {code: "ENOENT"})};
  }
  if (caseName === "reject" || caseName === "reject-then-unavailable" || (caseName === "fallback" && bin === dist)) {
    return {status: 1, stdout: "", stderr: "fixture extractor read failure"};
  }
  return {status: 0, stdout: caseName === "empty" ? "" : caseName === "whitespace" ? " \t\f" : "Readable fixture text\n"};
}
child.execFileSync = function(bin, ...args) {
  const r = result(bin);
  if (!r) return original.execFileSync(bin, ...args);
  if (r.error) throw r.error;
  if (r.status) throw Object.assign(new Error("fixture extractor read failure"), {signal: null, ...r});
  return r.stdout;
};
child.spawnSync = function(bin, ...args) {
  const r = result(bin);
  if (!r) return original.spawnSync(bin, ...args);
  return {pid: 1, signal: null, status: null, stdout: "", stderr: "", ...r};
};
require("node:module").syncBuiltinESMExports();
`;

type Fixture = ReturnType<typeof makeFixture>;

function seed() {
  const fx = makeFixture({[ACTIVE + "/guide.md"]: GUIDE});
  const directory = join(fx.root, ACTIVE);
  return { fx, pdf: join(directory, NAME), directory };
}

function invoke(fx: Fixture, directory: string, argv: string[], simulated?: { preload: string; mode: string; log: string }) {
  const snapshot = () => readdirSync(directory).sort().map((name) => [name, readFileSync(join(directory, name))]);
  const before = snapshot();
  const out = spawnSync(process.execPath, [
    ...(simulated ? ["--require", simulated.preload] : []), join(REAL_ROOT, "tools/src/cli.ts"), ...argv,
  ], {
    cwd: fx.root,
    env: {
      ...process.env, NODE_OPTIONS: "", RESUMES_ROOT: fx.root,
      ...(simulated ? { PDF_CLI_TEST_CASE: simulated.mode, PDF_CLI_TEST_LOG: simulated.log } : {}),
    },
    encoding: "utf8", timeout: 15_000,
  });
  assert.ifError(out.error);
  assert.equal(out.signal, null);
  assert.deepEqual(snapshot(), before, "validation and text extraction do not write active documents");
  return { code: out.status, out: out.stdout, err: out.stderr, all: out.stdout + out.stderr };
}

function assertRejected(check: ReturnType<typeof invoke>, text: ReturnType<typeof invoke>): void {
  assert.equal(check.code, 1, check.all);
  assert.match(check.all, /^error: .*Active Resume\.pdf: .+/m);
  assert.doesNotMatch(check.all, NO_READER);
  assert.equal(text.code, 1, text.all);
  assert.match(text.err, /Active Resume\.pdf: .+/);
  assert.doesNotMatch(text.err, NO_READER);
  assert.equal(text.out, "");
  assert.ok(!(check.all + text.all).includes(RAW_READER_ERROR));
}

test("native Poppler: check rejects a truncated active PDF and text does not blame a missing reader", (t) => {
  const reader = ["/usr/bin/pdftotext", "pdftotext"].find((bin) => {
    const run = spawnSync(bin, [DEMO, "-"], { encoding: "utf8", timeout: 5_000 });
    return run.status === 0 && run.stdout.includes("Jordan Rivera");
  });
  if (!reader) { t.skip("Poppler not available to read the known-good PDF fixture"); return; }
  const {fx, pdf, directory} = seed();
  try {
    const good = readFileSync(DEMO);
    writeFileSync(pdf, good);
    const checkGood = invoke(fx, directory, ["check"]);
    assert.equal(checkGood.code, 0, checkGood.all);
    assert.ok(!checkGood.all.includes(NAME), checkGood.all);
    const goodText = invoke(fx, directory, ["text", pdf]);
    assert.equal(goodText.code, 0, goodText.all);
    assert.match(goodText.out, /Jordan Rivera/);

    writeFileSync(pdf, good.subarray(0, 120));
    const parser = spawnSync(reader, [pdf, "-"], { encoding: "utf8", timeout: 5_000 });
    assert.ifError(parser.error);
    assert.equal(parser.signal, null);
    assert.notEqual(parser.status, 0, "real Poppler rejects this deliberately truncated PDF");
    assertRejected(invoke(fx, directory, ["check"]), invoke(fx, directory, ["text", pdf]));
  } finally {
    fx.cleanup();
  }
});

for (const mode of ["unavailable", "reject", "reject-then-unavailable", "fallback", "empty", "whitespace"]) {
  test("PDF CLI uses extractor outcome for check and text: " + mode, () => {
    const {fx, pdf, directory} = seed();
    try {
      writeFileSync(pdf, readFileSync(DEMO));
      const preload = fx.write("pdf-reader.cjs", PRELOAD);
      const log = join(fx.root, "pdf-paths.log");
      const simulated = {preload, mode, log};
      const check = invoke(fx, directory, ["check"], simulated);
      const text = invoke(fx, directory, ["text", pdf], simulated);
      if (mode.startsWith("reject")) {
        assertRejected(check, text);
      } else if (mode === "unavailable") {
        assert.equal(check.code, 0, check.all);
        assert.match(check.all, /^warning: .*Active Resume\.pdf: .+/m);
        assert.match(check.all, NO_READER);
        assert.equal(text.code, 1, text.all);
        assert.match(text.err, NO_READER);
        assert.equal(text.out, "");
      } else {
        assert.equal(check.code, 0, check.all);
        assert.ok(!check.all.includes(NAME), check.all);
        assert.equal(text.code, 0, text.all);
        assert.equal(text.out, mode === "empty" ? "\n" : mode === "whitespace" ? " \t\f\n" : "Readable fixture text\n");
        assert.equal(text.err, "");
      }
      const invocations = readFileSync(log, "utf8").trimEnd().split("\n");
      assert.deepEqual(invocations, ["empty", "whitespace"].includes(mode)
        ? ["distro", "distro"] : ["distro", "path", "distro", "path"]);
    } finally {
      fx.cleanup();
    }
  });
}
