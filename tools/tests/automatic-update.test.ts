import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { REAL_ROOT, makeFixture } from "./helpers/fixture.ts";

function installation() {
  const base = mkdtempSync(join(tmpdir(), "factloom-auto-"));
  const engine = join(base, "engine"), copy = join(base, "copy"), origin = join(base, "private.git");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const local = (...args: string[]) => git(copy, ...args);
  const upstream = (...args: string[]) => git(engine, ...args);
  const configure = (cwd: string) => {
    git(cwd, "config", "user.name", "Test");
    git(cwd, "config", "user.email", "fixture@example.com");
    git(cwd, "config", "commit.gpgsign", "false");
  };
  mkdirSync(engine);
  upstream("init", "-q", "-b", "main");
  configure(engine);
  for (const path of ["tools/src", "tools/package.json", "tools/package-lock.json", "AGENTS.md", "shared", ".githooks", ".gitignore", "resumes"]) {
    cpSync(join(REAL_ROOT, path), join(engine, path), { recursive: true });
  }
  const publish = (text: string) => {
    writeFileSync(join(engine, "shared/templates/documents/batch-prompt.md.hbs"), text + " {{worker}} {{bound}}\n");
    upstream("add", ".");
    upstream("commit", "-qm", text);
    return upstream("rev-parse", "HEAD");
  };
  publish("initial");
  upstream("branch", "test");
  git(base, "clone", "-q", "-o", "upstream", "--single-branch", engine, copy);
  configure(copy);
  writeFileSync(join(copy, ".git/info/exclude"), "/tools/node_modules\n");
  symlinkSync(join(REAL_ROOT, "tools/node_modules"), join(copy, "tools/node_modules"), "junction");
  const fx = makeFixture();
  try { cpSync(join(fx.root, "people"), join(copy, "people"), { recursive: true }); } finally { fx.cleanup(); }
  mkdirSync(join(copy, "custom"));
  writeFileSync(join(copy, "custom/mine.md"), "my settings\n");
  local("add", "people", "custom");
  local("commit", "-qm", "private profile");
  git(base, "init", "--bare", "-q", origin);
  local("remote", "add", "origin", origin);
  local("push", "-qu", "origin", "main");
  local("config", "factloom.privateRemote", origin);
  local("config", "core.hooksPath", ".githooks");
  const cli = (args: string[], status = 0) => {
    const result = spawnSync(process.execPath, ["tools/src/cli.ts", ...args], {
      cwd: copy, env: { ...process.env, RESUMES_ROOT: copy, FACTLOOM_UPSTREAM: engine, npm_config_offline: "true" }, encoding: "utf8",
    });
    assert.equal(result.status, status, args.join(" ") + "\n" + result.stdout + result.stderr);
    return result;
  };
  const prompt = ["template", "batch-prompt", "--refresh", "--person", "pat-lee", "--set", "worker=blue", "--set", "bound=two jobs"];
  return { engine, copy, local, upstream, publish, cli, prompt, remote: () => git(origin, "rev-parse", "main"), cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test("an activation reads the updated prompt, shares one daily check and honors private push and channel choices", () => {
  const { engine, copy, local, upstream, publish, cli, prompt, remote, cleanup } = installation();
  try {
    const initial = remote();
    const main = publish("published");
    assert.equal(cli(prompt).stdout, "published blue two jobs\n");
    assert.equal(remote(), initial);
    assert.equal(local("diff", "--name-only", initial, "HEAD"), "shared/templates/documents/batch-prompt.md.hbs");
    assert.equal(local("rev-parse", "HEAD^2"), main);
    publish("tomorrow");
    assert.equal(cli(prompt).stdout, "published blue two jobs\n");
    cli(["update", "--auto", "off"]);
    cli(["update", "--channel", "test", "--dry-run"]);
    assert.match(cli(["update", "--status"]).stdout, /main.*off/);
    upstream("switch", "test");
    writeFileSync(join(engine, "preview.txt"), "preview only");
    publish("preview");
    local("config", "factloom.pushRecords", "true");
    cli(["update", "--channel", "test"]);
    assert.equal(cli(prompt).stdout, "preview blue two jobs\n");
    assert.ok(existsSync(join(copy, "preview.txt")));
    publish("next preview");
    assert.equal(cli(prompt).stdout, "preview blue two jobs\n");
    cli(["update", "--auto", "on"]);
    cli(["onboarding", "start", "--person", "pat-lee"]);
    assert.equal(cli(prompt).stdout, "next preview blue two jobs\n");
    assert.equal(remote(), local("rev-parse", "HEAD"));
    cli(["update", "--channel", "main"]);
    assert.equal(cli(prompt).stdout, "tomorrow blue two jobs\n");
    assert.ok(!existsSync(join(copy, "preview.txt")));
    cli(["update", "--channel", "test"]);
    assert.equal(cli(prompt).stdout, "next preview blue two jobs\n");
    cli(["update", "--channel", "main"]);
    assert.equal(cli(prompt).stdout, "tomorrow blue two jobs\n");
    assert.equal(local("diff", "--name-only", initial, "HEAD", "--", "people", "custom"), "");
    assert.equal(readFileSync(join(copy, "custom/mine.md"), "utf8"), "my settings\n");
    assert.equal(local("status", "--porcelain"), "");
    cli(["update", "--channel", "nightly"], 1);
    assert.match(cli(["update", "--status"]).stdout, /main.*on/);
  } finally { cleanup(); }
});

test("other workers defer updates and an invalid engine leaves the last working version in use", () => {
  const { engine, copy, local, publish, cli, prompt, cleanup } = installation();
  try {
    cli(["update", "--auto", "off"]);
    cli(["run", "start", "--person", "pat-lee", "--worker", "red"]);
    cli(["update", "--auto", "on"]);
    publish("ready");
    assert.equal(cli(prompt).stdout, "initial blue two jobs\n");
    cli(["run", "end", "--person", "pat-lee", "--worker", "red"]);
    assert.equal(cli(prompt).stdout, "ready blue two jobs\n");
    const before = local("rev-parse", "HEAD");
    writeFileSync(join(engine, "README.md"), "Run `./resumes no-such-action`\n");
    publish("bad");
    cli(["update", "--auto", "on"]);
    const result = cli(prompt);
    assert.match(result.stderr, /check.*failed|failed.*check/i);
    assert.equal(result.stdout, "ready blue two jobs\n");
    assert.equal(local("rev-parse", "HEAD"), before);
    assert.ok(!existsSync(join(copy, "README.md")));
    rmSync(join(engine, "README.md"));
    publish("{{#if worker}}");
    cli(["update", "--auto", "on"]);
    const malformed = cli(prompt);
    assert.match(malformed.stderr, /template batch-prompt failed/);
    assert.equal(malformed.stdout, "ready blue two jobs\n");
    assert.equal(local("rev-parse", "HEAD"), before);
    writeFileSync(join(engine, "tools/package-lock.json"), "invalid lockfile");
    publish("invalid dependencies");
    cli(["update", "--auto", "on"]);
    const failed = cli(prompt);
    assert.match(failed.stderr, /dependency installation failed/);
    assert.equal(failed.stdout, "ready blue two jobs\n");
    assert.equal(local("rev-parse", "HEAD"), before);
    assert.equal(local("status", "--porcelain"), "");
  } finally { cleanup(); }
});

test("concurrent prompt refreshes install once and both see the same version", async () => {
  const { engine, copy, local, publish, cli, prompt, cleanup } = installation();
  try {
    const before = local("rev-parse", "HEAD");
    const latest = publish("fresh");
    const launcher = process.platform === "win32" ? [process.execPath, "tools/src/cli.ts"] : [join(copy, "resumes")];
    const activate = () => promisify(execFile)(launcher[0], [...launcher.slice(1), ...prompt], {
      cwd: copy, env: { ...process.env, RESUMES_ROOT: copy, FACTLOOM_UPSTREAM: engine },
    });
    const results = await Promise.allSettled([activate(), activate()]);
    const outputs = results.map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    assert.deepEqual(outputs.map(r => r.stdout), ["fresh blue two jobs\n", "fresh blue two jobs\n"]);
    assert.equal(outputs.filter(r => r.stderr.includes("Factloom main:")).length, 1);
    assert.equal(local("rev-parse", "HEAD^1"), before);
    assert.equal(local("rev-parse", "HEAD^2"), latest);
    const interrupted = join(copy, ".git/factloom-install.pending");
    writeFileSync(interrupted, "pending");
    assert.match(cli(prompt, 1).stderr, /installation was interrupted/);
    rmSync(interrupted);
  } finally { cleanup(); }
});
