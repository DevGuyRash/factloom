import { existsSync, statSync } from "node:fs";
import { basename } from "node:path";
import { sessionAnswersPath } from "./catalog.ts";
import { peek, readDoc } from "./frontmatter.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { rel, repoRoot, today } from "./repo.ts";
import { listRuns, logLines, summarySent, workerRuns } from "./runlog.ts";
import { pendingSnapshot } from "./stats.ts";
import { addDays, answerLookup, unclearLeave } from "./holds.ts";
import { approvalAdvice, approvalOpen } from "./standing.ts";
import { describeWorker, listWorkers, loadWorker, othersParts, partOf, partsToSettle } from "./workers.ts";
import { worklist } from "./worklist.ts";

export const clock = (d: Date) => d.toLocaleString("en-CA", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/** When a worker's latest run log was last written, or null before its first activation. */
export function lastActivity(person: string, worker: string | undefined, root = repoRoot()): number | null {
  const latest = workerRuns(person, worker, root).at(-1);
  return latest ? statSync(latest).mtimeMs : null;
}

/** When any worker last logged `mail checked` today or on the last day anyone worked, or null. */
function mailChecked(runs: string[]): number | null {
  const at = runs.slice(-4).flatMap((p) => logLines(readDoc(p).body)).filter((l) => l.kind === "note" && /^mail checked\b/i.test(l.text)).map((l) => Date.parse(l.at));
  return at.length ? Math.max(...at) : null;
}

/** When the leads are worth another look, once a batch of this worker logged them exhausted and nothing is left to work; null when there is work. */
export function restUntil(person: string, worker: string | undefined, root = repoRoot()): Date | null {
  const notes = workerRuns(person, worker, root).slice(-2).flatMap((p) => logLines(readDoc(p).body)).filter((l) => l.kind === "note" && /^leads exhausted\b/i.test(l.text));
  const until = notes.length ? Date.parse(notes.at(-1)!.at) + loadPipelineConfig(root).leads_rest_minutes * 60000 : 0;
  return until > Date.now() && !worklist(person, { worker, all: true }, root).items.length ? new Date(until) : null;
}

/**
 * What an activation needs to pick the run up, in a few lines: the state `status` covers, reduced to counts and the
 * few items that cannot wait, so a scheduled activation does not re-read the skill and the records to find its place.
 */
export function activationBrief(person: string, since: number | null, root = repoRoot(), worker?: string): string {
  const s = pendingSnapshot(person, root);
  const lines: string[] = [];
  const own = loadWorker(person, worker, root), setups = listWorkers(person, root), others = othersParts(person, worker, root);
  const mine = partOf(person, worker, root);
  const given = answerLookup(person, root, worker);
  if (own) lines.push(...describeWorker(own, root));
  else if (setups.length) lines.push(`${worker ?? "this worker"} has no setup: when the person meant ${setups.map((w) => (w.browser ? `${w.worker} (${w.browser})` : w.worker)).join(" or ")}, run end and start under that name`);
  if (others) lines.push(others);
  lines.push(...partsToSettle(person, root));
  const kinds = [...new Set(s.held.map((h) => h.kind ?? "unsorted"))].map((k) => `${k} ${s.held.filter((h) => (h.kind ?? "unsorted") === k).length}`);
  if (approvalOpen(person, root)) lines.push(`first: nothing can be sent until consent.standing-approval is answered; ${approvalAdvice(person, root)}`);
  const unclear = unclearLeave(given);
  if (unclear.length) lines.push(`first: record whether these answers let you go ahead (onboarding answer <id> "<their words>" --grants yes|no): ${unclear.join(", ")}`);
  for (const c of s.submitClicked.filter((c) => mine(c.work)).slice(0, 3)) lines.push(`first: ${c.company} — ${c.role} was clicked but never recorded; check the site, never resend`);
  for (const i of s.interviews.filter((i) => i.ms > Date.now()).slice(0, 3)) lines.push(`${i.ms - Date.now() < 86400000 ? "first: " : ""}interview ${i.when}: ${i.company} — ${i.role}`);
  const runs = listRuns(person, root), first = !runs.some((p) => basename(p).startsWith(today())), mail = mailChecked(runs), rest = restUntil(person, worker, root);
  if (!summarySent(person, root)) lines.push('the day\'s summary has not gone out: once its hour has come, the daily steps (the skill\'s references/coordinating.md, "Once a day")');
  const sharing = [...new Set(runs.slice(-6).map((p) => peek(p)?.worker as string | undefined))].filter((w) => w && w !== worker);
  if (first && sharing.length && !setups.length) lines.push(`${sharing.join(", ")} works the same search: when the person wants this browser for something else, record it in their words before going on (worker set)`);
  if (rest) lines.push(`first: nothing is left to work, and the last batch found the leads exhausted: unless the person added something, run end now; the leads are worth another look after ${clock(rest)}`);
  const due = [...s.held, ...s.pendingSteps].filter((x) => x.due).length;
  const soon = addDays(today(), loadPipelineConfig(root).closing_soon_days);
  for (const x of [...s.held, ...s.pendingSteps].filter((x) => x.due && x.due.slice(0, 10) <= soon).sort((x, y) => x.due!.localeCompare(y.due!)).slice(0, 3)) lines.push(`due ${x.due}: ${x.company} — ${x.role}`);
  lines.push(`queue ${s.queueOpen} open; searches due ${s.searchesDue}; to work again now ${s.held.filter((h) => h.ready).length} of ${s.held.length} held${kinds.length ? ` (${kinds.join(", ")})` : ""}; sent with a step pending ${s.pendingSteps.length}; with a deadline ${due}; follow-ups due ${s.followupsDue.length}; inbox ${s.inboxCount}`);
  if (s.unreadable.length) lines.push(`unreadable records ${s.unreadable.length}: run status`);
  const answers = sessionAnswersPath(person, root);
  if (!existsSync(answers)) lines.push("no session answers: onboarding start");
  else if (since !== null && statSync(answers).mtimeMs > since) lines.push(`the person's answers changed since the last batch: read ${rel(answers, root)}`);
  lines.push(mail === null ? "mail: not checked yet" : `mail: last checked ${clock(new Date(mail))}`);
  return lines.map((l) => `  ${l}`).join("\n");
}
