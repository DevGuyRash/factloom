import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parse, peek, readDoc, stringify } from "./frontmatter.ts";
import { assessScam } from "./scam.ts";
import { applicationNotePlacement, appendEvent } from "./application-history.ts";
import { personDir, rel, repoRoot, stamp, today, walkMarkdown } from "./repo.ts";
import { APPLICATION_DIR, FILE_NAMES, type ApplicationStatus, type ApplicationDetails, type ApplicationEvent, type ScamReview } from "./schema.ts";
import { normalizeCompany, normalizeUrl, postingLinkKeys, similarity, slugify } from "./text.ts";
import { renderTemplate } from "./templates.ts";

export type Record_ = ApplicationDetails & {
  type: "application"; person: string; company: string; role: string; status: ApplicationStatus; updated: string;
  url?: string; source?: string; site?: string; applied?: string; resume?: string; cover_letter?: string;
  scam_review?: ScamReview;
  events?: ApplicationEvent[]; custom_statuses?: string[];
  requisition?: string; score?: number; follow_up?: string; confirmation?: string; [k: string]: unknown;
};
/** One application directory. `recordError` describes an unreadable record.md; conflicting paths are all typed records when there is more than one. */
export type Application = { dir: string; name: string; recordPath: string | null; record: Record_ | null; postingPath: string | null; posting: Record<string, unknown> | null; recordError?: string; conflictingRecordPaths?: string[] };

/** Statuses of an application that went to the employer. */
const SENT = new Set(["submitted", "rejected", "interviewing", "offer", "closed", "hired", "started", "not-hired"]);

/** Keep known employer interaction through later outcomes, even when its original applied date is unknown.
 * Reading history is evidence for counts only: it never invents an applied/contact date on the record.
 * Work-not-available alone can describe a posting closed before applying, so it needs earlier sent evidence.
 */
export const wasSent = (r: Pick<Record_, "status" | "applied" | "events">) => SENT.has(r.status) || !!r.applied ||
  (Array.isArray(r.events) && r.events.some((e) => e && (e.kind === "submitted" || e.kind === "interview-attended" || SENT.has(e.status ?? ""))));

export const applicationsDir = (person: string, root = repoRoot()) => join(personDir(person, root), "applications");

/** Every application directory of a person, with its record and posting snapshot when present. */
export function listApplications(person: string, root = repoRoot(), which: (name: string) => boolean = () => true): Application[] {
  const base = applicationsDir(person, root);
  if (!existsSync(base)) return [];
  return readdirSync(base).filter((d) => which(d) && statSync(join(base, d)).isDirectory()).sort().map((name) => readApplication(join(base, name)));
}

/** Applications sent today, by every worker, and those whose submit was clicked today and never recorded, since they may have been. */
export function sentToday(person: string, root = repoRoot()): Application[] {
  const base = applicationsDir(person, root), day = today(), midnight = Date.parse(`${day}T00:00:00`);
  // Saving a record touches its directory, so the ones left alone since midnight need no reading.
  return listApplications(person, root, (name) => statSync(join(base, name)).mtimeMs >= midnight)
    .filter(({ record: r }) => r && (wasSent(r) ? r.applied === day : String(r.submit_clicked ?? "").startsWith(day)));
}

function readApplication(dir: string): Application {
  let recordPath: string | null = null, postingPath: string | null = null;
  let record: Record_ | null = null, posting: Record<string, unknown> | null = null;
  let conflictingRecordPaths: string[] | undefined;
  for (const p of walkMarkdown(dir)) {
    const fm = peek(p);
    if (fm?.type === "application") {
      if (recordPath === null) { recordPath = p; record = fm as Record_; }
      else (conflictingRecordPaths ??= [recordPath]).push(p);
    }
    if (fm?.type === "posting" && !postingPath) { postingPath = p; posting = fm; }
  }
  // Diagnose an invalid conventional record when none was found by type.
  let recordError: string | undefined;
  const conventional = join(dir, FILE_NAMES.record);
  if (!recordPath && existsSync(conventional)) {
    try {
      const { data } = readDoc(conventional);
      if (data.type !== "application") {
        recordPath = conventional;
        recordError = "expected frontmatter type: application";
      }
    } catch (e) {
      recordPath = conventional;
      recordError = e instanceof Error ? e.message.split("\n")[0] : String(e);
    }
  }
  return { dir, name: basename(dir), recordPath, record, postingPath, posting, ...(recordError ? { recordError } : {}),
    ...(conflictingRecordPaths ? { conflictingRecordPaths } : {}) };
}

