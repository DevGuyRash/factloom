import { statSync } from "node:fs";
import { listApplications, loadRecord, type Application, type Record_ } from "./applications.ts";
import { appendEvent, writeApplicationNote } from "./application-history.ts";
import { openCoreQuestions } from "./catalog.ts";
import { writeDoc } from "./frontmatter.ts";
import { addDays, answerLookup, deadlineOf, followUpState, holdPlan, pendingPlan } from "./holds.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { claimApplication, heldClaim, loadQueue, rankQueue, saveQueue, updateFor, withQueueLock, type Claim, type QueueItem, type Ranked } from "./queue.ts";
import { rel, repoRoot, today } from "./repo.ts";
import { TERMINAL_APPLICATION_STATUS } from "./schema.ts";
import { requireScamClear, scamBlocked } from "./scam.ts";
import { heldReason, wasSent } from "./stats.ts";
import { postingLinkKeys } from "./text.ts";

/**
 * One thing to work next: a queued posting, or an application that is not finished. `share` marks the ones that
 * count toward the day's `revisits_per_day`.
 */
export type Work = { rank: number; order: string; share: boolean; line: string; why: string[]; act: string } & (
  | { kind: "posting"; posting: Ranked }
  | { kind: "clicked" | "held" | "verify" | "unfinished" | "pending" | "follow-up"; app: Application }
);

/** The order work is handed out in. Searches come after all of it. */
const RANK = { clicked: 0, inProgress: 1, pick: 2, deadline: 3, freed: 4, unfinished: 4, fresh: 5, followUp: 6, retry: 7, stale: 8 } as const;

/** How the reason of an application closed by `queue clear` starts: clearing out is not working on it. */
const CLEARED = "cleared out:";

/** Whether an application was worked again today, whatever came of it; one first worked today was not a revisit. */
function revisitedToday(app: Application, todayStr: string): boolean {
  const events = Array.isArray(app.record?.events) ? app.record.events : [];
  const now = events.filter((e) => e?.on?.slice(0, 10) === todayStr && !e.note?.startsWith(`skipped — ${CLEARED}`)).map((e) => e.kind);
  return now.some((k) => k === "reopened" || k === "followed-up") || (app.name.slice(0, 10) < todayStr && now.some((k) => k === "held" || k === "skipped"));
}

/** The claim another worker holds on what a sent application still needs (a follow-up, a pending step): the queue has no entry for it. */
function stepClaim(r: Record_, worker: string | undefined, leaseMinutes: number): Claim | null {
  const c = r.step_claim as { worker?: string; claimed?: string } | undefined;
  const at = Date.parse(c?.claimed ?? "");
  return c && c.worker !== worker && Number.isFinite(at) && Date.now() - at < leaseMinutes * 60000 ? { worker: c.worker, claimed: c.claimed! } : null;
}

/**
 * Everything there is to work, in a suggested order: a submit clicked but never recorded, work in progress, the
 * person's picks, whatever has a deadline near, applications an answer freed, unfinished ones, fresh postings,
 * follow-ups due, holds whose retry time has come, then stale postings. Unfinished applications are handed out up to
 * `revisits_per_day` (those with a deadline near always), so a large backlog never crowds out new postings; `all`
 * lifts that once the leads run out.
 */
