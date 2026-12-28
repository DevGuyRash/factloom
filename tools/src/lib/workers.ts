import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { catalogEntry, loadAnswers, loadCatalog, loadKeptAnswers, sessionAnswersPath, type Answer } from "./catalog.ts";
import { readDoc, writeDoc } from "./frontmatter.ts";
import { personDir, repoRoot, today } from "./repo.ts";
import { LEAVE_QUESTIONS } from "./schema.ts";
import { WORKER, workerOf } from "./runlog.ts";

/**
 * What one worker applies for, when a person's browsers are not interchangeable: another signed-in profile, another
 * kind of role, another pay floor. A worker without one takes whatever no other worker was given.
 */
export type WorkerDoc = {
  type: "worker"; person: string; worker: string;
  /** The browser and the signed-in profile in it. */
  browser?: string;
  /** The active resume variants it applies with; its searches and unfinished applications are the ones for these. */
  resumes?: string[];
  /** Answers that differ from the person's others while this worker applies, by catalog id. */
  answers?: Record<string, string>;
  updated: string;
};

const workersDir = (person: string, root: string) => join(personDir(person, root), "workers");
export function workerPath(person: string, worker: string, root = repoRoot()): string {
  if (!WORKER.test(worker)) throw new Error(`worker "${worker}" must be a short lowercase name starting with a letter, such as chrome or brave-codex`);
  return join(workersDir(person, root), `${worker}.md`);
}

export function loadWorker(person: string, worker: string | undefined, root = repoRoot()): { path: string; data: WorkerDoc; body: string } | null {
  if (!worker) return null;
  const path = workerPath(person, worker, root);
  return existsSync(path) ? { path, ...readDoc<WorkerDoc>(path) } : null;
}

export function listWorkers(person: string, root = repoRoot()): WorkerDoc[] {
  const dir = workersDir(person, root);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => readDoc<WorkerDoc>(join(dir, f)).data) : [];
}

const activeVariants = (person: string, root: string) => {
  const dir = join(personDir(person, root), "resumes", "active");
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
};

export type WorkerChange = { browser?: string; resumes?: string[]; answers?: Record<string, string>; words?: string };

/** Records or changes what a worker applies for. An empty list or answer takes that part away again. */
export function setWorker(person: string, worker: string, change: WorkerChange, root = repoRoot()): string {
  const path = workerPath(person, worker, root);
  const active = activeVariants(person, root), unknown = (change.resumes ?? []).filter((v) => !active.includes(v));
  if (unknown.length) throw new Error(`no active resume ${unknown.join(", ")} (active: ${active.join(", ") || "none"})`);
  const catalog = new Map(loadCatalog(root).map((e) => [e.id, e]));
  const session = loadAnswers(sessionAnswersPath(person, root)), kept = loadKeptAnswers(person, root);
  for (const id of Object.keys(change.answers ?? {})) {
    const entry = catalogEntry(catalog, id);
    if (!entry) throw new Error(`no question ${id} in the onboarding catalog`);
    // Leave to act and the plan's allowance are the person's, for every worker alike, and private answers stay in their git-ignored files.
    if (LEAVE_QUESTIONS.has(id) || id === "prefs.usage-limit" || entry.local || session.get(id)?.local || kept.get(id)?.local) throw new Error(`${id} is the same for every worker: record it with onboarding answer`);
  }
  const before = loadWorker(person, worker, root);
  const answers = Object.fromEntries(Object.entries({ ...before?.data.answers, ...change.answers }).filter(([, v]) => v.trim()));
  const resumes = change.resumes ?? before?.data.resumes ?? [], browser = change.browser ?? before?.data.browser;
  const data: WorkerDoc = {
    type: "worker", person, worker, ...(browser ? { browser } : {}), ...(resumes.length ? { resumes } : {}),
    ...(Object.keys(answers).length ? { answers } : {}), updated: today(),
  };
  const words = change.words?.replace(/\s+/g, " ").trim();
  mkdirSync(workersDir(person, root), { recursive: true });
  writeDoc(path, data, `${before?.body ?? `\n# Worker ${worker}\n\nWhat this worker applies for, in the person's own words. Managed by \`resumes worker\`.\n\n`}${words ? `- ${today()}: "${words}"\n` : ""}`);
  return path;
}

/** The assignment in the lines `run start` and the batch prompt open with. */
export function describeWorker(w: { data: WorkerDoc; body: string }): string[] {
  const { data } = w;
  const words = [...w.body.matchAll(/^- (\d{4}-\d{2}-\d{2}: ".*")$/gm)].map((m) => m[1]);
  return [
    `${data.worker} applies ${[...(data.browser ? [`in ${data.browser}`] : []), data.resumes ? `only with ${data.resumes.join(", ")}` : "with every resume no other worker was given"].join(", ")}`,
    ...Object.entries(data.answers ?? {}).map(([id, v]) => `its own answer to ${id}: ${v}`),
    ...words.slice(-3).map((q) => `the person, ${q}`),
  ];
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

/** What a posting, an application, or a search says about whose it is: the resume it goes out with, or who found it. */
export type Belongs = { resume?: string; for?: string };

/**
 * Which work is this worker's. A resume given to a worker makes everything that goes out with it that worker's; before
 * a resume is chosen, so does having found it. The rest is for the workers without a part, or for anyone once every
 * active resume has a worker of its own.
 */
export function partOf(person: string, worker: string | undefined, root = repoRoot()): (work: Belongs) => boolean {
  const given = listWorkers(person, root).filter((w) => w.resumes?.length), own = given.find((w) => w.worker === worker);
  const shared = activeVariants(person, root).some((v) => !given.some((w) => w.resumes!.includes(v)));
  return (work) => {
    const owners = given.filter((w) => (work.resume ? w.resumes!.includes(work.resume) : w.worker === work.for));
    return owners.length ? !!own && owners.includes(own) : !own || !shared;
  };
}

/** The worker's name when it has a part of its own, to write on what it finds. */
export const finder = (person: string, worker: string | undefined, root = repoRoot()): string | undefined => (loadWorker(person, worker, root)?.data.resumes ? worker : undefined);

/** Takes a worker's own part away: it shares the whole search again, and what it found is anyone's. */
export function removeWorker(person: string, worker: string, root = repoRoot()): boolean {
  if (!loadWorker(person, worker, root)) return false;
  rmSync(workerPath(person, worker, root));
  return true;
}

/** This session's answers as they hold for a worker: its own ones ahead of the shared ones. */
export function sessionAnswers(person: string, root = repoRoot(), worker: string | undefined = workerOf()): Map<string, Answer> {
  const answers = loadAnswers(sessionAnswersPath(person, root));
  for (const [id, answer] of Object.entries(loadWorker(person, worker, root)?.data.answers ?? {})) {
    answers.set(id, { ...(answers.get(id) ?? { id, policy: "confirm" }), answer: String(answer), source: `worker ${worker}` } as Answer);
  }
  return answers;
}
