import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applicationRecordProseLines } from "./application-history.ts";
import { listApplications, type Record_ } from "./applications.ts";
import { peek, readDoc } from "./frontmatter.ts";
import { answerLookup, followUpState, holdPlan } from "./holds.ts";
import { dropWaiting, factsWithoutExperience, importedNotes } from "./intake.ts";
import { normalizePayPeriod, PAY_PERIOD_USAGE, type PayPeriod } from "./pay-period.ts";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { loadQueue } from "./queue.ts";
import { findByType, personDir, rel, repoRoot, today } from "./repo.ts";
import { dueSearches } from "./searches.ts";
import { FILE_NAMES, INTERVIEW_STATUS, RESPONDED_STATUS, TERMINAL_APPLICATION_STATUS } from "./schema.ts";
import { scamBlocked, scamState, scamReasons } from "./scam.ts";
import { relative } from "./when.ts";

export type GroupCounts = { total: number; responded: number; interview: number };
export type StatsReport = {
  byVariant: Record<string, GroupCounts>;
  byCoverLetter: Record<string, GroupCounts>;
  bySource: Record<string, GroupCounts>;
  bySite: Record<string, GroupCounts>;
};

function bump(map: Record<string, GroupCounts>, key: string, record: Record_) {
  const k = key || "(unknown)";
  const c = (map[k] ??= { total: 0, responded: 0, interview: 0 });
  c.total++;
  const events = Array.isArray(record.events) ? record.events : [];
  const statuses = [record.status, ...events.map((e) => e.status ?? "")];
  if (statuses.some((s) => RESPONDED_STATUS.includes(s))) c.responded++;
  if (statuses.some((s) => INTERVIEW_STATUS.includes(s)) || events.some((e) => e.kind === "interview-attended")) c.interview++;
}

/** Statuses of an application that went to the employer. */
const SENT = new Set(["submitted", "rejected", "interviewing", "offer", "closed", "hired", "started", "not-hired"]);

/** Keep known employer interaction through later outcomes, even when its original applied date is unknown.
 * Reading history is evidence for counts only: it never invents an applied/contact date on the record.
 * Work-not-available alone can describe a posting closed before applying, so it needs earlier sent evidence.
 */
export const wasSent = (r: Pick<Record_, "status" | "applied" | "events">) => SENT.has(r.status) || !!r.applied ||
  (Array.isArray(r.events) && r.events.some((e) => e && (e.kind === "submitted" || e.kind === "interview-attended" || SENT.has(e.status ?? ""))));

/** Where a posting was found: a link's host, or the source label as given. */
const sourceKey = (source: unknown) => {
  const s = String(source ?? "").trim();
  try {
    // A label with a colon can parse as a URL scheme without having a host.
    const { host } = new URL(s);
    return host ? host.replace(/^www\./, "") : s;
  } catch {
    return s || "(unknown)";
  }
};

/**
 * Response and interview counts over the applications actually sent, grouped by resume variant, cover-letter use,
 * source (the site a posting was found on), and site. Small samples stay visible via `total`.
 */
export function computeStats(person: string, root = repoRoot()): StatsReport {
  const out: StatsReport = { byVariant: {}, byCoverLetter: {}, bySource: {}, bySite: {} };
  for (const app of listApplications(person, root)) {
    const r = app.record;
    if (!r || !wasSent(r)) continue;
    bump(out.byVariant, String(r.resume ?? "(none)"), r);
    bump(out.byCoverLetter, r.cover_letter === "yes" ? "yes" : "no", r);
    bump(out.bySource, sourceKey(r.source || r.url), r);
    bump(out.bySite, String(r.site ?? "(unknown)"), r);
  }
  return out;
}

export type PayRow = { key: string; min: number; median: number; max: number; n: number };

function annualize(value: number, period: PayPeriod, hoursPerYear: number): number {
  switch (period) {
    case "hour": return value * hoursPerYear;
    case "month": return value * 12;
    case "week": return value * 52;
    case "year": return value;
  }
}

