import { statSync } from "node:fs";
import { listApplications, loadRecord, type Application, type Record_ } from "./applications.ts";
import { appendEvent, writeApplicationNote } from "./application-history.ts";
import { openCoreQuestions } from "./catalog.ts";
import { writeDoc } from "./frontmatter.ts";
import { answerLookup, followUpState, holdPlan } from "./holds.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { claimApplication, loadQueue, rankQueue, updateFor, type Claim, type Ranked } from "./queue.ts";
import { rel, repoRoot, today } from "./repo.ts";
import { requireScamClear, scamBlocked } from "./scam.ts";
import { heldReason, wasSent } from "./stats.ts";
import { postingLinkKeys } from "./text.ts";

/**
 * One thing to work next: a queued posting, or an application that is not finished. `share` marks the ones that
 * count toward the day's `revisits_per_day`.
 */
export type Work = { rank: number; order: string; share: boolean; line: string; why: string[]; act: string } & (
  | { kind: "posting"; posting: Ranked }
  | { kind: "clicked" | "held" | "verify" | "unfinished" | "follow-up"; app: Application }
);

/** The order work is handed out in. Searches come after all of it. */
const RANK = { clicked: 0, inProgress: 1, pick: 2, deadline: 3, freed: 4, unfinished: 4, fresh: 5, followUp: 6, retry: 7, stale: 8 } as const;

const dateOf = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 10) : undefined);

/** Whether an application was picked up again today: reopened, followed up, or held again after an earlier day. */
function revisitedToday(app: Application, todayStr: string): boolean {
  const events = Array.isArray(app.record?.events) ? app.record.events : [];
  const now = events.filter((e) => e?.on?.slice(0, 10) === todayStr);
  return now.some((e) => e.kind === "reopened" || e.kind === "followed-up") ||
    (now.some((e) => e.kind === "held") && app.name.slice(0, 10) < todayStr);
}

/**
 * Everything there is to work, in a suggested order: a submit clicked but never recorded, work in progress, the
 * person's picks, held applications with a deadline near, those an answer freed, unfinished ones, fresh postings,
 * follow-ups due, holds whose retry time has come, then stale postings. Unfinished applications are handed out up to
 * `revisits_per_day`, so a large backlog never crowds out new postings; `all` lifts that once the leads run out.
 */
export function worklist(person: string, opts: { worker?: string; all?: boolean } = {}, root = repoRoot()): { items: Work[]; deferred: number } {
  const cfg = loadPipelineConfig(root);
  const todayStr = today();
  const apps = listApplications(person, root);
  const answers = answerLookup(person, root);
  const soon = (r: Record_) => [dateOf(r.due), dateOf(r.closes)].filter((d): d is string => !!d).sort()[0];
  const near = new Date(Date.now() + cfg.closing_soon_days * 86400000).toLocaleDateString("en-CA");
  const open = new Set(loadQueue(person, root).items.filter((i) => i.status !== "done").flatMap((i) => postingLinkKeys(i)));
  const items: Work[] = rankQueue(person, root, opts.worker, apps).map((posting, n) => ({
    kind: "posting", posting, share: false, order: String(n).padStart(6, "0"), line: "", why: posting.why, act: "",
    rank: posting.tier === 0 ? RANK.inProgress : posting.tier === 1 ? RANK.pick : posting.stale ? RANK.stale : RANK.fresh,
  }));
  // Newest first: a recent posting is the likeliest to still be open.
  const newest = (date: string) => String(99999999 - Number(date.replaceAll("-", ""))).padStart(8, "0");
  for (const app of apps) {
    const r = app.record;
    if (!r || app.recordError) continue;
    const dir = rel(app.dir, root);
    const add = (kind: "clicked" | "held" | "verify" | "unfinished" | "follow-up", rank: number, order: string, why: string[], act: string) =>
      items.push({ kind, app, rank, order, share: kind !== "clicked", line: `[${kind}] ${r.company} — ${r.role} ${dir}`, why, act });
    const start = `queue start ${dir}`;
    if (r.status === "drafted") {
      // Work in hand is in the queue, or was written to within a claim's lease: another worker may be on it now.
      if (postingLinkKeys(r).some((k) => open.has(k)) && !(r.scam_review && scamBlocked(r))) continue;
      if (app.recordPath && Date.now() - statSync(app.recordPath).mtimeMs < cfg.queue_lease_minutes * 60000) continue;
      if (r.submit_clicked) add("clicked", RANK.clicked, "", [`submit clicked ${r.submit_clicked}, never recorded`], "check the site and mail for a confirmation: record it with app submit, or hold it with what you checked; never send it again unchecked");
      else if (scamBlocked(r)) add("verify", RANK.unfinished, newest(String(r.updated)), ["started, and its employer is not verified yet"], `verify the employer (risk show ${dir}), then risk resolve, or app skip when it cannot be verified`);
      else add("unfinished", RANK.unfinished, newest(String(r.updated)), [`started ${app.name.slice(0, 10)}, never finished`], `${start}, then finish it; app skip when the posting has closed`);
    } else if (r.status === "blocked") {
      const plan = holdPlan(r, answers, cfg, todayStr);
      if (plan.state !== "ready") continue;
      const deadline = soon(r);
      const rank = deadline && deadline <= near ? RANK.deadline : plan.freed ? RANK.freed : RANK.retry;
      const why = [plan.why, ...(deadline ? [`${r.due ? "due" : "closes"} ${deadline}`] : []), `held for: ${heldReason(app.recordPath).slice(0, 300) || "no reason recorded"}`, ...(r.retry_when ? [`retry when: ${r.retry_when}`] : [])];
      const order = rank === RANK.deadline ? deadline! : newest(app.name.slice(0, 10));
      const clicked = r.submit_clicked ? "its submit was clicked once: look for a confirmation first, and never send it again unchecked; " : "";
      if (scamBlocked(r)) add("verify", rank, order, why, `verify the employer (risk show ${dir}), then risk resolve and ${start}; app skip when it cannot be verified`);
      else add("held", rank, order, why, `${clicked}open the posting: app skip if it has closed, else ${start} and finish it`);
    } else if (followUpState(r, cfg, todayStr) === "due" && !scamBlocked(r)) {
      add("follow-up", RANK.followUp, newest(r.follow_up!), [`follow up by ${r.follow_up}`], `draft follow-up ${dir}, send it as followups.cadence and mail.replies allow, then app follow-up ${dir} --sent "<to whom>" (or --none "<why>")`);
    }
  }
  items.sort((a, b) => a.rank - b.rank || a.order.localeCompare(b.order));
  // Nothing can be sent before the person's standing approval, so finishing an application would only hold it again.
  const approved = !approvalOpen(person, root);
  let left = opts.all ? Infinity : Math.max(0, cfg.revisits_per_day - apps.filter((a) => revisitedToday(a, todayStr)).length);
  let deferred = 0;
  const kept = items.filter((w) => {
    if (!w.share) return true;
    if (left > 0 && (approved || (w.kind !== "held" && w.kind !== "unfinished"))) return left--, true;
    deferred++;
    return false;
  });
  return { items: kept, deferred };
}

