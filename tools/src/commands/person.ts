import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listApplications } from "../lib/applications.ts";
import { flag, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { peek } from "../lib/frontmatter.ts";
import { findByType, findOne, listPeople, personDir, rel, resolvePerson, today } from "../lib/repo.ts";
import { calendarDate } from "../lib/when.ts";
import { renderTemplate } from "../lib/templates.ts";
import { slugify } from "../lib/text.ts";

/**
 * Adds the person's own words to the profile's standing instruction, verbatim and dated, so every later activation
 * and the automation prompt read what the person said and nothing an agent made of it. Returns the profile path.
 */
export function addInstruction(person: string, words: string, on: string, via?: string): string {
  const path = findOne(person, "profile");
  if (!path) throw new Error(`no profile for ${person}`);
  const text = readFileSync(path, "utf8");
  const heading = /^## Standing instruction[ \t]*$/m;
  const line = `- ${on}${via ? ` (${via})` : ""}: "${words.replace(/\s+/g, " ").trim()}"`;
  let next: string;
  if (!heading.test(text)) next = `${text.trimEnd()}\n\n## Standing instruction\n\n${line}\n`;
  else {
    // The section runs to the next heading of its level; the new quote goes at its end, after the earlier ones.
    const start = text.search(heading);
    const rest = text.slice(start);
    const nextHeading = rest.slice(1).search(/^## /m);
    const end = nextHeading < 0 ? text.length : start + 1 + nextHeading;
    const section = text.slice(start, end).trimEnd();
    next = `${text.slice(0, start)}${section}\n${section.endsWith("-->") || /instruction[ \t]*$/.test(section) ? "\n" : ""}${line}\n${end < text.length ? `\n${text.slice(end)}` : ""}`;
  }
  writeFileSync(path, next);
  return path;
}

/** Starts a person from the templates, lists everyone with their state, or records the person's standing instruction. */
const command: Command = {
  name: "person",
  summary: "List people, or create one from the templates (profile, answers, inbox, evidence, starter facts.yaml)",
  usage: 'resumes person [list] | person new "Full Name" [--email E] [--phone P] [--location L] [--link URL ...] | person instruct "<the person\'s own words>" [--on YYYY-MM-DD] [--via "<where they said it>"] [--person p]',
  run(argv) {
    const a = parseArgs(argv);
    if ((a._[0] ?? "list") === "list") {
      for (const p of listPeople()) {
        const profile = findOne(p, "profile");
        const fm = profile ? peek(profile) : null;
        const variants = findByType(join(personDir(p), "resumes", "active"), "resume-guide").length;
        console.log(`${p.padEnd(18)} apply: ${String(fm?.apply ?? "?").padEnd(9)} variants: ${variants}  applications: ${listApplications(p).length}`);
      }
      return 0;
    }
    if (a._[0] === "instruct") {
      // Only the person's words go here: an agent's reading of them goes in the run log.
      const words = a._.slice(1).join(" ").trim();
      if (!words) { console.error('person instruct needs the person\'s own words, quoted exactly'); return 2; }
      const on = flag(a, "on") ?? today();
      if (!calendarDate(on)) throw new Error("--on takes a real YYYY-MM-DD date");
      const person = resolvePerson(flag(a, "person"));
      console.log(`${rel(addInstruction(person, words, on, flag(a, "via")))}: standing instruction recorded; the next batch reads it there. When it changes what the person approves, give the schedule its prompt again (template batch-prompt or automation-prompt)`);
      return 0;
    }
    if (a._[0] !== "new" || !a._[1]) { console.error(command.usage); return 2; }
    const name = a._.slice(1).join(" ");
    const person = slugify(name);
    const dir = personDir(person);
    if (existsSync(dir)) { console.error(`people/${person} already exists`); return 1; }
    const links = argv.flatMap((v, i) => (argv[i - 1] === "--link" ? [v] : []));
    const ctx = { person, name, email: flag(a, "email"), phone: flag(a, "phone"), location: flag(a, "location"), links, date: today() };
    mkdirSync(join(dir, "resumes", "active"), { recursive: true });
    for (const [tpl, file] of [["profile", "profile.md"], ["answers", "answers.md"], ["inbox", "inbox.md"], ["evidence", "evidence.md"]] as const) {
      writeFileSync(join(dir, file), renderTemplate(tpl, ctx, person));
    }
    mkdirSync(join(dir, "resumes", "source", "variants"), { recursive: true });
    writeFileSync(join(dir, "resumes", "source", "facts.yaml"), renderTemplate("facts.yaml", ctx, person));
    console.log(`created ${rel(dir)} (apply: disabled until the person wants applications run)`);
    console.log(`next: put their resumes (any format) in drop/ and run \`./resumes import --person ${person}\`, or build one with them from scratch; the job-application skill's intake reference has the steps`);
    return 0;
  },
};
export default command;
