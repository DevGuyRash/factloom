import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { answerPolicy, catalogEntry, loadAnswers, loadCatalog, loadKeptAnswers, sessionAnswersPath, type Answer } from "./catalog.ts";
import { readDoc, writeDoc } from "./frontmatter.ts";
import { personDir, rel, repoRoot, today } from "./repo.ts";
import { hostOf } from "./scam.ts";
import { LEAVE_QUESTIONS, isSensitiveAnswer } from "./schema.ts";
import { WORKER, workerOf } from "./runlog.ts";

/** A worker's own answers, by catalog id: the ones in place of the person's shared answer, and what it adds to one. */
type Own = { answers: Record<string, string>; also: Record<string, string> };

/**
 * What one worker does differently, when a person's agents are not interchangeable: another signed-in profile, other
 * sites, another kind of role, another pay floor. The rest is shared. A worker without a setup takes what is left.
 */
export type WorkerDoc = {
  type: "worker"; person: string; worker: string;
  /** The browser and the signed-in profile in it. */
  browser?: string;
  /** The job sites whose searches it runs, by name or address. */
  sites?: string[];
  /** The active resume variants it applies with; its searches and unfinished applications are the ones for these. */
  resumes?: string[];
  /** What is kept out of Git, in the `.local.md` file beside this one: the ids of its own answers, and `words` for the person's words. */
  private?: string[];
  updated: string;
} & Partial<Own>;

/** A setup with its own answers together, private ones included; `missing` names what is private and not on this computer. */
export type Worker = { path: string; data: WorkerDoc; body: string; own: Own; privatePath: string; missing: string[] };

const WORDS = "words", SAID = /^- \d{4}-\d{2}-\d{2}: ".*"\n?/gm;
const workersDir = (person: string, root: string) => join(personDir(person, root), "workers");
export function workerPath(person: string, worker: string, root = repoRoot()): string {
  if (!WORKER.test(worker)) throw new Error(`worker "${worker}" must be a short lowercase name starting with a letter, such as chrome or brave-codex`);
  return join(workersDir(person, root), `${worker}.md`);
}

export function loadWorker(person: string, worker: string | undefined, root = repoRoot()): Worker | null {
  if (!worker) return null;
  const path = workerPath(person, worker, root), privatePath = path.replace(/\.md$/, ".local.md");
  if (!existsSync(path)) return null;
  const doc = readDoc<WorkerDoc>(path), kept = existsSync(privatePath) ? readDoc<Partial<Own>>(privatePath) : { data: {} as Partial<Own>, body: "" };
  // Only what the setup names as private counts: this computer's private file can be older than the setup Git brought.
  const named = (from?: Record<string, string>) => Object.fromEntries((doc.data.private ?? []).filter((id) => from?.[id]).map((id) => [id, String(from![id])]));
  const own = { answers: { ...doc.data.answers, ...named(kept.data.answers) }, also: { ...doc.data.also, ...named(kept.data.also) } };
  return { path, ...doc, own, privatePath, missing: (doc.data.private ?? []).filter((id) => (id === WORDS ? !kept.body.match(SAID) : !(id in own.answers) && !(id in own.also))) };
}

export function listWorkers(person: string, root = repoRoot()): WorkerDoc[] {
  const dir = workersDir(person, root);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md") && !f.endsWith(".local.md")).sort().map((f) => readDoc<WorkerDoc>(join(dir, f)).data) : [];
}

const activeVariants = (person: string, root: string) => {
  const dir = join(personDir(person, root), "resumes", "active");
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
};

export type WorkerChange = {
  browser?: string; sites?: string[]; resumes?: string[]; words?: string;
  /** Its own answers; an empty one takes it away again. `adds` puts the text beside the shared answer instead of in its place. */
  answers?: { id: string; text: string; adds?: boolean }[];
  /** Keeps the answers given here, and the person's words, out of Git. */
  keepPrivate?: boolean;
};

