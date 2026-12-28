// Validate the repository's conventions: `resumes check [root]`. Exit 1 on errors. Each rule is
// a small module in tools/src/checks/, registered below; this command only walks the Markdown
// docs once and runs every rule over that shared context.
import { spawnSync } from "node:child_process";
import { has, parseArgs } from "../lib/args.ts";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "../lib/frontmatter.ts";
import { rel as relTo, repoRoot, walkMarkdown } from "../lib/repo.ts";
import type { Command } from "../lib/command.ts";
import type { CheckContext, DocEntry, Rule } from "../checks/types.ts";
import frontmatterTypes from "../checks/frontmatter-types.ts";
import personProfile from "../checks/person-profile.ts";
import activeVariants from "../checks/active-variants.ts";
import applications from "../checks/applications.ts";
import answers from "../checks/answers.ts";
import coverLetterLint from "../checks/cover-letter-lint.ts";
import docCommands from "../checks/doc-commands.ts";
import docsConsistency from "../checks/docs-consistency.ts";
import ownCopies from "../checks/own-copies.ts";
import trackedFiles from "../checks/tracked-files.ts";

/** Registered in the order the Python checker ran them; tracked-files last (it shells out to git). */
const RULES: Rule[] = [frontmatterTypes, personProfile, activeVariants, applications, answers, coverLetterLint, docsConsistency, docCommands, ownCopies, trackedFiles];

function rootProblem(root: string): string | undefined {
  try {
    const entry = statSync(root, { throwIfNoEntry: false });
    if (!entry) return `${root}: Factloom root does not exist`;
    if (!entry.isDirectory()) return `${root}: Factloom root is not a directory`;
    // Empty checkouts, demos, and exported trials all have people/; they do not all have Git or AGENTS.md.
    if (!statSync(join(root, "people"), { throwIfNoEntry: false })?.isDirectory()) {
      return `${root}: not a Factloom root; pass the directory containing people/, not its parent or a person folder`;
    }
  } catch (error) {
    return `${root}: could not inspect the Factloom root: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function buildDocs(root: string): DocEntry[] {
  const files = ["people", "custom", "shared"].flatMap((d) => walkMarkdown(join(root, d), { includeArchive: true }));
  return files.map((path): DocEntry => {
    const rel = relTo(path, root);
    try {
      const { data, body } = parse(readFileSync(path, "utf8"));
      return { path, rel, data, body };
    } catch (e) {
      return { path, rel, data: null, body: "", parseError: e instanceof Error ? e.message : String(e) };
    }
  });
}

/** Runs every registered rule over `root`; exported so tests can call it directly on a fixture. */
export async function run(root: string): Promise<{ errors: string[]; warnings: string[] }> {
  const problem = rootProblem(root);
  if (problem) return { errors: [problem], warnings: [] };
  const docs = buildDocs(root);
  const byPath = new Map(docs.map((d) => [d.path, d] as const));
  const ctx: CheckContext = { root, docs, byType: (t) => docs.filter((d) => d.data?.type === t), byPath };
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const rule of RULES) {
    const res = await rule.run(ctx);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }
  return { errors, warnings };
}

/**
 * Splits errors into those about what is being committed and those about a file left out of it: an uncommitted file
 * that is not staged. Every error starts with the path it is about. Run by the pre-commit hook, where Git's index is
 * the commit being made, so one worker's broken draft never stops another's commit.
 */
export function aboutLeftOut(errors: string[], root: string): { committing: string[]; leftOut: string[] } {
  const names = (args: string[]) => {
    const r = spawnSync("git", ["-C", root, ...args, "-z"], { encoding: "utf8", maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(`could not read what is being committed: ${r.stderr.trim()}`);
    return r.stdout.split("\0").filter(Boolean);
  };
  const staged = new Set(names(["diff", "--cached", "--no-renames", "--name-only"]));
  const out = [...names(["diff", "--no-renames", "--name-only"]), ...names(["ls-files", "--others", "--exclude-standard", "--full-name"])].filter((f) => !staged.has(f));
  const about = (error: string) => out.some((f) => error.startsWith(`${f}: `) || (f.startsWith(`${error.split(": ")[0]}/`) && ![...staged].some((s) => s.startsWith(`${error.split(": ")[0]}/`))));
  return { committing: errors.filter((e) => !about(e)), leftOut: errors.filter(about) };
}

const command: Command = {
  name: "check",
  summary: "Validate the repository's conventions (exit 1 on errors)",
  usage: "resumes check [--committing] [<root>]",
  async run(argv) {
    // Options shared by every command (such as --person) are not the root.
    const a = parseArgs(argv, ["committing"]);
    const root = a._[0] ? resolve(a._[0]) : repoRoot();
    const { errors: found, warnings } = await run(root);
    const { committing: errors, leftOut } = has(a, "committing") ? aboutLeftOut(found, root) : { committing: found, leftOut: [] };
    for (const e of leftOut) console.log(`not in this commit: ${e}`);
    for (const w of warnings) console.log(`warning: ${w}`);
    for (const e of errors) console.log(`error: ${e}`);
    console.log(`${errors.length} error(s), ${warnings.length} warning(s)`);
    return errors.length ? 1 : 0;
  },
};
export default command;
