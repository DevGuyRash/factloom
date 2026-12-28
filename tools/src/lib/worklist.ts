import { statSync } from "node:fs";
import { listApplications, loadRecord, wasSent, type Application, type Record_ } from "./applications.ts";
import { appendEvent, writeApplicationNote } from "./application-history.ts";
import { writeDoc } from "./frontmatter.ts";
import { addDays, answerLookup, deadlineOf, followUpState, holdPlan, pendingPlan, settles, waitsOn, type Given } from "./holds.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { trimInbox } from "./inbox.ts";
import { claimApplication, CLEARED, CLOSED_OUT, EXPIRED, heldClaim, inHand, loadQueue, rankQueue, saveQueue, updateFor, withQueueLock, workOf, type Claim, type QueueItem, type Ranked } from "./queue.ts";
import { rel, repoRoot, today } from "./repo.ts";
import { DATE, TERMINAL_APPLICATION_STATUS } from "./schema.ts";
import { requireScamClear, scamBlocked } from "./scam.ts";
import { approvalOpen } from "./standing.ts";
import { heldReason } from "./stats.ts";
import { postingLinkKeys } from "./text.ts";
import { belongs, finder, partOf } from "./workers.ts";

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

/** Whether an application was worked again today, whatever came of it; one first worked today was not a revisit. */
function revisitedToday(app: Application, todayStr: string): boolean {
  const events = Array.isArray(app.record?.events) ? app.record.events : [];
  const now = events.filter((e) => e?.on?.slice(0, 10) === todayStr && !CLOSED_OUT.test(e.note ?? "")).map((e) => e.kind);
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
 * lifts that once the leads run out. Each worker is handed its own part of the search (`resumes worker`).
 */
export function worklist(person: string, opts: { worker?: string; all?: boolean } = {}, root = repoRoot()): { items: Work[]; deferred: number } {
  const cfg = loadPipelineConfig(root);
  const todayStr = today();
  const apps = listApplications(person, root);
  const answers = answerLookup(person, root, opts.worker);
  const mine = partOf(person, opts.worker, root);
  const near = addDays(todayStr, cfg.closing_soon_days);
  const open = loadQueue(person, root).items.filter((i) => i.status !== "done");
  const queued = new Map(open.flatMap((i) => [...postingLinkKeys(i), ...(i.application ? [`name ${i.application}`] : [])].map((k) => [k, i])));
  // Once there is an application, its record says whose it is.
  const records = new Map(apps.flatMap((app) => (app.record ? [`name ${app.name}`, ...postingLinkKeys(app.record)].map((key) => [key, app.record!] as const) : [])));
  const recordOf = (item: QueueItem) => [`name ${item.application}`, ...postingLinkKeys(item)].map((key) => records.get(key)).find(Boolean);
  const items: Work[] = rankQueue(person, root, opts.worker, apps).filter(({ item }) => mine(workOf(item, recordOf(item))) || inHand(item, opts.worker)).map((posting, n) => ({
    kind: "posting", posting, share: false, order: String(n).padStart(6, "0"), line: "", why: posting.why, act: "",
    rank: posting.tier === 0 ? RANK.inProgress : posting.tier === 1 ? RANK.pick : posting.closing ? RANK.deadline : posting.stale ? RANK.stale : RANK.fresh,
  }));
  // Newest first: a recent posting is the likeliest to still be open.
  const newest = (date: string) => String(99999999 - Number(date.replaceAll("-", ""))).padStart(8, "0");
  for (const app of apps) {
    const r = app.record;
    if (!r || app.recordError) continue;
    if (!mine(belongs(r))) continue;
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

/** Whether an application never sent was ruled out for another worker's setup, so this one may still want it. */
export const ruledOutForAnother = (person: string, r: Record_ | null, worker: string | undefined): boolean =>
  r?.status === "skipped" && !wasSent(r) && !r.submit_clicked && r.for !== finder(person, worker);
export const takeOver = (dir: string) => `it was ruled out for another worker's part and never sent, so if it fits this one's, app reopen ${dir} --reason "<why it fits>"`;

/**
 * Puts a skipped or held application back to drafted, with the reason; one that was sent goes back to submitted. With
 * `keepHold`, what it was held for and its deadline stay until its next outcome, so nothing is lost if the work stops.
 */
export function reopenApplication(app: Application, reason: string, by?: { person: string; worker: string | undefined; handoff?: { for: string } }): void {
  const { data, body } = loadRecord(app);
  requireScamClear(data, "Reopening an application");
  if (data.status !== "skipped" && data.status !== "blocked") throw new Error(`${rel(app.dir)} is ${data.status}; only skipped or held applications reopen`);
  const status = wasSent(data) ? "submitted" : "drafted";
  for (const key of ["skip_rule", "hold_unsettled", "hold_refused", ...(by ? ["hold_kind", "waits_on", "due", "retry_when"] : [])]) delete data[key];
  // What another worker's part ruled out is judged afresh for this one's, with a resume of its own.
  if (by?.worker && ruledOutForAnother(by.person, data, by.worker)) Object.assign(data, { for: finder(by.person, by.worker), resume: undefined });
  else if (by?.handoff) Object.assign(data, by.handoff);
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
    if (data.status === "blocked") reopenApplication(app, `taken up again${data.waits_on ? ` (waited on ${data.waits_on})` : ""}`);
    return null;
  });
}

/**
 * Lets go on what waited on an answer that was just given, and says so. An application that weighed the earlier answer
 * (`app hold --unsettled`, `--refused`) is freed only when the answer changed. `whose` leaves out the applications of
 * workers that go by another answer.
 */
export function freeWaiting(person: string, id: string, given: Given | undefined, changed: boolean, whose: (r: Record_) => boolean, root = repoRoot()): string[] {
  if (!settles(id, given)) return [];
  const apps = listApplications(person, root).filter((x) => x.record && whose(x.record));
  const names = (list: Application[]) => `${list.slice(0, 5).map((x) => x.name).join(", ")}${list.length > 5 ? `, and ${list.length - 5} more` : ""}`;
  const waiting = apps.filter(({ record: r }) => r!.status === "blocked" && waitsOn(r!) === id && (changed || !(r!.hold_unsettled || r!.hold_refused)));
  const pending = apps.filter(({ record: r }) => r!.status === "submitted" && r!.pending && r!.pending_waits_on === id && (changed || !(r!.pending_unsettled || r!.pending_refused)));
  if (changed) for (const x of [...waiting, ...pending]) freeHold(person, x, id, root);
  return [
    ...(waiting.length ? [`frees ${waiting.length} held application(s) waiting on ${id}; queue next hands them out: ${names(waiting)}`] : []),
    ...(pending.length ? [`sent applications with a step waiting on ${id}: ${names(pending)} (queue next hands them out too)`] : []),
  ];
}

/** Clears what a hold said its answer left open, once that answer has changed, so the application is tried with it. */
function freeHold(person: string, app: Application, id: string, root = repoRoot()): void {
  withQueueLock(person, root, () => {
    // Another worker may have sent it, or held it for something else, since it was read.
    const { data, body } = loadRecord(app);
    const keys = data.status === "blocked" && waitsOn(data) === id ? ["hold_unsettled", "hold_refused"] : data.pending_waits_on === id ? ["pending_unsettled", "pending_refused"] : [];
    if (!keys.some((key) => data[key])) return;
    for (const key of keys) delete data[key];
    writeDoc(app.recordPath!, data, body);
  });
}

/** What closing out open work did, by kind; `inHand` is what a worker has claimed right now, which is left alone. */
export type ClosedOut = { applications: string[]; postings: number; steps: number; followUps: number; inbox: number; clicked: number; inHand: number; unreadable: string[] };
/** `expire`: what the pipeline's `open_days` and `open_limit` no longer keep open. `olderThan` and `all`: on the person's word. */
export type CloseOut = { expire: true } | { olderThan: number } | { all: true };

/** When an application was last new: found, or brought back by the person (a worker taking it up again is not that). */
function openSince(app: Application): string {
  const events = Array.isArray(app.record?.events) ? app.record.events : [];
  const back = events.filter((e) => e?.kind === "reopened" && typeof e.on === "string" && !e.note?.includes("taken up again")).map((e) => e.on.slice(0, 10));
  return [app.name.slice(0, 10), ...back].sort().at(-1)!;
}

/**
 * Closes open work in one pass, in code: no agent opens, reads, or weighs any of it. Jobs close and answers come too
 * late, so work that stays open only grows into a pile nobody can clear; every posting stays on record as skipped, is
 * never offered again, and comes back with `app reopen` or `queue reopen`. Expiring leaves what has a deadline ahead.
 */
export function closeOut(person: string, how: CloseOut, dryRun = false, root = repoRoot(), keepInbox = false): ClosedOut {
  const cfg = loadPipelineConfig(root);
  const todayStr = today();
  const all = "all" in how, expire = "expire" in how;
  const days = expire ? cfg.open_days : "olderThan" in how ? how.olderThan : 0;
  // What has no readable date counts as new: the limits on number still reach it.
  const dayOf = (v: unknown) => (DATE.test(String(v ?? "").slice(0, 10)) ? String(v).slice(0, 10) : todayStr);
  const old = (since: unknown) => all || addDays(dayOf(since), days) < todayStr;
  // Only a deadline that is near keeps old work open: one months away would keep it for months.
  const near = expire ? addDays(todayStr, cfg.closing_soon_days) : "9999-12-31";
  const ahead = (date: unknown) => !all && typeof date === "string" && date.slice(0, 10) >= todayStr && date.slice(0, 10) <= near;
  const isOpen = (r: Record_) => (r.status === "blocked" || r.status === "drafted") && !wasSent(r);
  const step = (r: Record_) => !!r.pending && wasSent(r) && !TERMINAL_APPLICATION_STATUS.includes(r.status);
  const apps = listApplications(person, root).filter((a) => a.record && !a.recordError && (isOpen(a.record) || step(a.record) || (all && a.record.follow_up)));
  const out: ClosedOut = { applications: [], postings: 0, steps: 0, followUps: 0, inbox: 0, clicked: 0, inHand: 0, unreadable: [] };
  withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root);
    const claimed = (i: QueueItem) => i.status === "in-progress" && !!i.claimed && Date.now() - Date.parse(i.claimed) < cfg.queue_lease_minutes * 60000;
    const keys = (list: QueueItem[]) => new Set(list.flatMap((i) => [...postingLinkKeys(i), ...(i.application ? [`name ${i.application}`] : [])]));
    const busy = keys(items.filter(claimed)), dated = keys(items.filter((i) => i.status !== "done" && ahead(i.closes)));
    const named = (set: Set<string>, a: Application) => set.has(`name ${a.name}`) || postingLinkKeys(a.record!).some((k) => set.has(k));
    // An application on a posting that was never queued has no claim: one being worked was written to a moment ago.
    const inHand = (a: Application) => named(busy, a) || (a.record!.status === "drafted" && !!a.recordPath && Date.now() - statSync(a.recordPath).mtimeMs < cfg.queue_lease_minutes * 60000);
    const closing = new Map<Application, string>();
    const staying: Application[] = [];
    for (const app of apps.filter((a) => isOpen(a.record!))) {
      const r = app.record!;
      if (inHand(app)) { out.inHand++; continue; }
      const shut = expire && r.status === "blocked" && !r.submit_clicked && typeof r.closes === "string" && r.closes < todayStr;
      if (shut) closing.set(app, `close date ${r.closes} passed`);
      else if (all) closing.set(app, "everything open was closed on the person's word");
      else if (ahead(r.due) || ahead(r.closes) || named(dated, app)) continue;
      else if ("olderThan" in how && r.submit_clicked) { if (old(openSince(app))) out.clicked++; }
      else if (old(openSince(app))) closing.set(app, `open for more than ${days} days`);
      else if (!r.submit_clicked) staying.push(app);
    }
    if (expire) {
      staying.sort((a, b) => openSince(b).localeCompare(openSince(a)) || b.name.localeCompare(a.name));
      for (const app of staying.slice(cfg.open_limit)) closing.set(app, `only the newest ${cfg.open_limit} stay open`);
    }
    const gone = keys([]);
    for (const app of closing.keys()) for (const k of [...postingLinkKeys(app.record!), `name ${app.name}`]) gone.add(k);
    const label = expire ? EXPIRED : CLEARED;
    // Queued postings have a limit of their own; the person's picks, then the newest, stay.
    const waiting = items.filter((i) => i.status === "queued" && !ahead(i.closes)).sort((x, y) => Number(!!y.pick) - Number(!!x.pick) || dayOf(y.found).localeCompare(dayOf(x.found)));
    const over = new Set(expire ? waiting.slice(cfg.queue_limit) : []);
    const next = items.map((i): QueueItem => {
      if (i.status === "done" || claimed(i)) return i;
      const withApp = gone.has(`name ${i.application}`) || postingLinkKeys(i).some((k) => gone.has(k));
      const alone = !withApp && old(i.found) && !ahead(i.closes) && !apps.some((a) => isOpen(a.record!) && !closing.has(a) && named(keys([i]), a));
      const shut = !withApp && expire && i.status === "queued" && !!i.closes && i.closes < todayStr;
      if (!withApp && !alone && !shut && !over.has(i)) return i;
      if (!withApp) out.postings++;
      return { ...i, status: "done", outcome: "skipped", note: shut ? `${label} close date ${i.closes} passed` : !withApp && !alone ? `${label} only ${cfg.queue_limit} postings stay queued` : `${label} ${all ? "on the person's word" : `open for more than ${days} days`}` };
    });
    // Each record is read again under the lock, and left alone when a worker changed it meanwhile.
    const change = (app: Application, still: (r: Record_) => boolean, write: (data: Record_, body: string) => void) => {
      // One damaged record never keeps the others open, or a run from starting.
      try {
        const { data, body } = loadRecord(app);
        if (!still(data)) return false;
        if (!dryRun) write(data, body);
        return true;
      } catch {
        out.unreadable.push(app.name);
        return false;
      }
    };
    for (const [app, reason] of closing) {
      const clicked = app.record!.submit_clicked ? "; its submit was clicked, so it may have been sent" : "";
      if (change(app, isOpen, (data, body) => markSkipped(app, data, body, `${label} ${reason}${clicked}`))) out.applications.push(app.name);
    }
    if (!dryRun && next.some((n, i) => n !== items[i])) saveQueue(person, next, root);
    for (const app of apps) {
      const r = app.record!;
      const lapsed = step(r) && old(String(r.pending_since ?? r.updated)) && !ahead(r.due);
      const dropFollowUp = all && !!r.follow_up;
      if (!lapsed && !dropFollowUp) continue;
      const taken = Date.parse((r.step_claim as Claim | undefined)?.claimed ?? "");
      if (Date.now() - taken < cfg.queue_lease_minutes * 60000) { out.inHand++; continue; }
      const said = [lapsed ? `pending step closed — ${String(r.pending).slice(0, 200)}` : "", dropFollowUp ? "no follow-up" : ""].filter(Boolean).join("; ");
      const line = `${label} ${all ? "on the person's word" : `open for more than ${days} days`}: ${said}`;
      if (!change(app, (d) => (lapsed ? step(d) : !!d.follow_up), (data, body) => {
        if (lapsed) for (const key of ["pending", "pending_kind", "pending_waits_on", "pending_unsettled", "pending_refused", "pending_since", "pending_held", "due"]) delete data[key];
        if (dropFollowUp) delete data.follow_up;
        delete data.step_claim;
        data.updated = todayStr;
        appendEvent(data, { kind: lapsed ? "pending-resolved" : "note", on: todayStr, note: line });
        writeNoteOrEvent(app, data, body, `- ${todayStr}: ${line}`);
      })) continue;
      if (lapsed) out.steps++;
      if (dropFollowUp) out.followUps++;
    }
    if (!keepInbox) out.inbox = trimInbox(person, all ? null : addDays(todayStr, -days), dryRun, root);
  });
  return out;
}

