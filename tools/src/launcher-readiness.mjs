// Both launchers use the same preflight before dispatch. Completion treats any failure as no suggestions.
const [major, minor] = process.versions.node.split(".").map(Number);
if (!(major > 22 || (major === 22 && minor >= 18))) {
  console.error(`Node.js ${process.version} is too old: install 22.18 or later from https://nodejs.org.`);
  process.exit(1);
}

async function prepare() {
  const { lstatSync, mkdirSync, readFileSync, rmdirSync, statSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { setTimeout: delay } = await import("node:timers/promises");
  const tools = new URL("../", import.meta.url);
  const modules = new URL("node_modules", tools);
  const marker = new URL(".resumes-bootstrap.tmp", tools);
  const inspect = path => lstatSync(path, { throwIfNoEntry: false });
  const cleanup = "If no setup or update is still active, remove the empty tools/.resumes-bootstrap.tmp directory and retry.";
  const complete = process.argv[2] === "__complete";

  // Sample modules first. An installer publishes its marker before creating or swapping modules.
  // A follower never retries a failed install or replaces a partial dependency tree.
  const deadline = performance.now() + 30_000;
  let waited = false;
  for (;;) {
    const available = inspect(modules);
    const owner = inspect(marker);
    if (!owner && available) break;
    if (complete) return false;
    if (owner) {
      if (!owner.isDirectory()) throw new Error("First-run setup marker is not an ordinary directory: tools/.resumes-bootstrap.tmp");
      if (performance.now() >= deadline) throw new Error("Another setup or update is running or was interrupted. " + cleanup);
      waited = true;
      await delay(100);
      continue;
    }
    if (waited) {
      if (inspect(modules) || inspect(marker)) continue;
      throw new Error("Setup did not create tools/node_modules. Check the install messages and retry.");
    }
    try {
      mkdirSync(marker);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      waited = true;
      continue;
    }
    // Another owner may have finished between inspection and mkdir.
    if (!inspect(modules)) {
      console.error("First run: installing the tools' dependencies...");
      const result = spawnSync("npm ci --no-audit --no-fund", {
        cwd: tools, shell: true, stdio: ["inherit", 2, 2],
      });
      // On interruption a descendant may still be writing to node_modules.
      const interrupted = process.platform === "win32"
        ? (result.status >>> 0) === 0xc000013a // STATUS_CONTROL_C_EXIT; ordinary npm errors may also be large.
        : result.status >= 128 && result.status < 192;
      if (result.signal || interrupted) throw new Error("npm ci was interrupted. " + cleanup);
      if (result.error || result.status !== 0) {
        rmdirSync(marker);
        throw new Error("npm ci failed. See the messages above.");
      }
    }
    rmdirSync(marker);
    waited = true;
  }

  if (!statSync(modules, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("tools/node_modules exists but is not a directory. Move it aside before running (cd tools && npm ci).");
  }
  const { dependencies = {} } = JSON.parse(readFileSync(new URL("package.json", tools), "utf8"));
  const missing = Object.keys(dependencies).filter(name => {
    // Match the CLI's ESM resolution without loading any installed package.
    let entry;
    try {
      entry = new URL(import.meta.resolve(name));
    } catch (error) {
      if (error.code === "ERR_MODULE_NOT_FOUND") return true;
      throw error;
    }
    return entry.protocol === "file:" && !statSync(entry, { throwIfNoEntry: false })?.isFile();
  });
  if (missing.length) {
    throw new Error(`The tools' dependencies are incomplete (missing: ${missing.join(", ")}).\nTo reinstall them, run (cd tools && npm ci) from the checkout root. This replaces tools/node_modules.`);
  }
  return true;
}

prepare().then(ready => { if (!ready) process.exitCode = 1; }, error => {
  console.error(error.message);
  process.exitCode = 1;
});
