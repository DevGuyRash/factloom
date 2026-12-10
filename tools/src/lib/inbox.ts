import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findOne, personDir, repoRoot, today } from "./repo.ts";

export type InboxEntry = { company?: string; site?: string; question: string; answer?: string; decided: string; id?: string; suggest?: string };

/** The person's inbox file (found by type; the conventional path when absent). */
export const inboxPath = (person: string, root = repoRoot()) => findOne(person, "inbox", root) ?? join(personDir(person, root), "inbox.md");

/**
 * Takes entries dated before `before` (every entry, when null) out of the inbox; Git history keeps them. One without a
 * date at its start was written by hand and leaves only with everything.
 */
export function trimInbox(person: string, before: string | null, dryRun: boolean, root = repoRoot()): number {
  const path = inboxPath(person, root);
  if (!existsSync(path)) return 0;
  const [head, ...entries] = readFileSync(path, "utf8").split(/^(?=### )/m);
  const stays = entries.filter((e) => before !== null && !(/^### (\d{4}-\d{2}-\d{2})\b/.exec(e)?.[1]! < before));
  if (stays.length < entries.length && !dryRun) writeFileSync(path, `${head.trimEnd()}\n${stays.length ? `\n${stays.join("").trimEnd()}\n` : ""}`);
  return entries.length - stays.length;
}

/** Appends one entry in the format the skill describes, unless the same question already waits there; returns the inbox path. */
export function addInboxEntry(person: string, e: InboxEntry, root = repoRoot()): string {
  const path = inboxPath(person, root);
  const text = existsSync(path) ? readFileSync(path, "utf8") : `---\ntype: inbox\nperson: ${person}\n---\n\n# Inbox\n`;
  // The same question from another form adds nothing to review.
  const asked = (e.question ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const waiting = text.split(/^### /m).slice(1).some((b) => (e.id && b.includes(`\n- Suggested id: ${e.id}\n`)) || (asked && (b.split("\n")[0].match(/"(.*)"$/)?.[1] ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === asked));
  if (waiting) return path;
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
