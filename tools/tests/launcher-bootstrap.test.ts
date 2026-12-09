import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const launcher = new URL("../../resumes", import.meta.url);
const checker = new URL("../src/launcher-readiness.mjs", import.meta.url);
const dependency = "synthetic-launcher-runtime";
const packageJson = JSON.stringify({
  name: dependency, type: "module", exports: { import: "./index.js", default: "./fallback.cjs" },
});
const entrypoint = 'export const ready = "synthetic CLI";\n';
const repair = /(?:^|\n).*cd tools && npm ci/;
const posixOnly = { skip: process.platform === "win32" };

type LauncherResult = { status: number | null; stdout: string; stderr: string };
type LiveLauncher = { running: () => boolean; result: Promise<LauncherResult> };

async function within<T>(operation: Promise<T>, timeout: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("launcher did not return within " + timeout + "ms")), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function useCheckout(run: (fixture: {
  modules: string;
  runtime: string;
  root: string;
  invoke: (args: string[], behavior?: string, placement?: "absolute" | "relative") => LauncherResult;
  calls: () => string[];
  launch: (args: string[], behavior?: string) => LiveLauncher;
  waiting: () => boolean;
  release: () => void;
}) => void | Promise<void>): Promise<void> {
  const sandbox = mkdtempSync(join(tmpdir(), "factloom-launcher-"));
  const children = new Map<ChildProcess, Promise<LauncherResult>>();
  try {
    const root = join(sandbox, "checkout with spaces");
    const tools = join(root, "tools");
    const src = join(tools, "src");
    const modules = join(tools, "node_modules");
    const runtime = join(modules, dependency);
    const bin = join(sandbox, "bin");
    const home = join(sandbox, "home");
    const log = join(sandbox, "npm-calls");
    const cdSearch = join(sandbox, "cd-search");
    const visible = join(sandbox, "partial-install-visible");
    const releaseFile = join(sandbox, "release-install");
    for (const directory of [src, bin, home, join(cdSearch, basename(root))]) mkdirSync(directory, { recursive: true });
    copyFileSync(launcher, join(root, "resumes"));
    chmodSync(join(root, "resumes"), 0o755);
    copyFileSync(checker, join(src, "launcher-readiness.mjs"));
    writeFileSync(join(tools, "package.json"), JSON.stringify({
      name: "synthetic-launcher-checkout", type: "module",
      dependencies: { [dependency]: "1.0.0" }, devDependencies: { "not-installed-dev-tool": "1.0.0" },
    }));
    writeFileSync(join(src, "cli.ts"), 'import { ready } from "synthetic-launcher-runtime";\n' +
      'if (process.argv[2] === "error") {\n' +
      '  console.error("synthetic command could not find an unrelated file"); process.exitCode = 19;\n' +
      '} else console.log(ready, JSON.stringify(process.argv.slice(2)));\n');

    // Only this local npm stand-in can be called. No packages, config, or services outside the fixture.
    writeFileSync(join(bin, "npm"), [
      "#!/bin/sh",
      'printf \'%s\\n\' "$*" >> "$SYNTHETIC_NPM_LOG"',
      '[ "$*" = "ci --no-audit --no-fund" ] && [ "$(pwd -P)" = "$SYNTHETIC_TOOLS" ] || exit 90',
      "mkdir -p node_modules/" + dependency + " || exit 91",
      "printf 'preserve this canary\\n' > node_modules/" + dependency + "/canary",
      'if [ "$SYNTHETIC_INSTALL" = "fail" ]; then echo "synthetic npm failure" >&2; exit 29; fi',
      'if [ "$SYNTHETIC_INSTALL" = "pause" ]; then',
      '  : > "$SYNTHETIC_VISIBLE"',
      '  until [ -f "$SYNTHETIC_RELEASE" ]; do sleep 1; done',
      'fi',
      "cat > node_modules/" + dependency + "/package.json <<'EOF_PACKAGE'",
      packageJson, "EOF_PACKAGE",
      "cat > node_modules/" + dependency + "/index.js <<'EOF_ENTRY'",
      entrypoint.trimEnd(), "EOF_ENTRY",
      'echo "synthetic installer stdout"', "",
    ].join("\n"), { mode: 0o755 });
    const invocation = (behavior: string, placement: "absolute" | "relative") => {
      const relative = placement === "relative";
      return {
        command: join(relative ? basename(root) : root, "resumes"),
        cwd: relative ? sandbox : root,
        env: {
          HOME: home, USERPROFILE: home,
          ...(relative ? { CDPATH: cdSearch } : {}),
          PATH: [bin, dirname(process.execPath), process.env.PATH ?? ""].join(delimiter),
          SYNTHETIC_NPM_LOG: log, SYNTHETIC_TOOLS: realpathSync(tools), SYNTHETIC_INSTALL: behavior,
          SYNTHETIC_VISIBLE: visible, SYNTHETIC_RELEASE: releaseFile,
        },
      };
    };
    const invoke = (args: string[], behavior = "unexpected", placement: "absolute" | "relative" = "absolute") => {
      const { command, ...options } = invocation(behavior, placement);
      const child = spawnSync(command, args, { ...options, encoding: "utf8", timeout: 10_000 });
      assert.ifError(child.error);
      assert.equal(child.signal, null);
      return { status: child.status, stdout: child.stdout, stderr: child.stderr };
    };
    const launch = (args: string[], behavior = "unexpected"): LiveLauncher => {
      const { command, ...options } = invocation(behavior, "absolute");
      const child = spawn(command, args, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      child.stdout.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
      child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
      const result = new Promise<LauncherResult>((resolve) => {
        child.once("error", (error) => { stderr += String(error); });
        child.once("close", (status) => {
          children.delete(child);
          resolve({ status, stdout, stderr });
        });
      });
      children.set(child, result);
      return { running: () => child.exitCode === null && child.signalCode === null, result };
    };
    const calls = () => existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
    await run({
      modules, runtime, root, invoke, calls, launch,
      waiting: () => existsSync(visible),
      release: () => writeFileSync(releaseFile, ""),
    });
  } finally {
    const unsettled = [...children];
    try {
      for (const [child] of unsettled) {
        if (child.pid === undefined) continue;
        try {
          // Only processes started in this fixture's isolated POSIX process groups.
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
      await within(Promise.all(unsettled.map(([, result]) => result)), 3_000);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  }
}

test("a partial first-run install gives repair guidance without reinstalling or breaking tab completion", posixOnly, () => {
  return useCheckout(({ runtime, invoke, calls }) => {
    const noCompletion = { status: 0, stdout: "", stderr: "" };
    assert.deepEqual(invoke(["__complete", "--cur="]), noCompletion);
    assert.deepEqual(calls(), []);
    const bootstrap = invoke(["help"], "fail");
    assert.equal(bootstrap.status, 1);
    assert.equal(bootstrap.stdout, "");
    assert.match(bootstrap.stderr, /synthetic npm failure\nnpm ci failed/);
    assert.deepEqual(calls(), ["ci --no-audit --no-fund"]);
    assert.deepEqual(readdirSync(runtime), ["canary"]);

    const broken = invoke(["help"]);
    assert.equal(broken.status, 1);
    assert.equal(broken.stdout, "");
    assert.match(broken.stderr, /incomplete.*synthetic-launcher-runtime/i);
    assert.match(broken.stderr, repair);
    assert.doesNotMatch(broken.stderr, /ERR_MODULE_NOT_FOUND|First run/);
    assert.deepEqual(invoke(["__complete", "--cur="]), noCompletion);
    assert.deepEqual(calls(), ["ci --no-audit --no-fund"]);
    assert.deepEqual(readdirSync(runtime), ["canary"]);
    assert.equal(readFileSync(join(runtime, "canary"), "utf8"), "preserve this canary\n");
  });
});

test("concurrent first runs share one install without blocking tab completion", posixOnly, () =>
  useCheckout(async ({ runtime, invoke, launch, calls, waiting, release }) => {
    const first = launch(["help", "owner"], "pause");
    const deadline = performance.now() + 5_000;
    while (!waiting() && first.running() && performance.now() < deadline) await delay(15);
    assert.ok(waiting(), "the first npm invocation must expose an incomplete installation before the test continues");
    assert.deepEqual(calls(), ["ci --no-audit --no-fund"]);
    const before = readdirSync(runtime);
    assert.deepEqual(before, ["canary"]);

    const completion = launch(["__complete", "--cur="]);
    assert.deepEqual(await within(completion.result, 2_000), { status: 0, stdout: "", stderr: "" });
    assert.deepEqual(readdirSync(runtime), before);
    assert.equal(readFileSync(join(runtime, "canary"), "utf8"), "preserve this canary\n");
    assert.deepEqual(calls(), ["ci --no-audit --no-fund"]);

    const follower = launch(["help", "contender"]);
    await delay(750);
    const waited = follower.running();
    const callsWhilePaused = calls();
    release();
    const [owner, contender] = await within(Promise.all([first.result, follower.result]), 8_000);

    assert.equal(owner.status, 0, owner.stderr);
    assert.equal(owner.stdout, 'synthetic CLI ["help","owner"]\n');
    assert.equal(contender.status, 0, contender.stderr);
    assert.equal(contender.stdout, 'synthetic CLI ["help","contender"]\n');
    assert.doesNotMatch(contender.stderr, /incomplete|reinstall|npm ci/i);
    assert.ok(waited, "the contender returned before the owner finished installing");
    assert.deepEqual(callsWhilePaused, ["ci --no-audit --no-fund"]);
    assert.deepEqual(calls(), ["ci --no-audit --no-fund"]);
    assert.deepEqual(invoke(["help"]), { status: 0, stdout: 'synthetic CLI ["help"]\n', stderr: "" });
  }));

test("a missing ESM entrypoint is diagnosed; after provisioning, command errors and argv are unchanged", posixOnly, () => {
  return useCheckout(({ runtime, invoke, calls }) => {
    mkdirSync(runtime, { recursive: true });
    writeFileSync(join(runtime, "package.json"), packageJson);
    writeFileSync(join(runtime, "fallback.cjs"), "module.exports = 'not the ESM entry';\n");
    const broken = invoke(["help"]);
    assert.equal(broken.status, 1);
    assert.equal(broken.stdout, "");
    assert.match(broken.stderr, /incomplete.*synthetic-launcher-runtime/i);
    assert.match(broken.stderr, repair);

    writeFileSync(join(runtime, "index.js"), entrypoint);
    assert.deepEqual(invoke(["help", "with a space"]), {
      status: 0, stdout: 'synthetic CLI ["help","with a space"]\n', stderr: "",
    });
    assert.deepEqual(invoke(["error"]), {
      status: 19, stdout: "", stderr: "synthetic command could not find an unrelated file\n",
    });
    assert.deepEqual(calls(), []);
  });
});

test("regular and dangling node_modules entries are not overwritten during bootstrap", posixOnly, () => {
  return useCheckout(({ modules, root, invoke, calls }) => {
    writeFileSync(modules, "existing file\n");
    assert.match(invoke(["help"]).stderr, /node_modules.*not a directory/);
    assert.equal(readFileSync(modules, "utf8"), "existing file\n");
    rmSync(modules);
    const missing = join(root, "nonexistent");
    symlinkSync(missing, modules, "dir");
    const blocked = invoke(["help"]);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /node_modules.*not a directory/);
    assert.equal(lstatSync(modules).isSymbolicLink(), true);
    assert.equal(readlinkSync(modules), missing);
    assert.deepEqual(invoke(["__complete", "--cur="]), { status: 0, stdout: "", stderr: "" });
    assert.deepEqual(calls(), []);
  });
});

test("first-run completion script generation keeps its explicit install and stdout contract", posixOnly, () => {
  return useCheckout(({ invoke, calls }) => {
    const result = invoke(["completion", "bash"], "succeed");
    assert.equal(result.status, 0);
    assert.equal(result.stdout, 'synthetic CLI ["completion","bash"]\n');
    assert.match(result.stderr, /^First run: installing.*\nsynthetic installer stdout\n$/);
    assert.deepEqual(invoke(["help"]), { status: 0, stdout: 'synthetic CLI ["help"]\n', stderr: "" });
    assert.deepEqual(calls(), ["ci --no-audit --no-fund"]);
  });
});

test("a relative launcher uses its own checkout even when CDPATH matches another directory", posixOnly, () => {
  return useCheckout(({ root, runtime, invoke, calls }) => {
    assert.deepEqual(invoke(["__complete", "--cur="], "unexpected", "relative"), {
      status: 0, stdout: "", stderr: "",
    });
    assert.deepEqual(calls(), []);

    const bootstrap = invoke(["help", "argument with a space"], "succeed", "relative");
    assert.equal(bootstrap.status, 0, bootstrap.stderr);
    assert.equal(bootstrap.stdout, 'synthetic CLI ["help","argument with a space"]\n');
    assert.match(bootstrap.stderr, /^First run: installing/);
    assert.deepEqual(invoke(["__complete", "--cur=themes"], "unexpected", "relative"), {
      status: 0, stdout: 'synthetic CLI ["__complete","--cur=themes"]\n', stderr: "",
    });
    assert.deepEqual(calls(), ["ci --no-audit --no-fund"]);
    assert.equal(readFileSync(join(runtime, "index.js"), "utf8"), entrypoint);
    assert.deepEqual(readdirSync(join(dirname(root), "cd-search", basename(root))), []);
  });
});
