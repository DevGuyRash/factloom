import { readFileSync } from "node:fs";
import { flag, has, parseArgs } from "../lib/args.ts";
import { describeApplication, findApplication, findDuplicate, listApplications } from "../lib/applications.ts";
import { batchOver } from "../lib/batch.ts";
import { checkpoint, notSaving } from "../lib/checkpoint.ts";
import type { Command } from "../lib/command.ts";
import { findEmployer } from "../lib/employers.ts";
import { loadPipelineConfig } from "../lib/pipeline-config.ts";
import { afterQueueLock, allItems, claimItem, enqueue, loadQueue, skipsByRule, syncQueue, updateItem, withQueueLock, type QueueItem } from "../lib/queue.ts";
import { rel, repoRoot, resolvePerson, today } from "../lib/repo.ts";
import { logEvent, logWorker, workerOf } from "../lib/runlog.ts";
import { normalizeUrl } from "../lib/text.ts";
import { approvalAdvice, approvalOpen } from "../lib/standing.ts";
import { loadWorker } from "../lib/workers.ts";
import { calendarDate } from "../lib/when.ts";
import { closedOutLine, closeOut, expireOpen, startApplication, worklist } from "../lib/worklist.ts";

/** An onboarding-catalog id: lowercase dotted words, such as prefs.travel or experience.years.python. */
const CATALOG_ID = /^[a-z][a-z0-9-]*(?:\.[a-z0-9<>-]+)+$/;

function daysSince(dateStr: string): number {
  return Math.floor((Date.now() - Date.parse(`${dateStr}T00:00:00`)) / 86400000);
}

function fmt(i: QueueItem): string {
  return `[${i.status}${i.status === "in-progress" && i.claimed ? ` by ${i.worker ?? "unnamed worker"}` : ""}]${i.score !== undefined ? ` score=${i.score}` : ""} ${i.company ?? "?"} — ${i.role ?? "?"} (${i.posted ? `posted ${i.posted}, ` : ""}found ${i.found}${i.closes ? `, closes ${i.closes}` : ""}) ${i.url}`;
}

function resolveUrl(items: QueueItem[], ref: string): string {
  const byUrl = items.find((i) => normalizeUrl(i.url) === normalizeUrl(ref));
  if (byUrl) return byUrl.url;
  const idx = Number(ref);
  if (Number.isInteger(idx) && items[idx - 1]) return items[idx - 1].url;
  throw new Error(`no queue item matches ${ref}`);
}

/**
 * Manages the posting queue: `add` refuses what is already queued or applied for and blocked employers; `next`
 * suggests what to work, queued postings and unfinished applications alike (held ones whose time has come, ones
 * started and left, follow-ups due), with its reasons; `list` separates stale items. Both close items whose
 * application moved on or whose close date passed.
 */
