// The existing application record is the only store. History is additive: legacy prose is never
// parsed into guessed events, and existing fields remain available to older readers/templates.
import { writeFileSync } from "node:fs";
import { flag, has, type Args } from "./args.ts";
import type { Record_ } from "./applications.ts";
import { stringify } from "./frontmatter.ts";
import { stamp, today } from "./repo.ts";
import { APPLICATION_CONTACT_FIELDS, APPLICATION_LABEL, APPLICATION_LOCATION_FIELDS, OUTCOME_FEEDBACK_RECONCILIATION, type ApplicationDetails, type ApplicationEvent } from "./schema.ts";
import { scamReviewErrors } from "./scam.ts";
import { calendarDate, normalizeAt } from "./when.ts";
export { calendarDate } from "./when.ts";

export function eventDate(value: string, label = "--on"): string {
  if (calendarDate(value)) return value;
  const at = normalizeAt(value);
  if (at && calendarDate(at.text.slice(0, 10))) return at.text;
  throw new Error(`${label} takes a real YYYY-MM-DD date or a datetime with its UTC offset`);
}

export function appendEvent(data: Record_, event: Omit<ApplicationEvent, "recorded_at">): void {
  if (data.events != null && !Array.isArray(data.events)) throw new Error("events must be a list; repair the record before updating it");
  if (!APPLICATION_LABEL.test(event.kind)) throw new Error("event kind must be a lowercase hyphenated slug");
  eventDate(event.on);
  data.events = [...(data.events ?? []), { ...event, recorded_at: stamp() }];
}

/** Share literal-block handling between Notes boundaries and read-side prose summaries. */
function* visibleApplicationLines(body: string): Generator<{ text: string; index: number; end: number }, string | undefined> {
  let fence: string | undefined;
  let inComment = false;
  for (const line of body.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const text = line[0].replace(/\r?\n$/, "");
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    // A literal heading is not a section boundary. A shorter or different fence doesn't close a block.
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (inComment || /^ {0,3}<!--/.test(text)) {
      inComment = !text.includes("-->");
      continue;
    }
    if (marker && (marker[1][0] === "~" || !marker[2].includes("`"))) {
      fence = marker[1];
      continue;
    }
    yield { text, index: line.index, end: line.index + line[0].length };
  }
  return fence ? `Markdown code fence (closing line: ${fence})` : inComment ? "HTML comment (closing marker: -->)" : undefined;
}

/** Prose outside the existing fenced and commented blocks; keep authored indentation. */
export function applicationRecordProseLines(body: string): string[] {
  return Array.from(visibleApplicationLines(body), ({ text }) => text);
}

