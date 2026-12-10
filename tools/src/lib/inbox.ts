import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withFileLock } from "./lock.ts";
import { findOne, personDir, repoRoot, today } from "./repo.ts";

export type InboxEntry = { company?: string; site?: string; question: string; answer?: string; decided: string; id?: string; suggest?: string };

/** The person's inbox file (found by type; the conventional path when absent). */
export const inboxPath = (person: string, root = repoRoot()) => findOne(person, "inbox", root) ?? join(personDir(person, root), "inbox.md");

/** Several workers add to one inbox, and old entries leave it: every rewrite holds this lock. */
const withInboxLock = <T>(person: string, root: string, work: () => T): T =>
  withFileLock(join(personDir(person, root), ".inbox.local.lock"), (lock) => `the inbox is busy: ${lock}; retry`, work);

/**
 * Takes entries dated before `before` (every entry, when null) out of the inbox; Git history keeps them. An entry is a
 * `### ` heading and the text under it; other sections, and entries without a date unless all go, stay where they are.
 */
export function trimInbox(person: string, before: string | null, dryRun: boolean, root = repoRoot()): number {
  const path = inboxPath(person, root);
  if (!existsSync(path)) return 0;
  return withInboxLock(person, root, () => {
    const parts = readFileSync(path, "utf8").split(/^(?=#{1,3} )/m);
    const leaves = (part: string) => {
      if (!part.startsWith("### ")) return false;
      const date = /^### (\d{4}-\d{2}-\d{2})\b/.exec(part)?.[1];
      return before === null || (date !== undefined && date < before);
    };
    const stays = parts.filter((p) => !leaves(p));
    if (stays.length < parts.length && !dryRun) writeFileSync(path, `${stays.join("").trimEnd()}\n`);
    return parts.length - stays.length;
  });
}

/** A question as compared for being the same one: case and punctuation aside, but C, C++, and C# are three. */
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();

/** Appends one entry in the format the skill describes, unless the same question with the same answer already waits there. */
export function addInboxEntry(person: string, e: InboxEntry, root = repoRoot()): { path: string; added: boolean } {
  const path = inboxPath(person, root);
  return withInboxLock(person, root, () => {
    const text = existsSync(path) ? readFileSync(path, "utf8") : `---\ntype: inbox\nperson: ${person}\n---\n\n# Inbox\n`;
    const answer = e.answer ?? "held for the person";
    const waiting = text.split(/^### /m).slice(1).some((b) =>
      plain(b.split("\n")[0].match(/"(.*)"$/)?.[1] ?? "") === plain(e.question) && plain(b.match(/^- Answer used: (.*)$/m)?.[1] ?? "") === plain(answer.split("\n")[0]));
    if (waiting) return { path, added: false };
    const entry = [
      `### ${today()} ${e.company ?? "unknown company"} (${e.site ?? "unknown site"}): "${e.question}"`,
      `- Answer used: ${answer}`,
      `- Decided by: ${e.decided}`,
      `- Suggested id: ${e.id ?? "new"}`,
      `- Suggestion: ${e.suggest ?? "add to catalog"}`,
    ].join("\n");
    writeFileSync(path, `${text.replace(/\s*$/, "")}\n\n${entry}\n`);
    return { path, added: true };
  });
}
