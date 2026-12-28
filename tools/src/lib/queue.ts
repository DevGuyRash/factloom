import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { flag, parseArgs } from "./args.ts";
import type { Command } from "./command.ts";
import { peek, readDoc, writeDoc, writeText } from "./frontmatter.ts";
import { withFileLock } from "./lock.ts";
import { findDuplicate, listApplications, wasSent, type Application, type DuplicateMatch, type Record_ } from "./applications.ts";
import { findEmployer, loadEmployers } from "./employers.ts";
import { deadlineOf } from "./holds.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { findOne, personDir, repoRoot, resolvePerson, today } from "./repo.ts";
import { FILE_NAMES, QUEUE_STATUS } from "./schema.ts";
import { scamBlocked } from "./scam.ts";
import { normalizeUrl, postingLinkKeys } from "./text.ts";
import { belongs, finder, ownership, requireMine, type Belongs } from "./workers.ts";

export type QueueStatus = (typeof QUEUE_STATUS)[number];
export type QueueItem = {
  url: string; company?: string; role?: string; source?: string; found: string; status: QueueStatus;
  score?: number; outcome?: string; note?: string; application?: string; posted?: string; pick?: boolean;
  /** The catalog id of the answer or constraint that ruled the posting out, so a changed answer finds it. */
  rule?: string;
  /** The last day the posting accepts applications (YYYY-MM-DD), when it states one. */
  closes?: string;
  /** The worker working the posting (absent for the unnamed worker), and when it claimed it (an ISO time). */
  worker?: string;
  claimed?: string;
  /** The worker with a setup of its own (`resumes worker`) that found it; others leave it alone. */
  for?: string;
};
/** What a posting says about whose it is: its application's record once there is one; until then who found it, and where it is. */
export const workOf = (item: QueueItem, record?: Record_ | null): Belongs =>
  record ? belongs(record) : { for: item.for, ...(item.application ? {} : { url: item.url, source: item.source }) };
type QueueDoc = { type: "queue"; person: string; items: QueueItem[] };

/** The person's queue file (found by type; created at the conventional path when absent). */
export function queuePath(person: string, root = repoRoot()): string {
  return findOne(person, "queue", root) ?? join(personDir(person, root), FILE_NAMES.queue);
}

/**
 * Every read-modify-write of a person's queue, application records, and lists holds this one lock, so workers in
 * several browsers never overwrite each other's changes. Operations nest: one that calls another under the lock keeps it.
 */
export function withQueueLock<T>(person: string, root: string, work: () => T): T {
  const hold = () => withFileLock(join(personDir(person, root), ".queue.local.lock"), (lock) =>
    `queue is busy: ${lock}. Nothing was changed. Retry after the other writer finishes. If a command stopped unexpectedly, inspect the lock's host and pid and verify that no writer remains before removing it.`, work);
  if (afterwards) return hold();
  const later: (() => void)[] = afterwards = [];
  try {
    return hold();
  } finally {
    afterwards = null;
    for (const write of later) write();
  }
}

let afterwards: (() => void)[] | null = null;

/** Writes to the run log once the queue's lock is released: a starting run holds the log while it takes the queue, so waiting for the log here could stop both. */
export const afterQueueLock = (write: () => void): void => void (afterwards ? afterwards.push(write) : write());

/** A command that holds the person's lock from reading a record to writing it, when `changes` says it writes one. */
export const locked = (command: Command, changes: (argv: string[]) => boolean = () => true): Command => ({
  ...command,
  run: (argv) => (changes(argv) ? withQueueLock(resolvePerson(flag(parseArgs(argv), "person")), repoRoot(), () => command.run(argv)) : command.run(argv)),
});

export function loadQueue(person: string, root = repoRoot()): { path: string; items: QueueItem[]; body: string } {
  const path = queuePath(person, root);
  if (!existsSync(path)) return { path, items: [], body: "\n# Queue\n\nPostings found but not yet worked. `resumes queue next` suggests an order; the agent may work them in any order. Managed by `resumes queue`.\n" };
  const { data, body } = readDoc<QueueDoc>(path);
  return { path, items: Array.isArray(data.items) ? data.items : [], body };
}