export function worklist(person: string, opts: { worker?: string; all?: boolean } = {}, root = repoRoot()): { items: Work[]; deferred: number } {
  const cfg = loadPipelineConfig(root);
  const todayStr = today();
  const apps = listApplications(person, root);
  const answers = answerLookup(person, root);
  const near = addDays(todayStr, cfg.closing_soon_days);
  const open = loadQueue(person, root).items.filter((i) => i.status !== "done");
  const queued = new Map(open.flatMap((i) => [...postingLinkKeys(i), ...(i.application ? [`name ${i.application}`] : [])].map((k) => [k, i])));
  const items: Work[] = rankQueue(person, root, opts.worker, apps).map((posting, n) => ({
    kind: "posting", posting, share: false, order: String(n).padStart(6, "0"), line: "", why: posting.why, act: "",
    rank: posting.tier === 0 ? RANK.inProgress : posting.tier === 1 ? RANK.pick : posting.closing ? RANK.deadline : posting.stale ? RANK.stale : RANK.fresh,
  }));
  // Newest first: a recent posting is the likeliest to still be open.
  const newest = (date: string) => String(99999999 - Number(date.replaceAll("-", ""))).padStart(8, "0");
  for (const app of apps) {
    const r = app.record;
    if (!r || app.recordError) continue;
    const dir = rel(app.dir, root);
    const start = `queue start ${dir}`;
    const unverified = scamBlocked(r);
    const deadline = deadlineOf(r, todayStr);
    const add = (kind: Exclude<Work["kind"], "posting">, rank: number, date: string, why: string[], act: string) => {
      const soon = rank > RANK.deadline && deadline !== undefined && deadline <= near;
      items.push({
        kind, app, rank: soon ? RANK.deadline : rank, order: soon ? deadline : newest(date), share: !soon && kind !== "clicked",
        line: `[${kind}] ${r.company} — ${r.role} ${dir}`, why: [...why, ...(deadline ? [`${r.due ? "due" : "closes"} ${deadline}`] : [])], act,
      });
    };
    if (r.status === "drafted" && !wasSent(r)) {
      const item = queued.get(`name ${app.name}`) ?? postingLinkKeys(r).map((k) => queued.get(k)).find(Boolean);
      if (item && heldClaim(item, opts.worker, cfg.queue_lease_minutes)) continue;
      // With no queue entry to say who has it, a record written to within a claim's lease may be in another worker's hands.
      if (!item && app.recordPath && Date.now() - statSync(app.recordPath).mtimeMs < cfg.queue_lease_minutes * 60000) continue;
      if (r.submit_clicked) add("clicked", RANK.clicked, String(r.updated), [`submit clicked ${r.submit_clicked}, never recorded`], `${start}, then check the site and mail for a confirmation: record it with app submit, or app hold it with what you checked; never send it again unchecked`);
      else if (item && !(r.scam_review && unverified)) continue; // the queue hands it out
      else if (unverified) add("verify", RANK.unfinished, String(r.updated), ["started, and its employer is not verified yet"], `verify the employer (risk show ${dir}), then risk resolve, or app skip when it cannot be verified`);
      else add("unfinished", RANK.unfinished, String(r.updated), [`started ${app.name.slice(0, 10)}, never finished`], `${start}, then finish it; app skip when the posting has closed`);
    } else if (r.status === "blocked") {
      const plan = holdPlan(r, answers, cfg, todayStr);
      if (plan.state !== "ready") continue;
      const why = [plan.why, `held for: ${heldReason(app.recordPath).slice(0, 300) || "no reason recorded"}`, ...(r.retry_when ? [`retry when: ${r.retry_when}`] : [])];
      const rank = plan.freed ? RANK.freed : RANK.retry;
      const clicked = r.submit_clicked ? "its submit was clicked once: look for a confirmation first, and never send it again unchecked; " : "";
      if (unverified) add("verify", rank, app.name.slice(0, 10), why, `${clicked}verify the employer (risk show ${dir}), then risk resolve and ${start}; app skip when it cannot be verified`);
      else add("held", rank, app.name.slice(0, 10), why, `${clicked}open the posting: app skip if it has closed, else ${start} and finish it`);
    } else {
      if (stepClaim(r, opts.worker, cfg.queue_lease_minutes)) continue;
      if (r.pending && wasSent(r) && !TERMINAL_APPLICATION_STATUS.includes(r.status)) {
        const plan = pendingPlan(r, answers, cfg, todayStr);
        if (plan.state === "ready") add("pending", plan.freed ? RANK.freed : RANK.retry, String(r.pending_since ?? r.updated), [`sent; still to do: ${String(r.pending).slice(0, 300)}`, ...(plan.freed ? [plan.why] : [])], `${start}, do the step, and app resolve ${dir}, or app hold it again with what is still in the way; app resolve with a note when it no longer matters`);
      }
      if (followUpState(r, cfg, todayStr) !== "due") continue;
      const why = [`follow up by ${r.follow_up}`];
      if (unverified) add("verify", RANK.followUp, r.follow_up!, why, `verify the employer before writing (risk show ${dir}), then risk resolve; or app follow-up ${dir} --none "<why>"`);
      else add("follow-up", RANK.followUp, r.follow_up!, why, `${start}, draft follow-up ${dir}, send it as followups.cadence and mail.replies allow, then app follow-up ${dir} --sent "<to whom>" (or --none "<why>")`);
    }
  }
  items.sort((a, b) => a.rank - b.rank || a.order.localeCompare(b.order));
  // Nothing can be sent before the person's standing approval, so finishing an application would only hold it again.
  const approved = !approvalOpen(person, root);
  let left = opts.all ? Infinity : Math.max(0, cfg.revisits_per_day - apps.filter((a) => revisitedToday(a, todayStr)).length);
  let deferred = 0;
  const kept = items.filter((w) => {
    const waits = !approved && (w.kind === "held" || w.kind === "unfinished");
    if (!waits && !w.share) return true;
    if (!waits && left > 0) return left--, true;
    deferred++;
    return false;
  });
  return { items: kept, deferred };
}

