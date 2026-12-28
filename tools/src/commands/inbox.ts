import { existsSync, readFileSync } from "node:fs";
import { flag, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { addInboxEntry, inboxPath } from "../lib/inbox.ts";
import { rel, resolvePerson } from "../lib/repo.ts";

/** Adds and lists inbox entries in the one format the skill describes. */
const command: Command = {
  name: "inbox",
  summary: "List inbox entries or add one (new questions and suggestions for the person's review)",
  usage: 'resumes inbox [list] [--person p] | inbox add --company X --site S --question "..." --answer "..." [--decided person|derived:<source>] [--id <catalog-id>] [--suggest "..."] [--person p]',
  run(argv) {
    const a = parseArgs(argv);
    const person = resolvePerson(flag(a, "person"));
    const path = inboxPath(person);
    const text = existsSync(path) ? readFileSync(path, "utf8") : `---\ntype: inbox\nperson: ${person}\n---\n\n# Inbox\n`;
    if ((a._[0] ?? "list") === "list") {
      const entries = text.split(/^### /m).slice(1).map((b) => b.split("\n")[0]);
      console.log(entries.length ? entries.map((e) => `- ${e}`).join("\n") : "inbox is empty");
      return 0;
    }
    if (a._[0] !== "add") { console.error(command.usage); return 2; }
    const q = flag(a, "question");
    if (!q) { console.error("--question is required"); return 2; }
    // A held question is the person's to decide; an answer that went out says where it came from.
    const answer = flag(a, "answer");
    const held = !answer || /^held\b/i.test(answer);
    const decided = flag(a, "decided") ?? (held ? "person" : undefined);
    if (!decided) { console.error("an answer that was used needs --decided person|derived:<source>, saying where it came from"); return 2; }
    const r = addInboxEntry(person, { company: flag(a, "company"), site: flag(a, "site"), question: q, answer, decided, id: flag(a, "id"), suggest: flag(a, "suggest") });
    console.log(r.added ? `added to ${rel(r.path)}` : `not added: the same question with the same answer already waits in ${rel(r.path)}`);
    return 0;
  },
};
export default command;