export function saveQueue(person: string, items: QueueItem[], root = repoRoot()): string {
  return withQueueLock(person, root, () => {
    const { path, body } = loadQueue(person, root);
    writeDoc(path, { type: "queue", person, items }, body);
    return path;
  });
}

/**
 * Postings finished before the current run started, one JSON object a line, in a file for each month they were found:
 * the queue itself stays small enough to read and save at every step, and `queue add` still knows them all. A posting
 * can have several lines (reopened, then finished again): the last one holds, and an item back in the queue comes first.
 */
const finishedDir = (person: string, root: string) => join(personDir(person, root), "queue-finished");

export function loadFinished(person: string, root = repoRoot()): QueueItem[] {
  const dir = finishedDir(person, root), out = new Map<string, QueueItem>();
  if (!existsSync(dir)) return [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort()) {
    for (const [n, line] of readFileSync(join(dir, file), "utf8").split("\n").entries()) {
      if (!line.trim()) continue;
      try {
        const item = JSON.parse(line) as QueueItem;
        out.set(item.url, item);
      } catch {
        throw new Error(`${join(dir, file)}:${n + 1}: not a line of JSON; put it right (Git has the last good version) and retry`);
      }
    }
  }
  return [...out.values()];
}

/** Every posting the person's queue ever held: the ones in the queue, then the finished ones that left it. */
export function allItems(person: string, root = repoRoot()): QueueItem[] {
  const { items } = loadQueue(person, root), here = new Set(items.map((i) => i.url));
  return [...items, ...loadFinished(person, root).filter((i) => !here.has(i.url))];
}

/** Moves finished postings out of the queue; `run start` calls it. They are written down there before they leave here. */
export function moveFinished(person: string, root = repoRoot()): number {
  return withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root), done = items.filter((i) => i.status === "done");
    if (!done.length) return 0;
    const months = new Map<string, string>();
    for (const item of done) {
      const month = /^\d{4}-\d{2}/.exec(String(item.found))?.[0] ?? "0000-00";
      months.set(month, `${months.get(month) ?? ""}${JSON.stringify(item)}\n`);
    }
    mkdirSync(finishedDir(person, root), { recursive: true });
    for (const [month, lines] of months) {
      const path = join(finishedDir(person, root), `${month}.jsonl`);
      writeText(path, (existsSync(path) ? readFileSync(path, "utf8") : "") + lines);
    }
    saveQueue(person, items.filter((i) => i.status !== "done"), root);
    return done.length;
  });
}

/** Where the posting stands in `items`, brought back from the finished ones when it is only there; -1 when unknown. */
function locate(person: string, root: string, items: QueueItem[], is: (i: QueueItem) => boolean): number {
  const i = items.findIndex(is);
  if (i >= 0) return i;
  const finished = loadFinished(person, root).find(is);
  return finished ? items.push(finished) - 1 : -1;
}

/** How the reason of work closed out in bulk starts: by the pipeline's own limits, or on the person's word. */
export const EXPIRED = "expired:";
export const CLEARED = "cleared out:";
export const CLOSED_OUT = /^(?:skipped — )?(?:expired|cleared out):/;

export type Claim = { worker: string | undefined; claimed: string };

/**
 * The claim another worker holds on an item: it is in progress, claimed by a different worker (the unnamed one
 * included) within the pipeline's `queue_lease_minutes`. A lapsed claim, or an item claimed before claims existed,
 * is free to take.
 */
export function heldClaim(item: QueueItem, worker: string | undefined, leaseMinutes: number, now = Date.now()): Claim | null {
  if (item.status !== "in-progress" || !item.claimed || item.worker === worker) return null;
  const since = Date.parse(item.claimed);
  return Number.isFinite(since) && now - since < leaseMinutes * 60000 ? { worker: item.worker, claimed: item.claimed } : null;
}

