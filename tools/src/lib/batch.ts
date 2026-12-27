import { readDoc } from "./frontmatter.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { repoRoot } from "./repo.ts";
import { currentRun, endedBatch, logLines, logWorker, workerOf, type RunLogDoc } from "./runlog.ts";
import { dayFull } from "./usage.ts";

/**
 * What one conversation works before a fresh one takes over. A model is sent its whole conversation again at every
 * step, so a run that stays in one conversation pays more for each application than for the one before; the records
 * hold everything the next conversation needs. `run start` opens a batch and `run end` closes it.
 */
export type Batch = { submitted: number; held: number; skipped: number; minutes: number; full: string | null };

/**
 * The batch a worker's `run start` opened, or null when none is open. It is full once `batch_applications` were
 * submitted or held in it, or `batch_minutes` have passed; skipped postings cost little and don't count.
 */
export function currentBatch(person: string, worker: string | undefined = workerOf(), root = repoRoot(), now = Date.now()): Batch | null {
  const path = currentRun(person, root, worker);
  if (!path) return null;
  const { data, body } = readDoc<RunLogDoc>(path);
  if (!data.batch_started) return null;
  const since = Date.parse(data.batch_started);
  const lines = logLines(body).filter((l) => Date.parse(l.at) >= since);
  const count = (kind: string) => lines.filter((l) => l.kind === kind).length;
  const batch = { submitted: count("applied"), held: count("held"), skipped: count("skipped"), minutes: Math.floor((now - since) / 60000) };
  const cfg = loadPipelineConfig(root);
  const finished = batch.submitted + batch.held;
  const full = cfg.batch_applications > 0 && finished >= cfg.batch_applications ? `${finished} applications finished`
    : cfg.batch_minutes > 0 && batch.minutes >= cfg.batch_minutes ? `${batch.minutes} minutes` : null;
  return { ...batch, full };
}

export const batchCounts = (b: Batch) => `${b.submitted} submitted, ${b.held} held, ${b.skipped} skipped in ${b.minutes} min`;

/** What to do at the end of a full batch, or at the person's limit for the day; null while there is room for more. */
export function batchOver(person: string, worker: string | undefined, root = repoRoot()): string | null {
  const limit = dayFull(person, root);
  if (limit !== null) return `their limit of ${limit} applications a day is reached (prefs.usage-limit): record what is already sent, then \`run end\` and report. The next batch starts tomorrow.`;
  let owner = worker;
  try { owner = logWorker(person, worker, root); } catch { /* several are at work and none was named: no batch to speak of */ }
  if (endedBatch(person, owner, root)) return "this batch has ended: report and stop here. `run start` opens the next one, in a fresh conversation (the skill's \"Batches\").";
  const batch = currentBatch(person, owner, root);
  if (!batch?.full) return null;
  return `this batch is complete (${batch.full}): finish what you have in hand, then \`run end\` and report. The next batch starts in a fresh conversation (the skill's "Batches").`;
}