/** A directory selector does not identify a record when more than one typed record lives there. */
export function requireUnambiguousApplication(app: Application): Application {
  const conflicts = app.conflictingRecordPaths;
  if (!conflicts?.length) return app;
  const paths = conflicts.map((p) => `  ${JSON.stringify(rel(p))}`).join("\n");
  throw new Error(`multiple application records in ${JSON.stringify(rel(app.dir))}:\n${paths}\nKeep one active application record per directory and retry.`);
}

/**
 * The application a reference names: a path must be that of one of this person's application directories; a name is
 * the whole name, else a part only one application's name has. A miss lists the nearest names.
 */
export function findApplication(person: string, ref: string, root = repoRoot()): Application {
  const base = applicationsDir(person, root), isPath = ref.includes("/") || ref.includes(sep) || ref === "." || ref === "..";
  const dir = resolve(isPath ? root : base, ref);
  // Named exactly, one application is read rather than all of them.
  if (ref && dirname(dir) === resolve(base) && statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return requireUnambiguousApplication(readApplication(dir));
  if (isPath) throw new Error(`no applications match ${ref}`);
  const apps = listApplications(person, root);
  const partial = apps.filter((a) => a.name.includes(ref));
  if (partial.length === 1) return requireUnambiguousApplication(partial[0]);
  const near = (partial.length ? partial : [...apps].sort((x, y) => similarity(y.name.replace(/[_-]/g, " "), ref.replace(/[_-]/g, " ")) - similarity(x.name.replace(/[_-]/g, " "), ref.replace(/[_-]/g, " ")))).slice(0, 5);
  throw new Error(`${partial.length ? "several" : "no"} applications match ${ref}${near.length ? `; nearest: ${near.map((a) => a.name).join(", ")}` : ""}`);
}

/** Slugs are cut to whole words within a length that keeps paths short on every system. */
const capped = (slug: string, max: number) => (slug.length <= max ? slug : slug.slice(0, max).replace(/-[^-]*$/, "") || slug.slice(0, max));
export const applicationDirName = (date: string, company: string, role: string) => `${date}_${capped(slugify(company), 40)}_${capped(slugify(role), 50)}`;
export const isApplicationDirName = (name: string) => APPLICATION_DIR.test(name);

/**
 * How an earlier application matched: the same link or requisition is the same job; nearly the same posting text
 * (one client's role reposted by several staffing firms) or a similar title is only possibly one.
 */
export type DuplicateMatch = { app: Application; by: "link" | "requisition" | "text" | "title"; similarity?: number };

/** Five-word runs of a text, for comparing two postings' wording. */
function shingles(text: string): Set<string> {
  const words = text.toLowerCase().replace(/[^a-z0-9+#]+/g, " ").split(" ").filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 5 <= words.length; i++) out.add(words.slice(i, i + 5).join(" "));
  return out;
}

/** How much of two postings' wording is the same (Jaccard over five-word runs), 0..1. */
export const textSimilarity = (a: string, b: string): number => overlap(shingles(a), shingles(b));

function overlap(A: Set<string>, B: Set<string>): number {
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const s of A) if (B.has(s)) inter++;
  return inter / (A.size + B.size - inter);
}

/** The posting snapshot's text, without its frontmatter and headings. */
const postingText = (app: Application) => {
  if (!app.postingPath) return "";
  try {
    return readDoc(app.postingPath).body.replace(/^#.*$/gm, "").replace(/<!--[\s\S]*?-->/g, "");
  } catch {
    return "";
  }
};

const hostOf = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/**
 * An earlier application for the same job. The same link (the record's employer link or the job-board link it was
 * found through) is the same job, and so is the same requisition at the same employer. The same employer with a
 * near-identical title is a possible duplicate (`by: "title"`), for the agent to judge from the postings, unless
 * something already tells them apart: different requisitions, different employer links on the same site, or a
 * record that was skipped, since screening one posting out says nothing about another.
 */
export function findDuplicate(person: string, job: { company?: string; role?: string; url?: string; source?: string; requisition?: string; description?: string }, root = repoRoot(), apps = listApplications(person, root)): DuplicateMatch | null {
  const links = postingLinkKeys(job);
  const company = job.company ? normalizeCompany(job.company) : null;
  let possible: DuplicateMatch | null = null;
  let reposted: DuplicateMatch | null = null;
  const wording = job.description && job.description.length > 200 ? shingles(job.description) : null;
  for (const app of apps) {
    const r = app.record;
    if (!r) continue;
    const recordLinks = postingLinkKeys(r);
    if (links.some((l) => recordLinks.includes(l))) return { app, by: "link" };
    const sameCompany = company !== null && normalizeCompany(String(r.company)) === company;
    if (job.requisition && r.requisition && String(r.requisition) === job.requisition && (sameCompany || company === null)) return { app, by: "requisition" };
    // The same posting text under another firm's name: one end client's role, reposted by several staffing firms.
    if (!reposted && wording) {
      const s = overlap(wording, shingles(postingText(app)));
      if (s >= 0.7) reposted = { app, by: "text", similarity: Math.round(s * 100) / 100 };
    }
    if (possible || !sameCompany || !job.role || r.status === "skipped") continue;
    if (job.requisition && r.requisition) continue;
    const otherEmployerLink = job.url && r.url && hostOf(job.url) !== "" && hostOf(job.url) === hostOf(String(r.url)) && normalizeUrl(job.url) !== normalizeUrl(String(r.url));
    if (otherEmployerLink) continue;
    const s = similarity(String(r.role), job.role);
    if (s >= 0.6) possible = { app, by: "title", similarity: Math.round(s * 100) / 100 };
  }
  return reposted ?? possible;
}

/** One line on an earlier application, for the agent to compare against the posting in hand. */
export function describeApplication(app: Application): string {
  const r = app.record;
  if (!r) return app.name;
  const parts = [`${r.company} — ${r.role}`, `status ${r.status}`, `since ${r.applied ?? r.updated ?? app.name.slice(0, 10)}`];
  if (r.requisition) parts.push(`requisition ${r.requisition}`);
  if (r.url) parts.push(`link ${r.url}`);
  if (r.source && r.source !== r.url) parts.push(`found at ${r.source}`);
  return parts.join("; ");
}

export type NewApplication = ApplicationDetails & {
  company: string; role: string; url?: string; source?: string; site?: string; requisition?: string; date?: string; status?: ApplicationStatus;
  /** The posting as captured: its full text, and the details `pay` and screening read. */
  description?: string; posted?: string; location?: string; arrangement?: string; pay_min?: number; pay_max?: number; pay_period?: string;
  /** The worker that captured it for its own part of the search (`resumes worker`). */
  for?: string;
};

/**
 * Creates an application directory with record and posting snapshot rendered from the templates. A directory of the
 * same name refuses, unless `distinct` says the caller knows this is another job (then the name gets -2, -3, ...).
 */
export function createApplication(person: string, job: NewApplication, root = repoRoot(),
                                  opts: { distinct?: boolean; requireWritableNotes?: boolean } = {}): Application {
  const date = job.date ?? today();
  const name = applicationDirName(date, job.company, job.role);
  let dir = join(applicationsDir(person, root), name);
  for (let n = 2; existsSync(dir) && opts.distinct; n++) dir = join(applicationsDir(person, root), `${name}-${n}`);
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  const status = job.status ?? "drafted";
  const events = [{ kind: "created", on: date, status, recorded_at: stamp() }];
  const scam_review = assessScam({ text: job.description ?? "", context: "posting", source: job.url ?? "new application record", url: job.url });
  const ctx = { person, date, status, ...job, events, scam_review };
  const recordPath = join(dir, FILE_NAMES.record);
  const rendered = renderTemplate("application-record", ctx, person, root);
  const { data: frontmatter, body } = parse(rendered);
  if (!frontmatter) throw new Error(`${recordPath}: missing frontmatter`);
  if (opts.requireWritableNotes) applicationNotePlacement(recordPath, body);
  const data = frontmatter as Record_;
  let changed = false;
  for (const key of ["address_of_record", "alternate_location", "contact", "contact_method", "date_contacted", "for"] as const) {
    if (job[key] !== undefined && JSON.stringify(data[key]) !== JSON.stringify(job[key])) { Object.assign(data, { [key]: job[key] }); changed = true; }
  }
  if (!data.events) { appendEvent(data, { kind: "created", on: date, status: data.status }); changed = true; }
  if (!data.scam_review) { data.scam_review = scam_review; changed = true; }
  const posting = renderTemplate("posting", ctx, person, root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(recordPath, changed ? stringify(data, body) : rendered);
  writeFileSync(join(dir, FILE_NAMES.posting), posting);
  return readApplication(dir);
}

/**
 * Why a posting snapshot is too short to work from, or null. Hardly any posting is under this many words, so one is
 * nearly always a summary: a resume, a letter, and the scam screening then rest on what someone remembered of the page.
 */
export function thinPosting(body: string): string | null {
  const words = body.replace(/<!--[\s\S]*?-->/g, "").replace(/^#.*$/gm, "").split(/\s+/).filter(Boolean).length;
  return words < 150 ? `the saved posting is ${words} words long` : null;
}

export function loadRecord(app: Application) {
  if (!app.recordPath) throw new Error(`${app.dir}: no application record`);
  if (app.recordError) throw new Error(`${app.recordPath}: invalid application frontmatter (${app.recordError}); fix the YAML before retrying`);
  return readDoc<Record_>(app.recordPath);
}
