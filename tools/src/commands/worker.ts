import { flag, has, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { CATALOG_ID, addCustomEntry, answerPolicy, catalogEntry, loadCatalog } from "../lib/catalog.ts";
import { answerLookup } from "../lib/holds.ts";
import { locked } from "../lib/queue.ts";
import { rel, resolvePerson } from "../lib/repo.ts";
import { searchesToSettle } from "../lib/searches.ts";
import { belongs, describeWorker, listWorkers, loadWorker, ownership, partsToSettle, removeWorker, setWorker, type WorkerChange } from "../lib/workers.ts";
import { freeWaiting } from "../lib/worklist.ts";

/** `--answer id=value`, or `id+=value` to add to the shared answer, as often as needed; an empty value takes the worker's own away. */
function answerFlags(argv: string[]): NonNullable<WorkerChange["answers"]> {
  const out: NonNullable<WorkerChange["answers"]> = [];
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i] === "--answer" ? argv[++i] : argv[i].startsWith("--answer=") ? argv[i].slice(9) : undefined;
    if (v === undefined) continue;
    const eq = v.indexOf("=");
    const adds = v[eq - 1] === "+", id = v.slice(0, adds ? eq - 1 : eq).trim();
    if (eq < 1 || !id) throw new Error("--answer takes <catalog-id>=<answer>, or <catalog-id>+=<what to add to the shared answer>");
    out.push({ id, text: v.slice(eq + 1).trim(), adds });
  }
  return out;
}

/** Makes a change to a worker's setup, and frees its applications that waited on an answer this changed for it. */
function changing(person: string, name: string, change: () => void): string[] {
  const now = () => {
    const w = loadWorker(person, name), lookup = answerLookup(person, undefined, name, false);
    // A private answer this computer lacks is unknown here, whatever the shared one says.
    return { ids: w ? [...Object.keys(w.own.answers), ...Object.keys(w.own.also)] : [], given: (id: string) => (w?.missing.includes(id) ? undefined : lookup(id)), owners: ownership(person).owners };
  };
  const before = now();
  change();
  const after = now();
  return [...new Set([...before.ids, ...after.ids])].filter((id) => before.given(id)?.answer !== after.given(id)?.answer)
    .flatMap((id) => freeWaiting(person, id, after.given(id), true, (r) => [before, after].some((x) => x.owners(belongs(r)).includes(name))));
}

/** Records what each worker does differently, when a person's agents have different sign-ins, sites, roles, or goals. */
const command: Command = {
  name: "worker",
  summary: "Setups for agents at work side by side: each one's browser, sites, resumes, and own answers",
  usage: [
    "resumes worker [list] [--person p]",
    'resumes worker set <name> [--browser "<browser and signed-in profile>"] [--sites <site,...>] [--resumes <variant,...>] [--answer <catalog-id>=<answer> ...] [--answer <catalog-id>+=<addition> ...] [--ask "<a new question worded for any employer>"] [--private] [--words "<the person\'s own words>"] [--person p]',
    "resumes worker remove <name> [--person p]",
  ].join("\n       "),
  run(argv) {
    const a = parseArgs(argv, ["private"]);
    const list = (name: string) => (has(a, name) ? { [name]: (flag(a, name) ?? "").split(",").map((v) => v.trim()).filter(Boolean) } : {});
    const person = resolvePerson(flag(a, "person"));
    const [sub = "list", name] = a._;
    if (sub === "list") {
      const all = listWorkers(person);
      if (!all.length) console.log("every worker shares the whole search; give one its own part with `resumes worker set`");
      for (const w of all) for (const [i, line] of describeWorker(loadWorker(person, w.worker)!).entries()) console.log(`${i ? "  " : ""}${line}`);
      for (const line of [...partsToSettle(person), ...searchesToSettle(person)]) console.log(line);
      return 0;
    }
    if (sub === "set") {
      const answers = answerFlags(argv);
      const change = {
        browser: flag(a, "browser"), words: flag(a, "words"), ...list("resumes"), ...list("sites"),
        ...(answers.length ? { answers } : {}), ...(has(a, "private") ? { keepPrivate: true } : {}),
      };
      if (!name || !Object.values(change).some((v) => v !== undefined)) throw new Error("worker set needs a name and what it applies for (--browser, --sites, --resumes, --answer, or --words)");
      const said = !!loadWorker(person, name)?.body.match(/^- \d{4}/m);
      let path = "";
      const save = () => { path = setWorker(person, name, change); };
      const freed = changing(person, name, () => {
        if (!has(a, "ask")) return save();
        // Only a new question goes into the shared catalog. Reuse existing entries and skill templates.
        const ask = flag(a, "ask")?.trim();
        const catalog = new Map(loadCatalog().map((e) => [e.id, e])), fresh = answers.filter((x) => !catalogEntry(catalog, x.id));
        if (!ask || !answers.length || fresh.length > 1 || !fresh.every((x) => CATALOG_ID.test(x.id))) throw new Error('--ask words one new question for any employer: give it with one --answer <new lowercase dotted id>="..." that the catalog lacks');
        if (!fresh.length) return save();
        const { id } = fresh[0];
        addCustomEntry(id, ask, undefined, answerPolicy(catalog, id), save);
      });
      console.log(rel(path));
      const now = loadWorker(person, name)!;
      for (const line of describeWorker(now)) console.log(`  ${line}`);
      if (said && now.data.private?.length) console.log("note: the person's earlier words moved to the private file too; Git's history may still hold them");
      for (const line of [...freed, ...searchesToSettle(person)]) console.log(line);
      return 0;
    }
    if (sub === "remove") {
      if (!name) throw new Error("worker remove needs a name");
      let removed = false;
      const freed = changing(person, name, () => { removed = removeWorker(person, name); });
      for (const line of [removed ? `removed ${name}: it takes whatever no other worker was given` : `${name} has no part of its own`, ...freed]) console.log(line);
      return 0;
    }
    console.error(`unknown worker subcommand ${sub}`);
    return 2;
  },
};
export default locked(command, ([sub]) => sub === "set" || sub === "remove");
