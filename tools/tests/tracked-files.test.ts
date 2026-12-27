import assert from "node:assert/strict";
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { RuleResult } from "../src/checks/types.ts";

const ruleUrl = new URL("../src/checks/tracked-files.ts", import.meta.url);
const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const readRule = `
  const { default: rule } = await import(process.argv[1]);
  const root = process.argv[2];
  const result = await rule.run({ root, docs: [], byType: () => [], byPath: new Map() });
  process.stdout.write(JSON.stringify(result));
`;

interface Fixture {
  root: string;
  git: (...args: string[]) => string;
  check: () => RuleResult;
  cliCheck: (target: string) => SpawnSyncReturns<string>;
}

function withSandbox(run: (fixture: Fixture) => void): void {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "factloom-tracked-files-")));
  try {
    const root = join(sandbox, "repo");
    const home = join(sandbox, "home");
    mkdirSync(root);
    mkdirSync(home);
    // Isolate Git from inherited indexes, config, hooks and repositories outside the fixture.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home,
      TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), LC_ALL: "C",
      GIT_CEILING_DIRECTORIES: sandbox,
    };
    const options = { cwd: root, env, encoding: "utf8" as const, timeout: 10_000 };
    const exec = (command: string, args: string[]) => execFileSync(command, args, options);
    const git = (...args: string[]) => exec("git", args);
    const check = () => JSON.parse(exec(process.execPath, [
      "--input-type=module", "--eval", readRule, ruleUrl.href, root,
    ])) as RuleResult;

    const cliCheck = (target: string) => spawnSync(process.execPath, [
      "--disable-warning=ExperimentalWarning", cliPath, "check", target,
    ], options);
    run({ root, git, check, cliCheck });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

function withRepository(run: (fixture: Fixture) => void): void {
  withSandbox((fixture) => {
    fixture.git("init", "--quiet", "--template=");
    writeFileSync(join(fixture.root, "notes.md"), "Ordinary synthetic content.\n");
    fixture.git("add", "--", "notes.md");
    run(fixture);
  });
}

test("a healthy Git index ignores untracked local-only files", () => {
  withRepository(({ root, check }) => {
    writeFileSync(join(root, "canary.local.md"), "Inert synthetic canary.\n");
    assert.deepEqual(check(), { errors: [], warnings: [] });
  });
});

test("a tracked local-only file is rejected", () => {
  withRepository(({ root, git, check }) => {
    writeFileSync(join(root, "canary.local.md"), "Inert synthetic canary.\n");
    git("add", "-f", "--", "canary.local.md");
    assert.deepEqual(check(), { errors: ["canary.local.md: should not be tracked"], warnings: [] });
  });
});

test("a corrupt Git index fails closed with a diagnostic", () => {
  withRepository(({ root, check }) => {
    writeFileSync(join(root, ".git", "index"), "Deliberately malformed.\n");
    const result = check();
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /^tracked-files: could not list tracked files: .*\bindex\b/is);
    assert.deepEqual(result.warnings, []);
  });
});

function makeExport(root: string): string {
  const staged = join(root, "staging");
  const exported = join(staged, "snapshot");
  const person = join(exported, "people", "pat-lee");
  mkdirSync(join(staged, ".git"), { recursive: true });
  mkdirSync(person, { recursive: true });
  writeFileSync(join(person, "profile.md"), "---\ntype: profile\nperson: pat-lee\nname: Pat Lee\napply: enabled\n---\n");
  return exported;
}

test("check accepts a valid export under an empty parent .git directory", () => {
  withSandbox(({ root, cliCheck }) => {
    const result = cliCheck(makeExport(root));
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^0 error\(s\), \d+ warning\(s\)/m);
  });
});

test("check still fails closed on an empty .git at the checked root", () => {
  withSandbox(({ root, cliCheck }) => {
    const exported = makeExport(root);
    mkdirSync(join(exported, ".git"));
    const result = cliCheck(exported);
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^error: tracked-files: could not list tracked files:/m);
  });
});

test("check inspects the real higher Git index past an empty parent .git directory", () => {
  withSandbox(({ root, git, cliCheck }) => {
    git("init", "--quiet", "--template=");
    const exported = makeExport(root);
    writeFileSync(join(exported, "canary.local.md"), "Inert synthetic canary.\n");
    git("add", "-f", "--", "staging/snapshot/canary.local.md");
    const result = cliCheck(exported);
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^error: canary\.local\.md: should not be tracked$/m);
  });
});

test("a repository with a very long list of files is still checked", () => {
  withRepository(({ git, check, root }) => {
    // Past a megabyte of names, which is where reading a command's output stops by default.
    const blob = git("rev-parse", ":notes.md").trim();
    const names = Array.from({ length: 6000 }, (_, i) => `100644 ${blob}\t${"directory-with-a-long-name/".repeat(7)}${i}.md`);
    names.push(`100644 ${blob}\tzz-last/canary.local.md`);
    const added = spawnSync("git", ["update-index", "--index-info"], { cwd: root, input: `${names.join("\n")}\n`, encoding: "utf8" });
    assert.equal(added.status, 0, added.stderr);
    assert.deepEqual(check(), { errors: ["zz-last/canary.local.md: should not be tracked"], warnings: [] });
  });
});