/** Pay ranges from posting snapshots, normalized to annual (shared/pipeline.yaml's hours_per_year), grouped by variant, role, or site. */
export function aggregatePay(person: string, by: "variant" | "role" | "site" = "variant", root = repoRoot()): { rows: PayRow[]; warnings: string[] } {
  const warnings: string[] = [];
  const { hours_per_year } = loadPipelineConfig(root);
  const groups = new Map<string, number[]>();
  for (const app of listApplications(person, root)) {
    const r = app.record;
    const p = app.posting as Record<string, unknown> | null;
    if (!p) continue;
    const endpoints = [p.pay_min, p.pay_max].filter((v) => typeof v === "number");
    if (!endpoints.length) continue;
    // Older posting snapshots use a blank YAML field (null) for an omitted unit.
    const rawPeriod = p.pay_period;
    const period = rawPeriod == null ? "year" : normalizePayPeriod(rawPeriod);
    if (period === undefined) {
      const detail = typeof rawPeriod === "string" ? ` ${JSON.stringify(rawPeriod)}` : " (expected text)";
      warnings.push(`${rel(app.postingPath ?? app.dir, root)}: skipped pay with unsupported pay_period${detail}; expected ${PAY_PERIOD_USAGE}`);
      continue;
    }
    if (period === "hour" && (!Number.isFinite(hours_per_year) || hours_per_year <= 0)) {
      throw new Error("hours_per_year must be a finite positive number for hourly pay; fix the pipeline.yaml value or omit the custom override.");
    }
    const vals = endpoints.map((amount) => annualize(amount, period, hours_per_year));
    const key = String(by === "variant" ? r?.resume ?? "(none)" : by === "role" ? r?.role ?? "(unknown)" : r?.site ?? "(unknown)");
    let arr = groups.get(key);
    if (!arr) { arr = []; groups.set(key, arr); }
    arr.push(...vals);
  }
  const rows: PayRow[] = [];
  for (const [key, vals] of groups) {
    const sorted = [...vals].sort((a, b) => a - b);
    const center = Math.floor(sorted.length / 2);
    const mid = sorted.length % 2 === 0 ? sorted[center - 1] / 2 + sorted[center] / 2 : sorted[center];
    rows.push({ key, min: Math.round(sorted[0]), median: Math.round(mid), max: Math.round(sorted[sorted.length - 1]), n: vals.length });
  }
  return { rows: rows.sort((a, b) => a.key.localeCompare(b.key)), warnings };
}

export type PendingSnapshot = {
  statusCounts: Record<string, number>;
  scamReviews: { dir: string; company: string; role: string; state: string; reasons: string[] }[];
  /** Held applications, each with whether its time to be worked again has come, and what it waits for when not. */
  held: { dir: string; company: string; role: string; reason: string; kind?: string; waitsOn?: string; retryWhen?: string; due?: string; closes?: string; ready: boolean; until?: string; person: boolean; on?: string; clicked: boolean }[];
  /** Applications whose final submit was clicked (`app submitting`) but never recorded as sent: check the site, never resend. */
  submitClicked: { dir: string; company: string; role: string; at: string }[];
  /** Sent applications with a step still to come (an assessment, an account at the employer), and when it is due. */
  pendingSteps: { dir: string; company: string; role: string; pending: string; due?: string }[];
  /** Interviews still to come, and those of the last week, soonest first; `thankYou` is whether a thank-you was drafted. */
  interviews: { dir: string; company: string; role: string; at: string; ms: number; when: string; thankYou: boolean }[];
  /** Application records whose frontmatter does not parse, so no command can see them. */
  unreadable: { dir: string; error: string }[];
  queueOpen: number;
  queueStale: number;
  /** Follow-ups due where someone can be written to, and how many are past due with nobody to write to or too late to help. */
  followupsDue: { dir: string; company: string; role: string; followUp: string }[];
  followupsMoot: number;
  inboxCount: number;
  guidesNeedingReview: { path: string }[];
  /** Guides never researched, or researched longer ago than the pipeline's guide_research_days. */
  guidesNeedingResearch: { path: string; researched: string | null }[];
  searchesDue: number;
  /** Resume intake: files waiting in drop/, and imported resumes not yet written into facts.yaml. */
  intake: { dropWaiting: number; pending: { path: string; status: string }[]; noExperienceYet: boolean };
};

function daysSince(dateStr: string): number {
  return Math.floor((Date.now() - Date.parse(`${dateStr}T00:00:00`)) / 86400000);
}

const HELD_LINE = /^- (\d{4}-\d{2}-\d{2}): held — (.*)$/;

/**
 * Why a held application waits: the last authored `- <date>: held — <reason>` line, or the first prose
 * line of a record held by hand. Page excerpts and other literal Markdown are not hold notes.
 */
export function heldReason(recordPath: string | null): string {
  if (!recordPath) return "";
  const lines = applicationRecordProseLines(readDoc(recordPath).body).map((l) => l.trim());
  const held = lines.map((l) => l.match(HELD_LINE)).filter((m) => m !== null).pop();
  // The due time is shown as its own field, and what was tried is for whoever retries it: the note line keeps both
  // for whoever reads the record, and the waiting list shows what the hold waits on.
  if (held) return `${held[2].replace(/; tried: .*$/, "").replace(/ \(due [^)]*\)$/, "")} (since ${held[1]})`;
  return lines.find((l) => l && !l.startsWith("#") && !l.startsWith("<!--")) ?? "";
}

/**
 * Everything "pending" for a person in one pass: status counts, held reasons, queue and search
 * staleness, follow-ups due, inbox size, and guides awaiting review. Drives both `status` (plain
 * text) and `dashboard` (written to a file via the dashboard template).
 */
