import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { catalogEntry, loadAnswers, loadCatalog, sessionAnswersPath, type Answer } from "./catalog.ts";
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
export const workerPath = (person: string, worker: string, root = repoRoot()) => join(workersDir(person, root), `${worker}.md`);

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
  if (!WORKER.test(worker)) throw new Error(`worker "${worker}" must be a short lowercase name starting with a letter, such as chrome or brave-codex`);
  const active = activeVariants(person, root), unknown = (change.resumes ?? []).filter((v) => !active.includes(v));
  if (unknown.length) throw new Error(`no active resume ${unknown.join(", ")} (active: ${active.join(", ") || "none"})`);
  const catalog = new Map(loadCatalog(root).map((e) => [e.id, e]));
  for (const id of Object.keys(change.answers ?? {})) {
    const entry = catalogEntry(catalog, id);
    if (!entry) throw new Error(`no question ${id} in the onboarding catalog`);
    // Leave to act is the person's, for every worker alike, and private answers stay in their git-ignored files.
    if (LEAVE_QUESTIONS.has(id) || entry.local) throw new Error(`${id} is the same for every worker: record it with onboarding answer`);
  }
  const before = loadWorker(person, worker, root);
  const answers = Object.fromEntries(Object.entries({ ...before?.data.answers, ...change.answers }).filter(([, v]) => v.trim()));
  const resumes = change.resumes ?? before?.data.resumes ?? [], browser = change.browser ?? before?.data.browser;
  const data: WorkerDoc = {
    type: "worker", person, worker, ...(browser ? { browser } : {}), ...(resumes.length ? { resumes } : {}),
    ...(Object.keys(answers).length ? { answers } : {}), updated: today(),
  };
  const words = change.words?.replace(/\s+/g, " ").trim();
  const path = workerPath(person, worker, root);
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
 * Which resumes' work is this worker's: the ones it was given, or, without any, the ones no other worker was. Work
 * without a resume yet is anyone's.
 */
export function resumesOf(person: string, worker: string | undefined, root = repoRoot()): (variant: string | undefined) => boolean {
  const all = listWorkers(person, root), own = all.find((w) => w.worker === worker)?.resumes;
  const others = new Set(all.flatMap((w) => (w.worker === worker ? [] : w.resumes ?? [])));
  return (variant) => !variant || (own ? own.includes(variant) : !others.has(variant));
}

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