/** Whether the worker took the item up itself, also when its claim has lapsed since. */
export const inHand = (item: QueueItem, worker: string | undefined): boolean => item.status === "in-progress" && item.worker === worker;

/** What a claim by `worker` writes on an item. */
const claimPatch = (worker: string | undefined): Partial<QueueItem> => ({ status: "in-progress", worker, claimed: new Date().toISOString() });

export type ClaimResult = { claimed: true; item: QueueItem } | { claimed: false; item: QueueItem; by: Claim } | null;

/** Claims a queued item for one worker under the queue lock, unless another worker's claim on it is still live; null when no item matches. */
export function claimItem(person: string, url: string, worker: string | undefined, root = repoRoot()): ClaimResult {
  return withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root);
    const key = normalizeUrl(url);
    const i = locate(person, root, items, (x) => normalizeUrl(x.url) === key);
    if (i < 0) return null;
    const by = heldClaim(items[i], worker, loadPipelineConfig(root).queue_lease_minutes);
    if (by) return { claimed: false, item: items[i], by };
    items[i] = withoutUndefined({ ...items[i], ...claimPatch(worker) });
    saveQueue(person, items, root);
    return { claimed: true, item: items[i] };
  });
}

/**
 * Claims the open items for an application record for one worker (`app new`), unless another worker's claim on one
 * is still live, which it returns instead of claiming.
 */
export function claimFor(person: string, record: Pick<Record_, "url" | "source">, worker: string | undefined, patch: Partial<QueueItem> = {}, root = repoRoot()): Claim | null {
  return withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root);
    const hits = itemsFor(items, record);
    const lease = loadPipelineConfig(root).queue_lease_minutes;
    for (const i of hits) {
      const by = heldClaim(items[i], worker, lease);
      if (by) return by;
      requireMine(person, worker, workOf(items[i]), items[i].url, root);
    }
    for (const i of hits) items[i] = withoutUndefined({ ...items[i], ...patch, ...claimPatch(worker) });
    if (hits.length) saveQueue(person, items, root);
    return null;
  });
}

/**
 * Puts an unfinished application back in the queue as one worker's work in progress, unless another worker's claim
 * on it is still live, which it returns instead. One the queue never held, or had closed, gets its entry (back).
 */
export function claimApplication(person: string, app: Application, worker: string | undefined, root = repoRoot()): Claim | null {
  return withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root);
    const r = app.record!;
    const keys = postingLinkKeys(r);
    const i = locate(person, root, items, (q) => q.application === app.name || postingLinkKeys(q).some((key) => keys.includes(key)));
    const by = i < 0 ? null : heldClaim(items[i], worker, loadPipelineConfig(root).queue_lease_minutes);
    if (by) return by;
    // A record without a link gets an address of its own: a source label is shared by other postings.
    const base: QueueItem = i < 0 ? { url: String(r.url ?? `application:${app.name}`), company: String(r.company), role: String(r.role), found: today(), status: "queued" } : items[i];
    const next = withoutUndefined({ ...base, ...claimPatch(worker), outcome: undefined, note: undefined, rule: undefined, application: app.name, closes: deadlineOf(r) ?? base.closes });
    if (i < 0) items.push(next);
    else items[i] = next;
    saveQueue(person, items, root);
    return null;
  });
}

const withoutUndefined = (item: QueueItem): QueueItem => Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined)) as QueueItem;

export type AddResult = { added: boolean; reason?: "queued" | "applied"; item?: QueueItem; match?: DuplicateMatch };

/**
 * Adds a posting unless it is already queued or already applied for (the same link, or the same requisition).
 * A posting whose company and title only resemble an earlier application is added, with `match` naming it. One that was
 * ruled out was judged for one worker's setup, so a worker with another may still add it.
 */