/** Locate the shared Notes boundary, or an unfinished literal at the append point. */
function notesRange(body: string): { start?: number; end: number; unclosed?: string } {
  let start: number | undefined;
  const scan = visibleApplicationLines(body);
  let line = scan.next();
  for (; !line.done; line = scan.next()) {
    const { text, index, end } = line.value;
    const heading = /^ {0,3}(#{1,2})(?:[ \t]+(.*))?$/.exec(text);
    if (!heading) continue;
    if (start !== undefined) return { start, end: index };
    const title = heading[2]?.replace(/[ \t]+#+[ \t]*$/, "").trim();
    if (heading[1] === "##" && title === "Notes") start = end;
  }
  return { start, end: body.length, unclosed: line.value };
}

/** The authored Notes prose, excluding Markdown template comments. */
export function applicationRecordNotes(body: string): string {
  const { start, end } = notesRange(body);
  return start === undefined ? "" : body.slice(start, end).replace(/<!--[\s\S]*?-->/g, "").trim();
}

/** Validate a Notes update before callers create any associated records or queue changes. */
export function applicationNotePlacement(path: string, body: string): { start?: number; end: number } {
  const range = notesRange(body);
  if (range.unclosed) {
    throw new Error(`${path}: close the unclosed ${range.unclosed} in the record or its template, then retry. No changes were written.`);
  }
  return range;
}

/** Write one new dated list entry, without trimming or reformatting existing Markdown. */
export function writeApplicationNote(path: string, data: Record<string, unknown>, body: string, entry: string): void {
  const { start, end } = applicationNotePlacement(path, body);
  const before = body.slice(0, end), after = body.slice(end);
  const eol = body.match(/\r?\n/)?.[0] ?? "\n";
  const gap = !before || /(?:\r?\n){2}$/.test(before) ? "" : /\n$/.test(before) ? eol : eol + eol;
  const heading = start === undefined ? `## Notes${eol}${eol}` : "";
  // Continuation lines stay in the dated list item, even when a note quotes Markdown headings.
  const note = entry.replace(/\r?\n/g, eol + "    ");
  writeFileSync(path, stringify(data) + before + gap + heading + note + eol + (after ? eol : "") + after);
}

/** Merge only explicitly supplied flags, including partial nested contacts/addresses. */
export function detailsFromArgs(a: Args, current: ApplicationDetails = {}): ApplicationDetails {
  const patch: ApplicationDetails = {};
  for (const [key, prefix, fields] of [
    ["address_of_record", "", APPLICATION_LOCATION_FIELDS],
    ["alternate_location", "alternate-", APPLICATION_LOCATION_FIELDS],
    ["contact", "contact-", APPLICATION_CONTACT_FIELDS],
  ] as const) {
    for (const field of fields) {
      const name = `${prefix}${field}`;
      if (!has(a, name)) continue;
      const value = flag(a, name);
      if (value === undefined || !value.trim()) throw new Error(`--${name} needs text; omit unknown values`);
      const previous = current[key];
      if (previous != null && (typeof previous !== "object" || Array.isArray(previous))) throw new Error(`${key} must be a mapping; repair the record before updating it`);
      patch[key] = { ...(patch[key] ?? previous ?? {}), [field]: value.trim() };
    }
  }
  if (has(a, "contact-method")) {
    const value = flag(a, "contact-method");
    if (!value?.trim()) throw new Error("--contact-method needs text");
    patch.contact_method = value.trim();
  }
  return patch;
}

export const DETAILS_USAGE = [...APPLICATION_LOCATION_FIELDS.map((f) => `[--${f} TEXT]`),
  "[--contact-method TEXT]", ...APPLICATION_CONTACT_FIELDS.map((f) => `[--contact-${f} TEXT]`),
  ...APPLICATION_LOCATION_FIELDS.map((f) => `[--alternate-${f} TEXT]`)].join(" ");

/** Validate optional structured fields without requiring old records to have them. */
export function applicationRecordErrors(data: Record<string, unknown>): string[] {
  const errors: string[] = [...scamReviewErrors(data.scam_review)];
  for (const [key, fields] of [["address_of_record", APPLICATION_LOCATION_FIELDS], ["alternate_location", APPLICATION_LOCATION_FIELDS], ["contact", APPLICATION_CONTACT_FIELDS]] as const) {
    const value = data[key];
    if (value == null) continue;
    if (typeof value !== "object" || Array.isArray(value)) { errors.push(`${key} must be a mapping`); continue; }
    for (const f of fields) {
      const v = (value as Record<string, unknown>)[f];
      if (v != null && typeof v !== "string") errors.push(`${key}.${f} must be text (quote postal codes to keep leading zeros)`);
    }
  }
  if (data.custom_statuses != null && (!Array.isArray(data.custom_statuses) || data.custom_statuses.some((s) => typeof s !== "string" || !APPLICATION_LABEL.test(s)))) errors.push("custom_statuses must be a list of lowercase-hyphenated slugs");
  if (data.contact_method != null && typeof data.contact_method !== "string") errors.push("contact_method must be text");
  for (const f of ["date_contacted", "hired", "start_date", "started"]) {
    if (data[f] != null && (typeof data[f] !== "string" || !calendarDate(data[f]))) errors.push(`${f} must be a real YYYY-MM-DD date`);
  }
  if (data.events != null) {
    if (!Array.isArray(data.events)) errors.push("events must be a list");
    else for (const [i, value] of data.events.entries()) {
      const prefix = `events[${i}]`;
      if (!value || typeof value !== "object" || Array.isArray(value)) { errors.push(`${prefix} must be a mapping`); continue; }
      const e = value as Record<string, unknown>;
      if (typeof e.kind !== "string" || !APPLICATION_LABEL.test(e.kind)) errors.push(`${prefix}.kind must be a lowercase hyphenated slug`);
      try { eventDate(String(e.on ?? "")); } catch { errors.push(`${prefix}.on must be a real date or datetime with offset`); }
      if (typeof e.recorded_at !== "string" || !normalizeAt(e.recorded_at) || !calendarDate(e.recorded_at.slice(0, 10))) errors.push(`${prefix}.recorded_at must be a datetime with offset`);
      for (const f of ["at", "replaces"]) if (e[f] != null && (typeof e[f] !== "string" || !normalizeAt(e[f]) || !calendarDate(e[f].slice(0, 10)))) errors.push(`${prefix}.${f} must be a datetime with offset`);
      if (e.start_date != null && (typeof e.start_date !== "string" || !calendarDate(e.start_date))) errors.push(`${prefix}.start_date must be a real YYYY-MM-DD date`);
      if (e.status != null && (typeof e.status !== "string" || !APPLICATION_LABEL.test(e.status))) errors.push(`${prefix}.status must be a lowercase hyphenated slug`);
      for (const f of ["note", "round", "contact_method"]) if (e[f] != null && typeof e[f] !== "string") errors.push(`${prefix}.${f} must be text`);
      if (e.feedback != null) {
        const path = `${prefix}.feedback`;
        if (typeof e.feedback !== "object" || Array.isArray(e.feedback)) errors.push(`${path} must be a mapping`);
        else {
          const feedback = e.feedback as Record<string, unknown>;
          const kind = feedback.kind;
          if (typeof kind !== "string" || !Object.hasOwn(OUTCOME_FEEDBACK_RECONCILIATION, kind)) errors.push(`${path}.kind must be generic, visibility, or specific`);
          else if (feedback.reconciliation !== OUTCOME_FEEDBACK_RECONCILIATION[kind as keyof typeof OUTCOME_FEEDBACK_RECONCILIATION]) errors.push(`${path}.reconciliation must match its feedback kind`);
          if (feedback.cause !== "unknown") errors.push(`${path}.cause must be unknown; feedback does not prove hiring causality`);
          for (const field of ["text", "source"]) if (feedback[field] != null && (typeof feedback[field] !== "string" || !(feedback[field] as string).trim())) errors.push(`${path}.${field} must be nonempty text`);
          const hasText = typeof feedback.text === "string" && !!feedback.text.trim();
          const hasSource = typeof feedback.source === "string" && !!feedback.source.trim();
          if ((kind === "visibility" || kind === "specific") && (!hasText || !hasSource)) errors.push(`${path} needs text and the original source for visibility or specific feedback`);
          else if (hasText && !hasSource) errors.push(`${path}.text needs an attributable source`);
          if (feedback.evidence_refs != null && (!Array.isArray(feedback.evidence_refs) || feedback.evidence_refs.some((ref) => typeof ref !== "string" || !ref.trim()))) errors.push(`${path}.evidence_refs must be a list of nonempty supplied source pointers`);
        }
      }
    }
  }
  return errors;
}

/** User-supplied occurrence time, separate from the engine's current recorded/updated date. */
export const onFromArgs = (a: Args) => {
  if (has(a, "on") && !flag(a, "on")) throw new Error("--on needs a date");
  return eventDate(flag(a, "on") ?? today());
};
