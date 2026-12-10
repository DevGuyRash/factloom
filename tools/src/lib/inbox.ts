import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findOne, personDir, repoRoot, today } from "./repo.ts";

export type InboxEntry = { company?: string; site?: string; question: string; answer?: string; decided: string; id?: string; suggest?: string };

/** The person's inbox file (found by type; the conventional path when absent). */
export const inboxPath = (person: string, root = repoRoot()) => findOne(person, "inbox", root) ?? join(personDir(person, root), "inbox.md");

/** Appends one entry in the format the skill describes; returns the inbox path. */
export function addInboxEntry(person: string, e: InboxEntry, root = repoRoot()): string {
  const path = inboxPath(person, root);
  const text = existsSync(path) ? readFileSync(path, "utf8") : `---\ntype: inbox\nperson: ${person}\n---\n\n# Inbox\n`;
  const entry = [
    `### ${today()} ${e.company ?? "unknown company"} (${e.site ?? "unknown site"}): "${e.question}"`,
    `- Answer used: ${e.answer ?? "held for the person"}`,
    `- Decided by: ${e.decided}`,
    `- Suggested id: ${e.id ?? "new"}`,
    `- Suggestion: ${e.suggest ?? "add to catalog"}`,
  ].join("\n");
  writeFileSync(path, `${text.replace(/\s*$/, "")}\n\n${entry}\n`);
  return path;
}