export function enqueue(person: string, item: Omit<QueueItem, "found" | "status"> & Partial<Pick<QueueItem, "found" | "status">>, root = repoRoot(), apps = listApplications(person, root)): AddResult {
  return withQueueLock(person, root, () => enqueueUnlocked(person, item, root, apps));
}

function enqueueUnlocked(person: string, item: Omit<QueueItem, "found" | "status"> & Partial<Pick<QueueItem, "found" | "status">>, root: string, apps: Application[]): AddResult {
  const { items } = loadQueue(person, root);
  const keys = postingLinkKeys(item);
  const same = (i: QueueItem) => postingLinkKeys(i).some((key) => keys.includes(key));
  const existing = items.find(same) ?? loadFinished(person, root).find(same);
  const judged = existing?.outcome === "skipped" && !existing.application && existing.for !== item.for && !CLOSED_OUT.test(existing.note ?? "");
  if (existing && !judged) return { added: false, reason: "queued", item: existing };
  const match = findDuplicate(person, { company: item.company, role: item.role, url: item.url, source: item.source }, root, apps);
  if (match && match.by !== "title") return { added: false, reason: "applied", match };
  const next: QueueItem = { found: today(), status: "queued", ...item, url: item.url };
  saveQueue(person, [...items.filter((i) => i !== existing), next], root);
  return { added: true, item: next, ...(match ? { match } : {}) };
}

export type Skip = { url: string; company?: string; role?: string; source?: string; reason: string; rule?: string };

/**
 * Rules postings out, all in one pass over the queue; returns for each why it was left alone, or null when it is
 * skipped now. What another worker has in hand or was given is theirs to judge.
 */
export function skipPostings(person: string, skips: Skip[], worker: string | undefined, root = repoRoot()): (string | null)[] {
  const apps = listApplications(person, root);
  return withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root), byLink = new Map<string, QueueItem>();
    const known = (item: QueueItem) => postingLinkKeys(item).forEach((key) => byLink.set(key, item));
    [...loadFinished(person, root), ...items].forEach(known);
    const lease = loadPipelineConfig(root).queue_lease_minutes, { owners, takes } = ownership(person, root), found = finder(person, worker, root);
    const left = skips.map((s) => {
      const item = postingLinkKeys(s).map((key) => byLink.get(key)).find(Boolean);
      if (item?.status === "done") return `already ${item.outcome ?? "done"}`;
      const claim = item && heldClaim(item, worker, lease);
      if (claim) return `${claim.worker ? `worker ${claim.worker}` : "the unnamed worker"} is working it`;
      const work = item && workOf(item, apps.find((x) => x.name === item.application)?.record);
      if (work && !takes(worker, work) && !inHand(item, worker)) return owners(work).length ? `it is worker ${owners(work).join(" or ")}'s to judge` : "it is for the workers without a part of their own";
      const match = item ? null : findDuplicate(person, { company: s.company, role: s.role, url: s.url, source: s.source }, root, apps);
      if (match && match.by !== "title") return `already applied for, same ${match.by}: ${match.app.name}`;
      const next = withoutUndefined({ found: today(), url: s.url, company: s.company, role: s.role, source: s.source, for: found, ...item, status: "done", outcome: "skipped", note: s.reason, rule: s.rule ?? item?.rule });
      if (item) items[items.indexOf(item)] = next;
      else items.push(next);
      known(next);
      return null;
    });
    if (left.includes(null)) saveQueue(person, items, root);
    return left;
  });
}

const outcomeOf = (r: Record_) => (r.status === "blocked" ? "held" : wasSent(r) ? "submitted" : r.status);

/** The open queue items for one application: those that name it, or whose link is its employer link or its job-board link. */
function itemsFor(items: QueueItem[], record: Pick<Record_, "url" | "source">, name?: string): number[] {
  const keys = postingLinkKeys(record);
  return items.flatMap((q, i) => (q.status !== "done" && ((name !== undefined && q.application === name) || postingLinkKeys(q).some((key) => keys.includes(key))) ? [i] : []));
}