export function pendingSnapshot(person: string, root = repoRoot()): PendingSnapshot {
  const cfg = loadPipelineConfig(root);
  const statusCounts: Record<string, number> = {};
  const held: PendingSnapshot["held"] = [];
  const scamReviews: PendingSnapshot["scamReviews"] = [];
  const followupsDue: PendingSnapshot["followupsDue"] = [];
  const submitClicked: PendingSnapshot["submitClicked"] = [];
  const pendingSteps: PendingSnapshot["pendingSteps"] = [];
  const interviews: PendingSnapshot["interviews"] = [];
  const unreadable: PendingSnapshot["unreadable"] = [];
  let followupsMoot = 0;
  const todayStr = today();
  const answers = answerLookup(person, root);
  for (const app of listApplications(person, root)) {
    const r = app.record;
    if (app.recordError) unreadable.push({ dir: app.dir, error: app.recordError });
    if (!r) continue;
    statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
    const who = { dir: app.dir, company: String(r.company), role: String(r.role) };
    const followUp = followUpState(r, cfg, todayStr);
    if (!r.scam_review && followUp === "due") scamReviews.push({ ...who, state: "unreviewed", reasons: ["Independent verification is needed before this due follow-up; the legacy record is unchanged."] });
    // On a sent application the review matters only while something is still to be done there.
    const settled = TERMINAL_APPLICATION_STATUS.includes(r.status) || (r.status === "submitted" && !r.follow_up && !r.pending);
    if (r.scam_review && scamBlocked(r) && !settled) scamReviews.push({ ...who, state: scamState(r.scam_review, r.url), reasons: scamReasons(r.scam_review, r.url) });
    if (r.submit_clicked && r.status === "drafted") submitClicked.push({ ...who, at: String(r.submit_clicked) });
    if (wasSent(r) && !TERMINAL_APPLICATION_STATUS.includes(r.status) && r.pending) pendingSteps.push({ ...who, pending: `${r.pending}${r.pending_waits_on ? ` [waits on ${r.pending_waits_on}]` : ""}`, ...(r.due ? { due: String(r.due) } : {}) });
    if (r.status === "blocked") {
      const plan = holdPlan(r, answers, cfg, todayStr);
      held.push({
        ...who,
        on: plan.on,
        clicked: !!r.submit_clicked,
        ready: plan.state === "ready",
        ...(plan.state === "waiting" ? { until: plan.until, person: plan.person } : { person: false }),
        reason: heldReason(app.recordPath),
        ...(r.hold_kind ? { kind: String(r.hold_kind) } : {}),
        ...(r.waits_on ? { waitsOn: String(r.waits_on) } : {}),
        ...(typeof r.retry_when === "string" && r.retry_when.trim() ? { retryWhen: r.retry_when } : {}),
        ...(r.due ? { due: String(r.due) } : {}),
        ...(r.closes ? { closes: String(r.closes) } : {}),
      });
    }
    if (Array.isArray(r.interviews) && !TERMINAL_APPLICATION_STATUS.includes(r.status)) {
      const now = Date.now();
      for (const value of r.interviews.map(String)) {
        const ms = Date.parse(value);
        const attended = Array.isArray(r.events) && r.events.some((e) => e.kind === "interview-attended" && e.at && Date.parse(e.at) === ms);
        // Attendance is recorded separately; a past scheduled time alone never proves attendance.
        if (Number.isNaN(ms) || ms < now - 7 * 86400000) continue;
        interviews.push({ ...who, at: value, ms, when: `${relative(ms, now)}${attended ? "; attended" : ms < now ? "; attendance unconfirmed" : ""}`, thankYou: existsSync(join(app.dir, FILE_NAMES.thankYou)) });
      }
    }
    if (followUp === "due" && !scamBlocked(r)) followupsDue.push({ ...who, followUp: r.follow_up! });
    else if (followUp && followUp !== "due") followupsMoot++;
  }
  const { items } = loadQueue(person, root);
  const open = items.filter((i) => i.status !== "done");
  const queueStale = open.filter((i) => daysSince(i.found) >= cfg.stale_queue_days).length;
  const inboxPath = findByType(personDir(person, root), "inbox")[0];
  const inboxCount = inboxPath ? (readFileSync(inboxPath, "utf8").match(/^### /gm) ?? []).length : 0;
  const guidesNeedingReview = findByType(personDir(person, root), "resume-guide")
    .filter((p) => peek(p)?.status === "needs-review")
    .map((path) => ({ path }));
  const guidesNeedingResearch = findByType(personDir(person, root), "resume-guide").flatMap((path) => {
    const value = peek(path)?.researched;
    const researched = typeof value === "string" && value ? value : null;
    return !researched || daysSince(researched) >= cfg.guide_research_days ? [{ path, researched }] : [];
  });
  const intake = {
    dropWaiting: dropWaiting(person, root).length,
    pending: importedNotes(person, root).filter((n) => n.status !== "merged").map((n) => ({ path: n.path, status: n.status })),
    noExperienceYet: factsWithoutExperience(person, root),
  };
  interviews.sort((x, y) => x.ms - y.ms);
  return { statusCounts, scamReviews, held, submitClicked, pendingSteps, interviews, unreadable, queueOpen: open.length, queueStale, followupsDue, followupsMoot, inboxCount, guidesNeedingReview, guidesNeedingResearch, searchesDue: dueSearches(person, root).length, intake };
}
