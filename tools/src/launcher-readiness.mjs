// POSIX launcher preflight. Check the version before using Node APIs not available on older runtimes.
const [major, minor] = process.versions.node.split(".").map(Number);
if (!(major > 22 || (major === 22 && minor >= 18))) process.exit(2);

if (process.argv[2] === "dependencies") {
  import("node:fs").then(({ readFileSync, statSync }) => {
    const { dependencies = {} } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const missing = Object.keys(dependencies).filter((name) => {
      let entry;
      try {
        // Match the CLI's ESM resolution without loading any installed package.
        entry = new URL(import.meta.resolve(name));
      } catch (error) {
        if (error && error.code === "ERR_MODULE_NOT_FOUND") return true;
        throw error;
      }
      if (entry.protocol !== "file:") return false;
      // An exports entry can resolve even when its target was never extracted.
      const file = statSync(entry, { throwIfNoEntry: false });
      return !file || !file.isFile();
    });
    process.stdout.write(missing.join(", "));
  }).catch((error) => {
    console.error(error);
    process.exitCode = 3;
  });
}