/** Closes what is past its limits, as `run` and `queue` do on their own: a line when something closed, and never an error that stops them. */
export function expireOpen(person: string): string | null {
  try {
    const line = closedOutLine(closeOut(person, { expire: true }));
    return line && `${line}, too old or no longer accepting applications; nothing to do about them`;
  } catch (e) {
    return `old open work was not closed this time: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** One line on what was closed, or null when nothing was. */
export function closedOutLine(r: ClosedOut, would = false): string | null {
  const parts = [[r.applications.length, "application(s)"], [r.postings, "queued posting(s)"], [r.steps, "pending step(s)"], [r.followUps, "follow-up(s)"], [r.inbox, "inbox entr(ies)"]].filter(([n]) => n).map(([n, what]) => `${n} ${what}`);
  return parts.length ? `${would ? "would close" : "closed"} ${parts.join(", ")}` : null;
}

/** Ends a hold as skipped after its last try. It stays findable under the answer it waited on, so a later answer can bring it back. */
export function closeHeld(person: string, app: Application, reason: string, root = repoRoot()): void {
  const { data, body } = loadRecord(app);
  markSkipped(app, data, body, reason);
  updateFor(person, data, { status: "done", outcome: "skipped", note: reason, application: app.name }, root);
}

function markSkipped(app: Application, data: Record_, body: string, reason: string): void {
  data.status = "skipped";
  // What was closed out is done with: a later answer does not bring hundreds of old postings back to be weighed again.
  if (data.waits_on && !CLOSED_OUT.test(reason)) data.skip_rule = data.waits_on;
  data.updated = today();
  appendEvent(data, { kind: "skipped", on: today(), note: `skipped — ${reason}`, status: "skipped" });
  writeNoteOrEvent(app, data, body, `- ${today()}: skipped — ${reason}`);
}

/** Writes a dated note, or, when the record's text has no safe place for one (an unclosed comment), the fields alone: the event in them says the same. */
function writeNoteOrEvent(app: Application, data: Record_, body: string, line: string): void {
  try {
    writeApplicationNote(app.recordPath!, data, body, line);
  } catch {
    writeDoc(app.recordPath!, data, body);
  }
}
