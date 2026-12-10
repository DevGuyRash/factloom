// Exercise the entrypoint shared by both launchers, without bootstrapping dependencies.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const DEMO = fileURLToPath(new URL("../../examples/demo", import.meta.url));

function snapshot(root: string): Map<string, Buffer | null> {
  const entries = new Map<string, Buffer | null>();
  function visit(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(root, path);
      if (entry.isDirectory()) {
        entries.set(rel, null);
        visit(path);
      } else {
        assert.ok(entry.isFile(), `unexpected object in fixture: ${rel}`);
        entries.set(rel, readFileSync(path));
      }
    }
  }
  visit(root);
  return entries;
}

test("check requires a Factloom root instead of silently scanning no documents", async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), "factloom-check-root-"));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, "home");
  const parent = join(sandbox, "existing parent");
  const prepared = join(parent, "prepared trial");
  const person = join(prepared, "people", "jordan-rivera");
  const pristine = join(sandbox, "pristine demo");
  const empty = join(sandbox, "empty root");
  const fileInstead = join(sandbox, "file instead of people");
  for (const dir of [home, parent, join(empty, "people"), fileInstead]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(fileInstead, "people"), "fixture file, not a directory\n");
  cpSync(DEMO, pristine, { recursive: true });

  const invoke = (argv: string[], envRoot?: string) => {
    const child = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...argv], {
      cwd: sandbox, encoding: "utf8", timeout: 15_000,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        HOME: home, USERPROFILE: home, TMPDIR: sandbox, TMP: sandbox, TEMP: sandbox,
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
        ...(envRoot === undefined ? {} : { RESUMES_ROOT: envRoot }),
      },
    });
    assert.ifError(child.error);
    assert.equal(child.signal, null);
    return { code: child.status, output: child.stdout + child.stderr };
  };
  const creation = invoke(["trials", "prepare", prepared]);
  assert.equal(creation.code, 0, creation.output);
  assert.match(creation.output, /^prepared /m);

  const check = (args: string[], envRoot?: string) => {
    const before = snapshot(sandbox);
    const result = invoke(["check", ...args], envRoot);
    assert.deepEqual(snapshot(sandbox), before, "check must not write to or alter its inputs");
    return result;
  };
  const assertClean = ({ code, output }: ReturnType<typeof check>) => {
    assert.equal(code, 0, output);
    assert.match(output, /^0 error\(s\), \d+ warning\(s\)$/m);
  };

  await t.test("the pristine demo, prepared trial, and empty people directory are valid roots", () => {
    assertClean(check([], pristine));
    assertClean(check([], prepared));
    assertClean(check([prepared], parent)); // An explicit argv root takes precedence.
    assertClean(check([empty])); // A legitimately empty root needs no other engine files.
  });

  for (const [label, root] of [["parent", parent], ["person", person], ["people is a file", fileInstead]]) {
    for (const selection of ["argument", "RESUMES_ROOT"]) {
      await t.test(`${label} is rejected via ${selection}`, () => {
        const { code, output } = selection === "argument" ? check([root]) : check([], root);
        assert.equal(code, 1, output);
        assert.match(output, /not a Factloom root/i);
        assert.match(output, /\bpeople(?:[\\/]| directory)/i);
        assert.ok(output.includes(root) || output.includes(realpathSync(root)), "reports the selected path");
        assert.doesNotMatch(output, /^0 error\(s\)/m);
      });
    }
  }

  await t.test("a real validation error inside the selected prepared root still fails", () => {
    writeFileSync(join(person, "resumes/active/data-analyst/canary.txt"), "invalid active variant fixture\n");
    const { code, output } = check([prepared]);
    assert.equal(code, 1, output);
    assert.match(output, /canary\.txt: unexpected file type in an active variant/);
  });
});