/** Whether the person has yet to approve sending their applications without being asked each time. */
export const approvalOpen = (person: string, root = repoRoot()) => openCoreQuestions(person, root).some((q) => q.id === "consent.standing-approval");

/**
 * Puts a skipped or held application back to drafted, with the reason; one that was sent goes back to submitted. With
 * `keepHold`, what it was held for and its deadline stay until its next outcome, so nothing is lost if the work stops.
 */
export function reopenApplication(app: Application, reason: string, keepHold = false): void {
  const { data, body } = loadRecord(app);
  requireScamClear(data, "Reopening an application");
  if (data.status !== "skipped" && data.status !== "blocked") throw new Error(`${rel(app.dir)} is ${data.status}; only skipped or held applications reopen`);
  const status = wasSent(data) ? "submitted" : "drafted";
  for (const key of ["skip_rule", "hold_unsettled", "hold_refused", ...(keepHold ? [] : ["hold_kind", "waits_on", "due", "retry_when"])]) delete data[key];
  data.status = status;
  data.updated = today();
  appendEvent(data, { kind: "reopened", on: today(), note: `reopened — ${reason}`, status });
  writeApplicationNote(app.recordPath!, data, body, `- ${today()}: reopened — ${reason}`);
}

/**
 * Takes up an unfinished application: claims it in the queue for this worker, so others leave it alone and it comes
 * back if this worker stops, and reopens it when it was held, both under the queue's lock. A pending step or
 * due follow-up on a sent one is claimed on its record. Returns the claim another worker holds on it instead.
 */
export function startApplication(person: string, app: Application, worker: string | undefined, root = repoRoot()): Claim | null {
  return withQueueLock(person, root, () => {
    const { data, body } = loadRecord(app);
    const cfg = loadPipelineConfig(root);
    const pending = !!data.pending && wasSent(data) && !TERMINAL_APPLICATION_STATUS.includes(data.status);
    const followUp = followUpState(data, cfg) === "due";
    if (!pending) requireScamClear(data, "Taking up an application");
    if (pending || followUp) {
      const by = stepClaim(data, worker, cfg.queue_lease_minutes);
      if (!by) writeDoc(app.recordPath!, { ...data, step_claim: { ...(worker ? { worker } : {}), claimed: new Date().toISOString() } }, body);
      return by;
    }
    if (wasSent(data) || (data.status !== "drafted" && data.status !== "blocked")) throw new Error(`${rel(app.dir, root)} is ${data.status}; only held and unfinished applications, pending steps, and due follow-ups are taken up`);
    const by = claimApplication(person, { ...app, record: data }, worker, root);
    if (by) return by;
    if (data.status === "blocked") reopenApplication(app, `taken up again${data.waits_on ? ` (waited on ${data.waits_on})` : ""}`, true);
    return null;
  });
}

/** Clears what a hold said its answer left open, once that answer has changed, so the application is tried with it. */
export function freeHold(app: Application): void {
  const { data, body } = loadRecord(app);
  for (const key of ["hold_unsettled", "hold_refused", "pending_unsettled", "pending_refused"]) delete data[key];
  writeDoc(app.recordPath!, data, body);
}