/** Records or changes a worker's setup. An empty list or answer takes that part away again. */
export function setWorker(person: string, worker: string, change: WorkerChange, root = repoRoot()): string {
  const path = workerPath(person, worker, root);
  const active = activeVariants(person, root), unknown = (change.resumes ?? []).filter((v) => !active.includes(v));
  if (unknown.length) throw new Error(`no active resume ${unknown.join(", ")} (active: ${active.join(", ") || "none"})`);
  const catalog = new Map(loadCatalog(root).map((e) => [e.id, e]));
  const session = loadAnswers(sessionAnswersPath(person, root)), kept = loadKeptAnswers(person, root);
  const before = loadWorker(person, worker, root);
  const own: Own = { answers: { ...before?.own.answers }, also: { ...before?.own.also } }, secret = new Set(before?.data.private);
  for (const { id, text, adds } of change.answers ?? []) {
    const entry = catalogEntry(catalog, id);
    if (!entry) throw new Error(`no question ${id} in the onboarding catalog: add it in the same command with --ask "<the question worded for any employer>"`);
    const keptPrivately = !!(entry.local || session.get(id)?.local || kept.get(id)?.local), sensitive = isSensitiveAnswer(id);
    // Leave to act and the plan's allowance are the person's, for every worker alike, and so is what they keep private about themselves.
    if (LEAVE_QUESTIONS.has(id) || id === "prefs.usage-limit" || (keptPrivately && sensitive)) throw new Error(`${id} is the same for every worker: record it with onboarding answer`);
    if (change.keepPrivate && id === "prefs.min-fit") throw new Error(`${id} is a setting that score prints: give it without --private`);
    // An addition goes on whatever the worker already has of its own, so nothing the person said before is lost.
    const place = adds && id in own.answers ? "answers" : adds ? "also" : "answers", earlier = adds ? own[place][id] : undefined;
    delete own.answers[id];
    delete own.also[id];
    if (!text) secret.delete(id);
    else {
      own[place][id] = earlier && earlier !== text ? `${earlier}; ${text}` : text;
      if (change.keepPrivate || keptPrivately || sensitive) secret.add(id);
    }
  }
  const split = (from: Record<string, string>, hidden: boolean) => Object.fromEntries(Object.entries(from).filter(([id]) => secret.has(id) === hidden));
  const some = <T extends object>(key: string, value: T | undefined) => (value && Object.keys(value).length ? { [key]: value } : {});
  const browser = change.browser ?? before?.data.browser;
  const words = change.words?.replace(/\s+/g, " ").trim(), said = words ? `- ${today()}: "${words}"\n` : "";
  const privatePath = path.replace(/\.md$/, ".local.md");
  let body = before?.body ?? `\n# Worker ${worker}\n\nWhat this worker applies for, in the person's own words. Managed by \`resumes worker\`.\n\n`;
  mkdirSync(workersDir(person, root), { recursive: true });
  // The person's words can quote a private answer, whichever command brought them: once a setup keeps one, it keeps them all there.
  if (change.keepPrivate || secret.size || existsSync(privatePath)) {
    const there = existsSync(privatePath) ? readDoc(privatePath).body : `\n# Worker ${worker}: kept out of Git\n\n`, all = `${there}${(body.match(SAID) ?? []).join("")}${said}`;
    writeDoc(privatePath, { type: "worker-private", person, worker, ...some("answers", split(own.answers, true)), ...some("also", split(own.also, true)) }, all);
    body = body.replace(SAID, "");
    if (all.match(SAID)) secret.add(WORDS);
  } else body += said;
  const data = {
    type: "worker", person, worker, ...(browser ? { browser } : {}), ...some("sites", change.sites ?? before?.data.sites), ...some("resumes", change.resumes ?? before?.data.resumes),
    ...some("answers", split(own.answers, false)), ...some("also", split(own.also, false)), ...some("private", [...secret]), updated: today(),
  };
  writeDoc(path, data, body);
  return path;
}

/** Stops a worker when what its setup keeps private is not on this computer: the shared answers in its place would be the wrong ones. */
export function requirePrivate(w: Worker | null): void {
  if (w?.missing.length) throw new Error(`what worker ${w.data.worker}'s setup keeps private is not on this computer (${w.missing.join(", ")}), and the shared answers are not its: ask the person for it (worker set ${w.data.worker} --private ${w.missing.map((id) => (id === WORDS ? '--words "..."' : `--answer ${id}="..."`)).join(" ")})`);
}