const command: Command = {
  name: "queue",
  summary: "Manage the posting queue: add, list, next, skip, start, done, drop, reopen, clear",
  usage: [
    "resumes queue add --url U [--company C] [--role R] [--source S] [--posted YYYY-MM-DD] [--closes YYYY-MM-DD] [--score N] [--pick] [--worker w] [--person p]",
    "resumes queue list [--rule <catalog-id>] [--person p]",
    "resumes queue next [--count N] [--all-due] [--worker w] [--person p]",
    "resumes queue skip --url U [--company C] [--role R] [--source S] --reason TEXT [--rule <catalog-id>] [--no-log] [--worker w] [--person p]",
    "resumes queue skip --from <file|-> [--no-log] [--worker w] [--person p]",
    "resumes queue start <url|#|application> [--worker w] [--person p]",
    "resumes queue done <url|#> --outcome submitted|skipped|held [--note TEXT] [--person p]",
    "resumes queue drop <url|#> [--note TEXT] [--person p]",
    "resumes queue reopen <url|#> [--note TEXT] [--person p]",
    "resumes queue clear [--all] [--older-than <days>] [--dry-run] [--person p]",
  ].join("\n       "),
  run(argv) {
    const [sub, ...rest] = argv;
    const a = parseArgs(rest, ["pick", "no-log", "all-due", "dry-run", "all"]);
    const person = resolvePerson(flag(a, "person"));
    const worker = workerOf(flag(a, "worker"));

    if (sub === "add") {
      const url = flag(a, "url");
      if (!url) throw new Error("queue add needs --url");
      const company = flag(a, "company");
      const employer = company ? findEmployer(person, company) : null;
      if (employer?.blocked) {
        console.error(`${company} is blocked (employers list entry "${employer.company}"${employer.reason ? `: ${employer.reason}` : ""})`);
        return 1;
      }
      const posted = flag(a, "posted");
      if (posted && !calendarDate(posted)) throw new Error("--posted takes a real YYYY-MM-DD date");
      const closes = flag(a, "closes");
      if (closes && !calendarDate(closes)) throw new Error("--closes takes a real YYYY-MM-DD date, the last day the posting accepts applications");
      const scoreStr = flag(a, "score");
      const result = enqueue(person, {
        url, company, role: flag(a, "role"), source: flag(a, "source"), score: scoreStr ? Number(scoreStr) : undefined,
        ...(posted ? { posted } : {}), ...(closes ? { closes } : {}), ...(has(a, "pick") ? { pick: true } : {}), ...(loadWorker(person, worker)?.data.resumes ? { for: worker } : {}),
      });
      if (!result.added) {
        console.log(result.reason === "queued"
          ? `not added: already queued (${result.item!.status}${result.item!.outcome ? `, ${result.item!.outcome}` : ""}) ${result.item!.url}`
          : `not added: already applied for, same ${result.match!.by}: ${rel(result.match!.app.dir)} (${describeApplication(result.match!.app)})`);
        return 0;
      }
      console.log(`queued ${result.item!.url}`);
      if (result.match) console.log(`  possible duplicate of ${rel(result.match.app.dir)} (${describeApplication(result.match.app)}): compare the postings before applying`);
      return 0;
    }

    if (sub === "skip") {
      // A posting ruled out from its listing or first lines needs no application directory: the queue keeps the
      // link and the reason, and `queue add` will not take it again. Each posting is its own line in the run log,
      // so the counts are postings, never batches.
      if (!has(a, "no-log")) logWorker(person, worker);
      const apps = listApplications(person);
      const skipOne = (s: { url: string; company?: string; role?: string; source?: string; reason: string; rule?: string }) => {
        const added = enqueue(person, { url: s.url, company: s.company, role: s.role, source: s.source }, undefined, apps);
        if (!added.added && added.reason === "applied") {
          console.log(`not skipped: already applied for, same ${added.match!.by}: ${rel(added.match!.app.dir)}`);
          return;
        }
        const before = added.added ? undefined : added.item!;
        if (before?.status === "done" && ["submitted", "held"].includes(before.outcome ?? "")) {
          console.log(`not skipped: already ${before.outcome}: ${before.url}`);
          return;
        }
        updateItem(person, added.item!.url, { status: "done", outcome: "skipped", note: s.reason, ...(s.rule ? { rule: s.rule } : {}) });
        if (!has(a, "no-log")) afterQueueLock(() => logEvent(person, "skipped", `${s.company ?? "?"} — ${s.role ?? "?"}: ${s.reason} (${s.url})`, undefined, worker));
        console.log(`skipped ${s.url}: ${s.reason}`);
      };
      const from = flag(a, "from");
      if (from !== undefined) {
        // One posting per line: url, company, role, reason, and optionally the catalog id that ruled it out,
        // separated by tabs (company and role may be empty).
        // Validate every row before saving any of them, so correcting a malformed file won't log earlier rows twice.
        const skips = readFileSync(from === "-" ? 0 : from, "utf8").split("\n").flatMap((raw, index) => {
          if (!raw.trim()) return [];
          // Split before trimming so an empty first cell can't move the company into the URL.
          const [rawUrl, company, role, ...why] = raw.split("\t");
          const url = rawUrl.trim();
          while (why.length && !why[why.length - 1].trim()) why.pop(); // Ignore padding after the last populated column.
          const rule = why.length > 1 && CATALOG_ID.test(why[why.length - 1].trim()) ? why.pop()!.trim() : undefined;
          const reason = why.join(" ").trim();
          if (!url || !reason) throw new Error(`queue skip --from line ${index + 1}: missing ${url ? "reason" : "URL"}; expected url<TAB>company<TAB>role<TAB>reason[<TAB>catalog-id]`);
          return [{ url, company: company || undefined, role: role || undefined, reason, rule }];
        });
        withQueueLock(person, repoRoot(), () => skips.forEach(skipOne));
        return 0;
      }
      const url = flag(a, "url");
      const reason = flag(a, "reason");
      if (!url || !reason) throw new Error("queue skip needs --url and --reason, or --from <file|->");
      skipOne({ url, company: flag(a, "company"), role: flag(a, "role"), source: flag(a, "source"), reason, rule: flag(a, "rule") });
      return 0;
    }

    if (sub === "next") {
      const over = batchOver(person, worker);
      if (over) {
        console.log(over);
        return 0;
      }
    }

    if (sub === "list" || sub === "next") {
      const closed = syncQueue(person);
      if (closed) console.log(`closed ${closed} queue item(s): their application had moved on, or their close date had passed`);
      const expired = expireOpen(person);
      if (expired) console.log(expired);
    }

    if (sub === "list" && flag(a, "rule")) {
      // What one answer or constraint ruled out, to look at again when it changes.
      const rule = flag(a, "rule")!;
      const hit = skipsByRule(person).get(rule) ?? { queue: [], apps: [] };
      console.log(`${hit.queue.length + hit.apps.length} skipped under ${rule}`);
      for (const i of hit.queue) console.log(`${fmt(i)}\n  ${i.note ?? ""}`);
      for (const x of hit.apps) console.log(`[application] ${rel(x.dir)} (${describeApplication(x)})`);
      return 0;
    }

    if (sub === "list") {
      const { items } = loadQueue(person);
      const cfg = loadPipelineConfig();
      const open = items.filter((i) => i.status !== "done");
      const stale = open.filter((i) => daysSince(i.found) >= cfg.stale_queue_days);
      const fresh = open.filter((i) => daysSince(i.found) < cfg.stale_queue_days);
      console.log(`${fresh.length} queued, ${stale.length} stale (>=${cfg.stale_queue_days}d), ${allItems(person).length - open.length} done`);
      for (const i of fresh) console.log(fmt(i));
      if (stale.length) {
        console.log("-- stale --");
        for (const i of stale) console.log(fmt(i));
      }
      return 0;
    }

    if (sub === "next") {
      // A suggested order with its reasons; any item may be taken first when there is a reason to.
      const count = Math.max(1, Number(flag(a, "count") ?? 1) || 1);
      const { items: work, deferred } = worklist(person, { worker, all: has(a, "all-due") });
      const waiting = !deferred ? "" : approvalOpen(person)
        ? `${deferred} unfinished application(s) wait for the person's consent.standing-approval answer, since nothing can be sent without it: ${approvalAdvice(person)}`
        : `${deferred} more unfinished application(s) are due after today's share: \`queue next --all-due\` hands them out once the leads run out`;
      for (const w of work.slice(0, count)) {
        if (w.kind !== "posting") {
          console.log(`${w.line}\n  why: ${w.why.join("; ")}\n  do: ${w.act}`);
          continue;
        }
        const { item, why, stale } = w.posting;
        console.log(`${fmt(item)}\n  why: ${why.join(", ")}`);
        if (stale) console.log("  do: check that the posting is still open first; queue skip when it has closed");
        const app = findDuplicate(person, { url: item.url, source: item.source });
        if (app) console.log(`  application: ${rel(app.app.dir)} (${app.app.record?.status ?? "no record"}): continue it rather than starting another`);
      }
      if (!work.length) console.log("nothing left to work: take the next search (searches next)");
      else if (work.length > count) console.log(`${work.length - count} more to work after this`);
      if (waiting) console.log(waiting);
      return 0;
    }

    if (sub === "start" || sub === "done" || sub === "drop" || sub === "reopen") {
      const ref = a._[0];
      if (!ref) throw new Error(`queue ${sub} needs <url|#>`);
      const items = allItems(person);
      const queued = items.some((i) => normalizeUrl(i.url) === normalizeUrl(ref)) || /^\d+$/.test(ref) ? items.find((i) => i.url === resolveUrl(items, ref)) : undefined;
      const started = sub !== "start" || !queued ? null : queued.application ? findApplication(person, queued.application) : findDuplicate(person, { url: queued.url, source: queued.source })?.app ?? null;
      if (sub === "start" && (!queued || started?.record?.status === "blocked")) {
        // An unfinished application (held, or started and left) goes back to being this worker's work in progress.
        const app = started ?? findApplication(person, ref);
        const by = startApplication(person, app, worker);
        if (by) {
          console.error(`${rel(app.dir)} is being worked by ${by.worker ? `worker ${by.worker}` : "the unnamed worker"} (claimed ${by.claimed}); take something else (queue next)`);
          return 1;
        }
        console.log(`started ${rel(app.dir)}${worker ? ` for worker ${worker}` : ""}: finish it with app submit, app hold, or app skip (a follow-up with app follow-up)`);
        return 0;
      }
      const url = resolveUrl(items, ref);
      if (sub === "reopen") {
        // A skipped or dropped posting comes back when what ruled it out has changed.
        // Its age counts from now, or it would close again for being old.
        updateItem(person, url, { status: "queued", outcome: undefined, rule: undefined, note: flag(a, "note"), found: today() });
        console.log(`reopened ${url}`);
        return 0;
      }
      if (sub === "start") {
        // A claim keeps other workers off the posting while this one works it.
        const result = claimItem(person, url, worker)!;
        if (!result.claimed) {
          console.error(`${url} is being worked by ${result.by.worker ? `worker ${result.by.worker}` : "the unnamed worker"} (claimed ${result.by.claimed}); take another posting (queue next). Its claim lapses after the pipeline's queue_lease_minutes.`);
          return 1;
        }
        console.log(`started ${url}${worker ? ` for worker ${worker}` : ""}`);
        return 0;
      }
      if (sub === "done") {
        const outcome = flag(a, "outcome");
        if (!outcome || !["submitted", "skipped", "held"].includes(outcome)) throw new Error("queue done needs --outcome submitted|skipped|held");
        // A hold lives on its application, which brings it back; without one the posting would be lost.
        if (outcome === "held" && !findDuplicate(person, { url })) throw new Error("only an application can be held, so that it comes back: app new, then app hold; or leave the posting queued, or queue skip it");
        updateItem(person, url, { status: "done", outcome, note: flag(a, "note") });
        console.log(`done ${url} (${outcome})`);
        return 0;
      }
      updateItem(person, url, { status: "done", outcome: "dropped", note: flag(a, "note") });
      console.log(`dropped ${url}`);
      return 0;
    }

    if (sub === "clear") {
      // A clean start on the person's word. What is merely old closes by itself (`open_days`, `open_limit`).
      const all = has(a, "all"), days = Number(flag(a, "older-than"));
      if (all === has(a, "older-than") || (!all && (!Number.isInteger(days) || days < 1))) throw new Error("queue clear needs --all, or --older-than <days> with a whole number of at least 1");
      const dry = has(a, "dry-run");
      return (async () => {
        // Git keeps what leaves the inbox, so it is saved first; when that fails, the inbox stays as it is.
        const unsaved = !dry && !notSaving(repoRoot()) && (await checkpoint()).state === "failed";
        const r = closeOut(person, all ? { all: true } : { olderThan: days }, dry, undefined, unsaved);
        console.log(`${closedOutLine(r, dry) ?? "nothing to close"}${r.clicked ? `; ${r.clicked} whose submit was clicked stay open, since they may have been sent` : ""}${r.inHand ? `; ${r.inHand} a worker has in hand right now left alone` : ""}${r.unreadable.length ? `; not closed, their records need repair: ${r.unreadable.join(", ")}` : ""}${unsaved ? "; the inbox stays until Git can save it" : ""}`);
        if (dry) for (const name of r.applications) console.log(`  ${name}`);
        return 0;
      })();
    }

    console.error(`unknown queue subcommand ${sub ?? ""}`.trim());
    return 2;
  },
};
export default command;
