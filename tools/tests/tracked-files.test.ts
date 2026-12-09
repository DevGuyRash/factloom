import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { RuleResult } from "../src/checks/types.ts";

const ruleUrl = new URL("../src/checks/tracked-files.ts", import.meta.url);
const readRule = `
  const { default: rule } = await import(process.argv[1]);
  const root = process.argv[2];
  const result = await rule.run({ root, docs: [], byType: () => [], byPath: new Map() });
  process.stdout.write(JSON.stringify(result));
`;

function withRepository(run: (fixture: { root: string; git: (...args: string[]) => string; check: () => RuleResult }) => void): void {
  const sandbox = mkdtempSync(join(tmpdir(), "factloom-tracked-files-"));
  try {
    const root = join(sandbox, "repo");
    const home = join(sandbox, "home");
    mkdirSync(root);
    mkdirSync(home);
    // Isolate both Git writes and the rule's Git read from any inherited index, config or hooks.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home,
      TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), LC_ALL: "C",
    };
    const exec = (command: string, args: string[]) => execFileSync(command, args, {
      cwd: root, env, encoding: "utf8", timeout: 10_000,
    });
    const git = (...args: string[]) => exec("git", args);
    const check = () => JSON.parse(exec(process.execPath, [
      "--input-type=module", "--eval", readRule, ruleUrl.href, root,
    ])) as RuleResult;

    git("init", "--quiet", "--template=");
    writeFileSync(join(root, "notes.md"), "Ordinary synthetic content.\n");
    git("add", "--", "notes.md");
    run({ root, git, check });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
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