/** Updates the queue items for an application record (submit, hold, skip, or a new score); returns how many changed. */
export function updateFor(person: string, record: Pick<Record_, "url" | "source">, patch: Partial<QueueItem>, root = repoRoot()): number {
  return withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root);
    const hits = itemsFor(items, record, patch.application);
    for (const i of hits) items[i] = { ...items[i], ...patch };
    if (hits.length) saveQueue(person, items, root);
    return hits.length;
  });
}

/**
 * Closes open queue items whose application already moved on (submitted, held, or skipped) but whose queue entry was
 * never updated, so they stop coming back. Returns how many it closed.
 */
export function syncQueue(person: string, root = repoRoot()): number {
  // The records are read before the lock, since there can be many; each one about to close an item is read again under it.
  const apps = listApplications(person, root);
  return withQueueLock(person, root, () => syncQueueUnlocked(person, root, apps));
}

function syncQueueUnlocked(person: string, root: string, apps: Application[]): number {
  const { items } = loadQueue(person, root);
  let closed = 0;
  // A posting whose own close date has passed accepts no more applications: closed as skipped, with the date as the reason.
  const todayStr = today();
  for (const [i, item] of items.entries()) {
    if (item.status === "queued" && item.closes && item.closes < todayStr) {
      items[i] = { ...item, status: "done", outcome: "skipped", note: `close date ${item.closes} passed` };
      closed++;
    }
  }
  for (const app of apps) {
    if (!app.record || app.record.status === "drafted") continue;
    const hits = itemsFor(items, app.record, app.name);
    // Another worker may have taken the application up since: its claim stands.
    const r = hits.length && app.recordPath ? (peek(app.recordPath) as Record_ | null) : null;
    if (!r || r.status === "drafted") continue;
    for (const i of hits) {
      items[i] = { ...items[i], status: "done", outcome: outcomeOf(r), application: app.name };
      closed++;
    }
  }
  if (closed) saveQueue(person, items, root);
  return closed;
}

/** `tier`: 0 in progress, 1 the person's picks and priority employers, 2 the rest; `closing`: its deadline is near. */
export type Ranked = { item: QueueItem; why: string[]; tier: number; stale: boolean; closing: boolean };

const daysSince = (date: string) => Math.floor((Date.now() - Date.parse(`${date}T00:00:00`)) / 86400000);

/**
 * The open items in a suggested order, each with why it is there: work already in progress, then the person's own
 * picks and priority employers, then the rest; within each, postings about to close first (soonest first), then fresh
 * before stale; higher scores, then newer postings, first. The order is a default: the agent may take any item when it
 * has a reason.
 */
