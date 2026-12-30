import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { REAL_ROOT, makeFixture } from "./helpers/fixture.ts";

function installation({ firstRun = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "factloom-auto-")));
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
  for (const path of ["tools/src", "tools/package.json", "tools/package-lock.json", "AGENTS.md", "shared", ".githooks", ".gitignore", ".gitattributes", "resumes", "resumes.cmd"]) {
    cpSync(join(REAL_ROOT, path), join(engine, path), { recursive: true });
  }
  const publish = (text: string) => {
    writeFileSync(join(engine, "shared/templates/documents/batch-prompt.md.hbs"), text + " {{worker}} {{bound}}\n");
    upstream("add", ".");
    upstream("commit", "-qm", text);
    return upstream("rev-parse", "HEAD");
  };
  // During an upgrade the parent CLI retains the startup API from before the child installed new code.
  const startup = join(engine, "tools/src/lib/startup.ts");
  const prior = join(engine, "tools/src/lib/prior-startup.ts");
  if (firstRun) {
    renameSync(startup, prior);
    writeFileSync(startup, 'export { enter, INSTALL_MARKER } from "./prior-startup.ts";\n');
  }
  publish("initial");
  if (firstRun) renameSync(prior, startup);
  upstream("branch", "test");
  git(base, "clone", "-q", "-o", "upstream", "--single-branch", engine, copy);
  configure(copy);
  writeFileSync(join(copy, ".git/info/exclude"), "/tools/node_modules\n");
  if (!firstRun) symlinkSync(join(REAL_ROOT, "tools/node_modules"), join(copy, "tools/node_modules"), "junction");
  const fx = makeFixture();
  try { cpSync(join(fx.root, "people"), join(copy, "people"), { recursive: true }); } finally { fx.cleanup(); }
  mkdirSync(join(copy, "custom"));
  writeFileSync(join(copy, "custom/mine.md"), "my settings\n");
  local("add", "people", "custom");
  local("commit", "-qm", "private profile");
  git(base, "init", "--bare", "-q", origin);
  local("remote", "add", "origin", origin);
  local("push", "-qu", "origin", "main");
  local("config", "factloom.privateRemote", local("remote", "get-url", "--push", "origin"));
  local("config", "core.hooksPath", ".githooks");
  const windows = process.platform === "win32";
  const launcher = windows ? process.env.ComSpec || "cmd.exe" : join(copy, "resumes");
  // Only fixed test arguments go through cmd. Keep multi-word values together.
  const launchArgs = (args: string[]) => windows ? ["/d", "/s", "/c", "resumes.cmd", ...args.map(arg => `"${arg}"`)] : args;
  const options = {
    cwd: copy, windowsVerbatimArguments: windows,
    env: { ...process.env, RESUMES_ROOT: copy, FACTLOOM_UPSTREAM: local("remote", "get-url", "upstream"), npm_config_offline: "true" },
  };
  const launch = (args: string[]) => promisify(execFile)(launcher, launchArgs(args), options);
  const cli = (args: string[], status = 0) => {
    const result = spawnSync(launcher, launchArgs(args), { ...options, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, status, args.join(" ") + "\n" + result.stdout + result.stderr);
    return { ...result, stdout: result.stdout.replaceAll("\r\n", "\n") };
  };
  const prompt = ["template", "batch-prompt", "--refresh", "--person", "pat-lee", "--set", "worker=blue", "--set", "bound=two jobs"];
  return { engine, copy, local, upstream, publish, cli, launch, prompt, remote: () => git(origin, "rev-parse", "main"), cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test("an activation reads the updated prompt, shares one daily check and honors private push and channel choices", () => {
  const { engine, copy, local, upstream, publish, cli, prompt, remote, cleanup } = installation();
  try {
    const initial = remote();
    const main = publish("published");
    const first = cli(prompt);
    assert.equal(first.stdout, "published blue two jobs\n", first.stderr);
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
  const { copy, local, publish, cli, launch, prompt, cleanup } = installation();
  try {
    const before = local("rev-parse", "HEAD");
    const latest = publish("fresh");
    const results = await Promise.allSettled([launch(prompt), launch(prompt)]);
    const outputs = results.map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    assert.deepEqual(outputs.map(r => r.stdout.replaceAll("\r\n", "\n")), ["fresh blue two jobs\n", "fresh blue two jobs\n"], outputs.map(r => r.stderr).join("\n"));
    assert.equal(outputs.filter(r => r.stderr.includes("Factloom main:")).length, 1);
    assert.equal(local("rev-parse", "HEAD^1"), before);
    assert.equal(local("rev-parse", "HEAD^2"), latest);
    const interrupted = join(copy, ".git/factloom-install.pending");
    writeFileSync(interrupted, "pending");
    assert.match(cli(prompt, 1).stderr, /installation was interrupted/);
    rmSync(interrupted);
  } finally { cleanup(); }
});

test("a guarded push succeeds only with the standard hook and the verified private destination", () => {
  const { copy, local, cli, remote, cleanup } = installation();
  try {
    const before = remote();
    const nested = spawnSync(process.execPath, ["tools/src/cli.ts", "checkpoint"], {
      cwd: copy, encoding: "utf8", env: { ...process.env, RESUMES_ROOT: join(copy, "custom") },
    });
    assert.equal(nested.status, 1);
    assert.match(nested.stderr, /not the root of a Git repository/);
    const allowed = local("config", "--get", "factloom.privateRemote");
    writeFileSync(join(copy, "custom/mine.md"), "new settings\n");
    cli(["checkpoint"]);
    assert.notEqual(local("rev-parse", "HEAD"), before);
    const push = ["checkpoint", "--push"];
    local("config", "core.hooksPath", "missing");
    assert.match(cli(push, 1).stdout, /push guard is not on/);
    assert.equal(remote(), before);
    local("config", "core.hooksPath", ".githooks");
    const hook = join(copy, ".githooks/pre-push");
    const original = readFileSync(hook);
    rmSync(hook);
    assert.match(cli(push, 1).stdout, /push guard is not on.*missing/);
    assert.equal(remote(), before);
    if (process.platform === "win32") {
      writeFileSync(hook, "#!/bin/sh\nexit 0\n");
      assert.match(cli(push, 1).stdout, /push guard is not on/);
      assert.equal(remote(), before);
    }
    // In-place upgrades on Windows can retain the previous checkout's CRLF conversion.
    if (process.platform === "win32") writeFileSync(hook, original.toString().replaceAll("\n", "\r\n"));
    else writeFileSync(hook, original, { mode: 0o755 });
    local("config", "factloom.privateRemote", "somewhere-else");
    assert.match(cli(push, 1).stdout, /push refused by the factloom guard/);
    assert.equal(remote(), before);
    local("config", "factloom.privateRemote", allowed);
    cli(push);
    assert.equal(remote(), local("rev-parse", "HEAD"));
  } finally { cleanup(); }
});

test("completion skips setup and a regular launch waits for the dependency swap", async () => {
  const { copy, cli, launch, cleanup } = installation();
  try {
    const modules = join(copy, "tools/node_modules");
    const saved = join(copy, "tools/previous");
    const marker = join(copy, "tools/.resumes-bootstrap.tmp");
    const quiet = () => {
      const result = cli(["__complete"]);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    };
    renameSync(modules, saved);
    quiet();
    assert.ok(!existsSync(modules));
    mkdirSync(marker);
    mkdirSync(modules);
    quiet();
    const follower = Promise.allSettled([launch(["help", "update"])]);
    try {
      await delay(750);
      rmdirSync(modules);
      renameSync(saved, modules);
      rmdirSync(marker);
    } finally {
      const [result] = await follower;
      if (result.status === "rejected") throw result.reason;
      assert.match(result.value.stdout, /^update: /);
    }
    assert.match(cli(["__complete"]).stdout, /^update\t/m);
  } finally { cleanup(); }
});

test("a first run installs dependencies and adopts the new engine in the same invocation", () => {
  const { engine, copy, cli, local, publish, prompt, cleanup } = installation({ firstRun: true });
  try {
    const marker = join(copy, "tools/.resumes-bootstrap.tmp");
    const modules = join(copy, "tools/node_modules");
    const canary = join(modules, "before-update");
    if (process.platform === "win32") {
      const npm = join(copy, "tools/npm.cmd");
      writeFileSync(npm, "@exit /b -4048\r\n");
      assert.match(cli(["help"], 1).stderr, /npm ci failed/);
      assert.ok(!existsSync(marker));
      rmSync(npm);
    }
    // npm ci uses the same lock and offline cache as the installed test tools.
    assert.match(cli(["help", "update"]).stderr, /First run/);
    assert.ok(!existsSync(marker));
    writeFileSync(canary, "old dependencies");
    const manifest = join(engine, "tools/package.json");
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    writeFileSync(manifest, JSON.stringify({ ...pkg, description: "Updated fixture" }));
    // A batch interpreter that resumes reading the replaced launcher would execute the suffix.
    const cmd = join(engine, "resumes.cmd");
    writeFileSync(cmd, readFileSync(cmd, "utf8") + "\r\nexit /b 75\r\n");
    const next = publish("upgraded");
    const result = cli(prompt);
    assert.equal(result.stdout, "upgraded blue two jobs\n", result.stderr);
    assert.equal(local("rev-parse", "HEAD^2"), next);
    assert.ok(!existsSync(canary));
    assert.ok(!existsSync(marker));
    assert.equal(local("status", "--porcelain"), "");
    cli(["update", "--channel", "unknown"], 1);
    cli(["no-such-command"], 2);
  } finally { cleanup(); }
});
