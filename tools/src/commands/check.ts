// Validate the repository's conventions: `resumes check [root]`. Exit 1 on errors. Each rule is
// a small module in tools/src/checks/, registered below; this command only walks the Markdown
// docs once and runs every rule over that shared context.
import { parseArgs } from "../lib/args.ts";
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
import trackedFiles from "../checks/tracked-files.ts";

/** Registered in the order the Python checker ran them; tracked-files last (it shells out to git). */
const RULES: Rule[] = [frontmatterTypes, personProfile, activeVariants, applications, answers, coverLetterLint, docsConsistency, docCommands, trackedFiles];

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

const command: Command = {
  name: "check",
  summary: "Validate the repository's conventions (exit 1 on errors)",
  usage: "resumes check [<root>]",
  async run(argv) {
    // Options shared by every command (such as --person) are not the root.
    const root = parseArgs(argv)._[0];
    const { errors, warnings } = await run(root ? resolve(root) : repoRoot());
    for (const w of warnings) console.log(`warning: ${w}`);
    for (const e of errors) console.log(`error: ${e}`);
    console.log(`${errors.length} error(s), ${warnings.length} warning(s)`);
    return errors.length ? 1 : 0;
  },
};
export default command;
