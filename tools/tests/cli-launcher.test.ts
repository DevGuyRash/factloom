import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

const cliPath = (root: string) => join(root, "tools", "src", "cli.ts");

function invoke(file: string, args: string[], fixture: string, cwd = fixture, env: NodeJS.ProcessEnv = {}) {
  const child = spawnSync(file, args, {
    cwd, env: { ...process.env, RESUMES_ROOT: fixture, ...env }, encoding: "utf8",
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}

const checks = [
  { args: ["help", "status"], code: 0, stdout: /^status: One-screen summary of what's pending/m },
  { args: ["status", "--person", "pat-lee"], code: 0, stdout: /^status for pat-lee\n/ },
  { args: ["no-such-command"], code: 2, stdout: /^usage: resumes <command> \[args\]/ },
  { args: ["export", "--format", "not-a-format"], code: 1, stdout: /^$/, stderr: /^--format must be csv or json\n$/ },
];

test("direct Node CLI invocation through a directory alias behaves like the real path", () => {
  const fixture = makeFixture();
  try {
    const alias = join(fixture.root, "linked checkout");
    symlinkSync(REAL_ROOT, alias, "junction");
    for (const { args, code, stdout, stderr } of checks) {
      const physical = invoke(process.execPath, [cliPath(REAL_ROOT), ...args], fixture.root);
      assert.equal(physical.status, code);
      assert.match(physical.stdout, stdout);
      assert.match(physical.stderr, stderr ?? /^$/);
      const logical = invoke(process.execPath, [cliPath(alias), ...args], fixture.root);
      assert.deepEqual(logical, physical, args.join(" "));
    }
  } finally {
    fixture.cleanup();
  }
});

test("shell launcher works through a directory alias from its path, cwd, and PATH", { skip: process.platform === "win32" }, () => {
  const fixture = makeFixture();
  try {
    const alias = join(fixture.root, "linked checkout");
    symlinkSync(REAL_ROOT, alias, "dir");
    const args = ["status", "--person", "pat-lee"];
    const physical = invoke(join(REAL_ROOT, "resumes"), args, fixture.root);
    assert.equal(physical.status, 0);
    assert.match(physical.stdout, /^status for pat-lee\n/);
    assert.equal(physical.stderr, "");
    assert.deepEqual(invoke(join(alias, "resumes"), args, fixture.root), physical);
    assert.deepEqual(invoke("./resumes", args, fixture.root, alias, { PWD: alias }), physical);
    assert.deepEqual(invoke("resumes", args, fixture.root, fixture.root,
      { PATH: alias + delimiter + (process.env.PATH ?? "") }), physical);
  } finally {
    fixture.cleanup();
  }
});

test("importing the CLI as a library from another module does not dispatch commands", () => {
  const fixture = makeFixture();
  try {
    const alias = join(fixture.root, "linked checkout");
    symlinkSync(REAL_ROOT, alias, "junction");
    const caller = fixture.write("consumer.mjs", 'await import(process.argv[2]); console.log("imported only");\n');
    for (const directory of [REAL_ROOT, alias]) {
      const result = invoke(process.execPath, [caller, pathToFileURL(cliPath(directory)).href, "no-such-command"], fixture.root);
      assert.deepEqual(result, { status: 0, stdout: "imported only\n", stderr: "" });
    }
  } finally {
    fixture.cleanup();
  }
});

test("a command that renders nothing starts without loading the Word library", () => {
  const fixture = makeFixture();
  try {
    const hook = fixture.write("watch.mjs", 'import { registerHooks } from "node:module";\nregisterHooks({ resolve(s, c, next) { if (s === "docx") console.error("docx loaded"); return next(s, c); } });\n');
    const args = ["--import", pathToFileURL(hook).href, cliPath(REAL_ROOT)];
    assert.doesNotMatch(invoke(process.execPath, [...args, "status", "--person", "pat-lee"], fixture.root).stderr, /docx loaded/);
    fixture.write("people/pat-lee/applications/2026-01-02_acme_analyst/record.md", "---\ntype: application\nperson: pat-lee\ncompany: Acme\nrole: Analyst\nstatus: drafted\nupdated: 2026-01-02\n---\n");
    const letter = fixture.write("people/pat-lee/applications/2026-01-02_acme_analyst/cover-letter.md", "---\ntype: cover-letter\nperson: pat-lee\ncompany: Acme\n---\n\nI am writing to Acme.\n");
    assert.match(invoke(process.execPath, [...args, "letter", letter], fixture.root).stderr, /docx loaded/, "the watch itself works");
  } finally { fixture.cleanup(); }
});
