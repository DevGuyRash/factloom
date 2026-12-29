#!/usr/bin/env node
// Entry point: `node tools/src/cli.ts <command> [args]`. Commands are discovered from src/commands/*.ts,
// so adding a command never touches this file.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { enter } from "./lib/startup.ts";
import { loadCommands } from "./lib/commands.ts";

async function main(argv: string[]): Promise<number> {
  const release = enter(argv);
  try { return await dispatch(argv); } finally { release?.(); }
}

async function dispatch(argv: string[]): Promise<number> {
  // Load commands and record writers only after any engine change.
  const commands = await loadCommands();
  const { autoCheckpoint } = await import("./lib/checkpoint.ts");
  const { stillAtWork } = await import("./lib/runlog.ts");
  const [name, ...rest] = argv;
  const cmd = name ? commands.get(name) : undefined;
  if (!cmd || name === "help" || name === "--help") {
    const target = rest[0] && commands.get(rest[0]);
    if (target) { console.log(`${target.name}: ${target.summary}\n\nusage: ${target.usage}`); return 0; }
    console.log("usage: resumes <command> [args]\n");
    for (const c of [...commands.values()].filter((c) => !c.hidden).sort((a, b) => a.name.localeCompare(b.name))) console.log(`  ${c.name.padEnd(16)} ${c.summary}`);
    return name && name !== "help" && name !== "--help" ? 2 : 0;
  }
  // `resumes <command> --help` is the same as `resumes help <command>`.
  if (!cmd.hidden && rest.some((a) => a === "--help" || a === "-h")) { console.log(`${cmd.name}: ${cmd.summary}\n\nusage: ${cmd.usage}`); return 0; }
  const code = await cmd.run(rest);
  if (code === 0) {
    stillAtWork(cmd.name, rest);
    await autoCheckpoint(cmd.name, rest);
  }
  return code;
}

function isEntryPoint(): boolean {
  if (typeof import.meta.main === "boolean") return import.meta.main;
  // Other supported Node versions lack the entry flag. Compare filesystem paths, not alias spellings.
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  // Let queued writes to stdout and stderr drain before exiting, including when they are pipes.
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