/** Whether the person has yet to approve sending their applications without being asked each time. */
export const approvalOpen = (person: string, root = repoRoot()) => openCoreQuestions(person, root).some((q) => q.id === "consent.standing-approval");

/** Puts a skipped or held application back to drafted, with the reason; what it waited on no longer applies. */
export function reopenApplication(app: Application, reason: string): void {
  const { data, body } = loadRecord(app);
  requireScamClear(data, "Reopening an application");
  if (data.status !== "skipped" && data.status !== "blocked") throw new Error(`${rel(app.dir)} is ${data.status}; only skipped or held applications reopen`);
  for (const key of ["hold_kind", "waits_on", "skip_rule", "due", "retry_when", "hold_unsettled", "hold_refused"]) delete data[key];
  data.status = "drafted";
  data.updated = today();
  appendEvent(data, { kind: "reopened", on: today(), note: `reopened — ${reason}`, status: "drafted" });
  writeApplicationNote(app.recordPath!, data, body, `- ${today()}: reopened — ${reason}`);
}

/**
 * Takes up an unfinished application: claims it in the queue for this worker, so others leave it alone and it comes
 * back if this worker stops, and reopens it when it was held. Returns the claim another worker holds on it instead.
 */
export function startApplication(person: string, app: Application, worker: string | undefined, root = repoRoot()): Claim | null {
  const { data } = loadRecord(app);
  if (wasSent(data) || (data.status !== "drafted" && data.status !== "blocked")) throw new Error(`${rel(app.dir, root)} is ${data.status}; only held and unfinished applications start again`);
  requireScamClear(data, "Taking up an application");
  const by = claimApplication(person, app, worker, root);
  if (by) return by;
  if (data.status === "blocked") reopenApplication(app, `taken up again${data.waits_on ? ` (waited on ${data.waits_on})` : ""}`);
  return null;
}

/** Clears what a hold said its answer left open, once that answer has changed, so the application is tried with it. */
export function freeHold(app: Application): void {
  const { data, body } = loadRecord(app);
  delete data.hold_unsettled;
  delete data.hold_refused;
  writeDoc(app.recordPath!, data, body);
}

/** Closes held applications whose posting's close date has passed; one whose submit was clicked is checked instead. */
export function closeExpiredHolds(person: string, root = repoRoot()): number {
  const todayStr = today();
  let closed = 0;
  for (const app of listApplications(person, root)) {
    if (app.record?.status !== "blocked" || app.record.submit_clicked || typeof app.record.closes !== "string" || app.record.closes >= todayStr) continue;
    closeHeld(person, app, `close date ${app.record.closes} passed while it was held`, root);
    closed++;
  }
  return closed;
}

/** Ends a hold as skipped. It stays findable under the answer it waited on, so a later answer can bring it back. */
export function closeHeld(person: string, app: Application, reason: string, root = repoRoot()): void {
  const { data, body } = loadRecord(app);
  data.status = "skipped";
  if (data.waits_on) data.skip_rule = data.waits_on;
  data.updated = today();
  appendEvent(data, { kind: "skipped", on: today(), note: `skipped — ${reason}`, status: "skipped" });
  writeApplicationNote(app.recordPath!, data, body, `- ${today()}: skipped — ${reason}`);
  updateFor(person, data, { status: "done", outcome: "skipped", note: reason, application: app.name }, root);
}