export function rankQueue(person: string, root = repoRoot(), worker?: string, apps: Application[] = listApplications(person, root)): Ranked[] {
  const { items } = loadQueue(person, root);
  const cfg = loadPipelineConfig(root);
  const now = Date.now();
  const staleDays = cfg.stale_queue_days;
  const todayStr = today();
  const employers = loadEmployers(person, root).items;
  // Risk holds stay on their application rather than being repeatedly offered as the next job.
  // Legacy records without screening metadata are left alone until a new progression action.
  // One whose submit was clicked and never recorded is no posting to continue: the worklist hands it out to be checked.
  const apart = apps.filter((a) => a.record && ((a.record.scam_review && scamBlocked(a.record)) || (a.record.status === "drafted" && a.record.submit_clicked)));
  const apartLinks = new Set(apart.flatMap((a) => postingLinkKeys(a.record!)));
  const apartNames = new Set(apart.map((a) => a.name));
  // Another worker's live claim keeps an item out of this worker's suggestions; a lapsed one is open to anyone.
  const ranked = items.filter((i) => i.status !== "done" && !heldClaim(i, worker, cfg.queue_lease_minutes, now) && !apartNames.has(i.application ?? "") && !postingLinkKeys(i).some((key) => apartLinks.has(key))).map((item) => {
    const why: string[] = [];
    const lapsed = item.status === "in-progress" && item.worker !== worker && !!item.claimed;
    if (item.status === "in-progress") why.push(lapsed ? `claim by ${item.worker ?? "the unnamed worker"} lapsed` : "in progress");
    if (item.pick) why.push("the person's pick");
    const priority = item.company ? findEmployer(person, item.company, root, employers)?.priority === true : false;
    if (priority) why.push("priority employer");
    const age = daysSince(item.posted ?? item.found);
    const stale = daysSince(item.found) >= staleDays;
    if (item.score !== undefined) why.push(`score ${item.score}`);
    why.push(item.posted ? `posted ${item.posted}` : `found ${item.found}`);
    if (stale) why.push("stale");
    // Days until the posting stops accepting applications; only a close date within reach changes the order.
    const toClose = item.closes ? Math.round((Date.parse(`${item.closes}T00:00:00`) - Date.parse(`${todayStr}T00:00:00`)) / 86400000) : undefined;
    const closing = toClose !== undefined && toClose >= 0 && toClose <= cfg.closing_soon_days ? toClose : undefined;
    if (item.closes) why.push(closing === undefined ? `closes ${item.closes}` : `closes ${item.closes} (${closing === 0 ? "today" : `in ${closing} day${closing === 1 ? "" : "s"}`})`);
    const tier = item.status === "in-progress" && !lapsed ? 0 : item.pick || priority ? 1 : 2;
    return { item, why, tier, stale, age, closing };
  });
  ranked.sort((a, b) => a.tier - b.tier || (a.closing ?? Infinity) - (b.closing ?? Infinity) || Number(a.stale) - Number(b.stale) || (b.item.score ?? -1) - (a.item.score ?? -1) || a.age - b.age);
  return ranked.map(({ item, why, tier, stale, closing }) => ({ item, why, tier, stale, closing: closing !== undefined }));
}

/** The first item of `rankQueue`. */
export function nextItem(person: string, root = repoRoot(), worker?: string): QueueItem | null {
  return rankQueue(person, root, worker)[0]?.item ?? null;
}

export function updateItem(person: string, url: string, patch: Partial<QueueItem>, root = repoRoot()): QueueItem | null {
  return withQueueLock(person, root, () => {
    const { items } = loadQueue(person, root);
    const key = normalizeUrl(url);
    const i = locate(person, root, items, (x) => normalizeUrl(x.url) === key);
    if (i < 0) return null;
    items[i] = { ...items[i], ...patch };
    saveQueue(person, items, root);
    return items[i];
  });
}

/** Skipped postings and applications ruled out under one catalog id (or every rule, keyed by id, when none is given). */
export function skipsByRule(person: string, root = repoRoot()): Map<string, { queue: QueueItem[]; apps: Application[] }> {
  const out = new Map<string, { queue: QueueItem[]; apps: Application[] }>();
  const slot = (rule: string) => out.get(rule) ?? out.set(rule, { queue: [], apps: [] }).get(rule)!;
  const apps = listApplications(person, root);
  for (const i of allItems(person, root)) {
    if (i.outcome !== "skipped" || CLOSED_OUT.test(i.note ?? "")) continue;
    // A skipped application has its own record; count it there, once.
    if (i.application && apps.some((x) => x.name === i.application && x.record?.status === "skipped")) continue;
    slot(i.rule ?? "").queue.push(i);
  }
  // What was closed out for its age is not waiting on that answer any more.
  const closedOut = (a: Application) => CLOSED_OUT.test((Array.isArray(a.record?.events) ? a.record.events : []).filter((e) => e?.kind === "skipped").at(-1)?.note ?? "");
  for (const app of apps) if (app.record?.status === "skipped" && !closedOut(app)) slot(String(app.record.skip_rule ?? "")).apps.push(app);
  return out;
}
