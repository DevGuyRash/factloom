import { flag, has, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { locked } from "../lib/queue.ts";
import { rel, resolvePerson } from "../lib/repo.ts";
import { describeWorker, listWorkers, loadWorker, partsToSettle, removeWorker, setWorker } from "../lib/workers.ts";

/** `--answer id=value`, as often as needed; an empty value takes the worker's own answer away. */
function answerFlags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i] === "--answer" ? argv[++i] : argv[i].startsWith("--answer=") ? argv[i].slice(9) : undefined;
    if (v === undefined) continue;
    const eq = v.indexOf("=");
    if (eq < 1) throw new Error("--answer takes <catalog-id>=<answer>");
    out[v.slice(0, eq).trim()] = v.slice(eq + 1).trim();
  }
  return out;
}

/** Records what each worker applies for, when a person's browsers have different profiles, roles, or pay floors. */
const command: Command = {
  name: "worker",
  summary: "What each worker (an agent in one browser) applies for, when they differ: list, set, remove",
  usage: [
    "resumes worker [list] [--person p]",
    'resumes worker set <name> [--browser "<browser and signed-in profile>"] [--resumes <variant,...>] [--answer <catalog-id>=<answer> ...] [--words "<the person\'s own words>"] [--person p]',
    "resumes worker remove <name> [--person p]",
  ].join("\n       "),
  run(argv) {
    const a = parseArgs(argv);
    const person = resolvePerson(flag(a, "person"));
    const [sub = "list", name] = a._;
    if (sub === "list") {
      const all = listWorkers(person);
      if (!all.length) console.log("every worker shares the whole search; give one its own part with `resumes worker set`");
      for (const w of all) for (const [i, line] of describeWorker(loadWorker(person, w.worker)!).entries()) console.log(`${i ? "  " : ""}${line}`);
      for (const line of partsToSettle(person)) console.log(line);
      return 0;
    }
    if (sub === "set") {
      const answers = answerFlags(argv);
      const change = {
        browser: flag(a, "browser"), words: flag(a, "words"),
        ...(has(a, "resumes") ? { resumes: (flag(a, "resumes") ?? "").split(",").map((v) => v.trim()).filter(Boolean) } : {}),
        ...(Object.keys(answers).length ? { answers } : {}),
      };
      if (!name || !Object.values(change).some((v) => v !== undefined)) throw new Error("worker set needs a name and what it applies for (--browser, --resumes, --answer, or --words)");
      console.log(rel(setWorker(person, name, change)));
      for (const line of describeWorker(loadWorker(person, name)!)) console.log(`  ${line}`);
      return 0;
    }
    if (sub === "remove") {
      if (!name) throw new Error("worker remove needs a name");
      console.log(removeWorker(person, name) ? `removed ${name}: it takes whatever no other worker was given` : `${name} has no part of its own`);
      return 0;
    }
    console.error(`unknown worker subcommand ${sub}`);
    return 2;
  },
};
export default locked(command, ([sub]) => sub === "set" || sub === "remove");