/** Closes held applications whose posting's close date has passed; one whose submit was clicked is checked instead. */
export function closeExpiredHolds(person: string, root = repoRoot()): number {
  const todayStr = today();
  const expired = (r: Record_ | null) => r?.status === "blocked" && !r.submit_clicked && typeof r.closes === "string" && r.closes < todayStr;
  let closed = 0;
  for (const app of listApplications(person, root)) {
    if (!expired(app.record)) continue;
    // Read again under the lock: another worker may have taken it up since.
    withQueueLock(person, root, () => {
      const { data } = loadRecord(app);
      if (!expired(data)) return;
      closeHeld(person, app, `close date ${data.closes} passed while it was held`, root);
      closed++;
    });
  }
  return closed;
}

/**
 * Closes what was found or started more than `days` days ago and never sent: held and unfinished applications, and
 * queued postings. Left alone: one whose submit was clicked (it may have gone out), one with a deadline still ahead,
 * and one another worker has in hand. Each stays on record as skipped, so `app reopen` or `queue reopen` brings it back.
 */
export function clearOld(person: string, days: number, dryRun: boolean, root = repoRoot()): { applications: Application[]; postings: QueueItem[]; clicked: number } {
  const cfg = loadPipelineConfig(root);
  const before = addDays(today(), -days);
  const reason = `${CLEARED} older than ${days} days and never sent`;
  return withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root);
    const inHand = items.filter((i) => heldClaim(i, undefined, cfg.queue_lease_minutes) || (i.status === "in-progress" && i.claimed && Date.now() - Date.parse(i.claimed) < cfg.queue_lease_minutes * 60000));
    const busy = new Set(inHand.flatMap((i) => [...postingLinkKeys(i), ...(i.application ? [`name ${i.application}`] : [])]));
    // A deadline can be on the application or on the queued posting it came from.
    const ahead = items.filter((i) => i.status !== "done" && i.closes && i.closes >= today());
    const kept = new Set(ahead.flatMap((i) => [...postingLinkKeys(i), ...(i.application ? [`name ${i.application}`] : [])]));
    const named = (set: Set<string>, a: Application) => set.has(`name ${a.name}`) || postingLinkKeys(a.record!).some((k) => set.has(k));
    const old = listApplications(person, root).filter((a) => a.record && !a.recordError && (a.record.status === "blocked" || a.record.status === "drafted") && !wasSent(a.record) &&
      a.name.slice(0, 10) < before && !deadlineOf(a.record) && !named(busy, a) && !named(kept, a));
    const applications = old.filter((a) => !a.record!.submit_clicked);
    const postings = items.filter((i) => i.status === "queued" && i.found < before && !(i.closes && i.closes >= today()));
    if (!dryRun) {
      const closing = new Set(applications.flatMap((a) => [...postingLinkKeys(a.record!), `name ${a.name}`]));
      const gone = new Set([...postings, ...items.filter((i) => i.status !== "done" && (closing.has(`name ${i.application}`) || postingLinkKeys(i).some((k) => closing.has(k))))]);
      saveQueue(person, items.map((i) => (gone.has(i) ? { ...i, status: "done" as const, outcome: "skipped", note: reason } : i)), root);
      for (const app of applications) {
        const { data, body } = loadRecord(app);
        markSkipped(app, data, body, reason);
      }
    }
    return { applications, postings, clicked: old.length - applications.length };
  });
}

/** Ends a hold as skipped. It stays findable under the answer it waited on, so a later answer can bring it back. */
export function closeHeld(person: string, app: Application, reason: string, root = repoRoot()): void {
  const { data, body } = loadRecord(app);
  markSkipped(app, data, body, reason);
  updateFor(person, data, { status: "done", outcome: "skipped", note: reason, application: app.name }, root);
}

function markSkipped(app: Application, data: Record_, body: string, reason: string): void {
  data.status = "skipped";
  if (data.waits_on) data.skip_rule = data.waits_on;
  data.updated = today();
  appendEvent(data, { kind: "skipped", on: today(), note: `skipped — ${reason}`, status: "skipped" });
  writeApplicationNote(app.recordPath!, data, body, `- ${today()}: skipped — ${reason}`);
}
