import { existsSync, statSync } from "node:fs";
import { sessionAnswersPath } from "./catalog.ts";
import { rel, repoRoot } from "./repo.ts";
import { workerRuns } from "./runlog.ts";
import { pendingSnapshot } from "./stats.ts";
import { answerLookup, unclearLeave } from "./holds.ts";
import { approvalAdvice, approvalOpen } from "./standing.ts";

/** When a worker's latest run log was last written, or null before its first activation. */
export function lastActivity(person: string, worker: string | undefined, root = repoRoot()): number | null {
  const latest = workerRuns(person, worker, root).at(-1);
  return latest ? statSync(latest).mtimeMs : null;
}

/**
 * What an activation needs to pick the run up, in a few lines: the state `status` covers, reduced to counts and the
 * few items that cannot wait, so a scheduled activation does not re-read the skill and the records to find its place.
 */
export function activationBrief(person: string, since: number | null, root = repoRoot()): string {
  const s = pendingSnapshot(person, root);
  const lines: string[] = [];
  const kinds = [...new Set(s.held.map((h) => h.kind ?? "unsorted"))].map((k) => `${k} ${s.held.filter((h) => (h.kind ?? "unsorted") === k).length}`);
  if (approvalOpen(person, root)) lines.push(`first: nothing can be sent until consent.standing-approval is answered; ${approvalAdvice(person, root)}`);
  const unclear = unclearLeave(answerLookup(person, root));
  if (unclear.length) lines.push(`first: record whether these answers let you go ahead (onboarding answer <id> "<their words>" --grants yes|no): ${unclear.join(", ")}`);
  for (const c of s.submitClicked.slice(0, 3)) lines.push(`first: ${c.company} — ${c.role} was clicked but never recorded; check the site, never resend`);
  for (const i of s.interviews.filter((i) => i.ms > Date.now()).slice(0, 3)) lines.push(`interview ${i.when}: ${i.company} — ${i.role}`);
  const due = [...s.held, ...s.pendingSteps].filter((x) => x.due).length;
  lines.push(`queue ${s.queueOpen} open; searches due ${s.searchesDue}; to work again now ${s.held.filter((h) => h.ready).length} of ${s.held.length} held${kinds.length ? ` (${kinds.join(", ")})` : ""}; sent with a step pending ${s.pendingSteps.length}; with a deadline ${due}; follow-ups due ${s.followupsDue.length}; inbox ${s.inboxCount}`);
  if (s.unreadable.length) lines.push(`unreadable records ${s.unreadable.length}: run status`);
  const answers = sessionAnswersPath(person, root);
  if (!existsSync(answers)) lines.push("no session answers: onboarding start");
  else if (since !== null && statSync(answers).mtimeMs > since) lines.push(`the person's answers changed since the last activation: read ${rel(answers, root)}`);
  lines.push("details: status; the skill, for the step in hand");
  return lines.map((l) => `  ${l}`).join("\n");
}