const plain = (s: string) => ` ${s.toLowerCase().replace(/(\d),(?=\d)/g, "$1").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Refuses a form's answers for a record, which Git keeps, when one after its question gives a private answer of the setup. A word as short as "yes" counts only beside its id. */
export function keepOutOfRecords(w: Worker | null, lines: string[]): void {
  for (const id of w?.data.private ?? []) {
    const value = plain(String(w!.own.answers[id] ?? w!.own.also[id] ?? ""));
    if (value.trim() && lines.some((l) => (value.length > 5 || l.includes(id)) && plain(l.replace(/^[^?]*\?/, "").replaceAll(id, "")).includes(value))) throw new Error(`worker ${w!.data.worker} keeps its answer to ${id} private: write ${id} alone in its place, without the answer`);
  }
}

/** Which part of the search a worker has to itself, if any. */
const part = (w: WorkerDoc): string => [w.resumes?.length ? `with ${w.resumes.join(", ")}` : "", w.sites?.length ? `on ${w.sites.join(", ")}` : ""].filter(Boolean).join(" ");

/** The setup in the lines `run start` and the batch prompt open with. A private answer is named, never shown. */
export function describeWorker(w: Worker, root = repoRoot()): string[] {
  const { data, own } = w, secret = data.private ?? [];
  const words = [...w.body.matchAll(/^- (\d{4}-\d{2}-\d{2}: ".*")$/gm)].map((m) => m[1]);
  const open = (from: Record<string, string>) => Object.entries(from).filter(([id]) => !secret.includes(id));
  return [
    `${data.worker} applies ${[...(data.browser ? [`in ${data.browser}`] : []), part(data) ? `only ${part(data)}` : "with every resume no other worker was given"].join(", ")}`,
    ...open(own.answers).map(([id, v]) => `its own answer to ${id}: ${v}`),
    ...open(own.also).map(([id, v]) => `besides the shared answer to ${id}: ${v}`),
    ...(secret.length ? [`private, read it there and write only the ids in records: ${rel(w.privatePath, root)} (${secret.map((id) => (id === WORDS ? "the person's words for it" : `its own answer to ${id}`)).join(", ")})`] : []),
    ...words.slice(-3).map((q) => `the person, ${q}`),
  ];
}

/** What the other workers have to themselves, for one that has no part of its own; null when there is nothing to say. */
export function othersParts(person: string, worker: string | undefined, root = repoRoot()): string | null {
  const setups = listWorkers(person, root), own = setups.find((w) => w.worker === worker), others = setups.filter((w) => w !== own && part(w));
  return others.length && !(own && part(own)) ? `${others.map((w) => `${w.worker} applies ${part(w)}`).join("; ")}: that part is not yours` : null;
}

/**
 * Where the workers' resumes and the active ones have come apart, since resumes change after a worker is given some:
 * one that is gone, and the ones no worker was given, which nobody takes when every running worker has a part.
 */
export function partsToSettle(person: string, root = repoRoot()): string[] {
  const active = activeVariants(person, root), given = listWorkers(person, root).filter((w) => w.resumes?.length);
  const left = given.length ? active.filter((v) => !given.some((w) => w.resumes!.includes(v))) : [];
  return [
    ...given.flatMap((w) => w.resumes!.filter((v) => !active.includes(v)).map((v) => `first: ${w.worker} was given ${v}, which is no longer an active resume: give it its whole list again (worker set ${w.worker} --resumes <variant,...>)`)),
    ...(left.length ? [`no worker was given ${left.join(", ")}: those are for the workers without a part. When the person's words put one with a worker that has a part, add it to that worker's list (worker set <name> --resumes <its whole list>)`] : []),
  ];
}

/**
 * What a posting, an application, or a search says about whose it is: who found or started it, the resume it goes out
 * with, and, while nobody has it yet, where it is.
 */
export type Belongs = { resume?: string; for?: string; site?: string; url?: string; source?: string };

/** An application's record as work that is somebody's. */
export const belongs = (record: { resume?: string; [key: string]: unknown }): Belongs => ({ resume: record.resume, for: record.for as string | undefined });

/** Whether something is on one of these sites, by the site's name ("LinkedIn") or address ("linkedin.com"). */
function onSite(sites: string[], { site, url, source }: Belongs): boolean {
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const said = [site, url, source].filter((s) => s !== undefined), hosts = said.flatMap((s) => hostOf(s) ?? []);
  return sites.some((s) => {
    const address = s.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    return said.some((x) => plain(x) === plain(s)) || hosts.some((h) => (address.includes(".") ? h === address || h.endsWith(`.${address}`) : h.split(".").includes(plain(s))));
  });
}

/**
 * Whose work is. What a worker with a setup found or started is its own from beginning to end, in its sign-ins,
 * wherever the form turns out to be. One thing moves it: a resume that only other workers were given, which makes it
 * theirs. What nobody with a setup found is for the workers given its resume, then for the ones given its site.
 */
export function ownership(person: string, root = repoRoot()) {
  const setups = listWorkers(person, root), covered = activeVariants(person, root).every((v) => setups.some((w) => w.resumes?.includes(v)));
  const owners = (work: Belongs): string[] => {
    const finder = setups.find((w) => w.worker === work.for);
    const here = (w: WorkerDoc) => !w.sites?.length || !(work.site || work.url || work.source) || onSite(w.sites, work);
    const sends = work.resume ? setups.filter((w) => w.resumes?.includes(work.resume!) && here(w)) : [];
    if (finder && (sends.length ? sends.includes(finder) : !work.resume || !finder.resumes?.length)) return [finder.worker];
    const its = sends.length || finder ? sends : setups.filter((w) => w.sites?.length && onSite(w.sites, work) && !(w.resumes?.length && work.resume));
    return its.map((w) => w.worker);
  };
  return {
    owners,
    /** Whether work is a worker's to take: its own, or nobody's. That is for the workers given no resumes, or for anyone once every active resume has a worker. */
    takes: (worker: string | undefined, work: Belongs): boolean => {
      const whose = owners(work);
      return whose.length ? whose.includes(worker ?? "") : covered || !setups.find((w) => w.worker === worker)?.resumes?.length;
    },
  };
}

/** Which work is this worker's. */
export function partOf(person: string, worker: string | undefined, root = repoRoot()): (work: Belongs) => boolean {
  const { takes } = ownership(person, root);
  return (work) => takes(worker, work);
}

/** Refuses a named worker what is another's to work. Whoever found something may still close it, whoever's resume it has by now. */
export function requireMine(person: string, worker: string | undefined, work: Belongs, what: string, root = repoRoot()): void {
  const whose = worker && worker !== work.for ? ownership(person, root).owners(work) : [];
  if (whose.length && !whose.includes(worker!)) throw new Error(`${what} is worker ${whose.join(" or ")}'s: leave it to that worker. On the person's word, work under its name (--worker ${whose[0]}), or take its setup away (worker remove ${whose[0]}), which leaves its work to anyone`);
}

/** The worker's name when it has a setup, to write on what it finds and starts. */
export const finder = (person: string, worker: string | undefined, root = repoRoot()): string | undefined => (loadWorker(person, worker, root) ? worker : undefined);

/** Takes a worker's setup away, its private file with it: it shares the whole search again, and what it found is anyone's. */
export function removeWorker(person: string, worker: string, root = repoRoot()): boolean {
  const own = loadWorker(person, worker, root);
  if (!own) return false;
  for (const path of [own.path, own.privatePath]) rmSync(path, { force: true });
  return true;
}

/** This session's answers as they hold for a worker: its own ones ahead of the shared ones, or beside them. `whole`: not without its private ones. */
export function sessionAnswers(person: string, root = repoRoot(), worker: string | undefined = workerOf(), whole = true): Map<string, Answer> {
  const answers = loadAnswers(sessionAnswersPath(person, root)), w = loadWorker(person, worker, root);
  if (!w) return answers;
  if (whole) requirePrivate(w);
  const catalog = new Map(loadCatalog(root).map((e) => [e.id, e]));
  const put = (id: string, answer: string, base: Answer | undefined) =>
    answers.set(id, { ...(base ?? { id, policy: answerPolicy(catalog, id) }), answer, source: `worker ${worker}`, ...(w.data.private?.includes(id) ? { local: true } : {}) });
  for (const [id, answer] of Object.entries(w.own.answers)) put(id, String(answer), answers.get(id));
  if (Object.keys(w.own.also).length) {
    const kept = loadKeptAnswers(person, root);
    for (const [id, more] of Object.entries(w.own.also)) {
      const base = [answers.get(id), kept.get(id)].find((a) => a?.answer), shared = base?.answer ?? catalogEntry(catalog, id)?.default;
      put(id, shared ? `${shared}; and for this worker: ${more}` : String(more), base);
    }
  }
  return answers;
}
