import { loadAnswers, loadCatalog, loadKeptAnswers, sessionAnswersPath, type Answer } from "./catalog.ts";
import type { Record_ } from "./applications.ts";
import type { PipelineConfig } from "./pipeline-config.ts";
import { repoRoot, today } from "./repo.ts";

/** Kinds of hold, so the waiting list groups what the person must do and each kind comes back at its own pace. */
export const HOLD_KINDS = ["answer", "person-step", "account", "captcha", "upload", "site", "confirmation", "other"] as const;

/** Kinds whose blocker is the site or the tools: time alone can clear it, so they come back soonest. */
const RETRY_KINDS = new Set(["upload", "site", "other", "unsorted"]);

/** The answer that settles a kind of hold when the hold names none. */
const KIND_ANSWER: Record<string, string> = { account: "accounts.handling", confirmation: "consent.standing-approval" };

/** An answer as given, with whether it lets the agent go ahead when that was recorded. */
export type Given = Pick<Answer, "answer" | "grants">;
/** The answer in effect for a catalog id (this session's, a kept one, or the catalog's default), or undefined. */
export type AnswerLookup = (id: string) => Given | undefined;

export function answerLookup(person: string, root = repoRoot()): AnswerLookup {
  const session = loadAnswers(sessionAnswersPath(person, root)), kept = loadKeptAnswers(person, root);
  const defaults = new Map(loadCatalog(root).map((e) => [e.id, e.default]));
  return (id) => {
    const given = [session.get(id), kept.get(id)].find((a) => a?.answer);
    return given ?? (defaults.get(id) ? { answer: defaults.get(id)! } : undefined);
  };
}

/** Questions that ask for leave: who takes a step, or whether the agent may act without asking each time. */
export const LEAVE_QUESTIONS: ReadonlySet<string> = new Set(["accounts.handling", "mail.verification", "consent.standing-approval", "consent.required-terms"]);

/**
 * Whether an answer to one of those gives the agent leave: as recorded with it (`onboarding answer --grants yes|no`),
 * else when it is one of the plain forms the catalog offers. Anything else is undefined, never guessed from its wording:
 * "check with me before each one" and "no need to check with me" differ by a word and mean the opposite.
 */
export function grantsLeave(given: Given): boolean | undefined {
  if (given.grants !== undefined) return given.grants;
  const text = given.answer.trim().replace(/\.$/, "");
  if (/^(?:yes|the agent|agent|(?:the )?agent with (?:the|a|your|my) (?:password manager|session password))$/i.test(text)) return true;
  if (/^(?:no|the person|person)$/i.test(text)) return false;
  return undefined;
}

/** Whether an answer lets the agent go ahead: any answer that fills a form's field does, one that gives leave has to give it. */
export const settles = (id: string, given: Given | undefined): boolean => !!given?.answer && (!LEAVE_QUESTIONS.has(id) || grantsLeave(given) === true);

/** Answered questions of leave that do not say plainly whether they give it: the agent records it from the person's words. */
export const unclearLeave = (answers: AnswerLookup): string[] => [...LEAVE_QUESTIONS].filter((id) => answers(id) && grantsLeave(answers(id)!) === undefined);

/** The catalog id a held application waits on: the one it names, else the one its kind implies. */
export const waitsOn = (r: Record_): string | undefined =>
  typeof r.waits_on === "string" && r.waits_on ? r.waits_on : KIND_ANSWER[String(r.hold_kind ?? "")];

export const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("en-CA");
};

/**
 * The dates an application was held on, oldest first, since it was last closed as skipped (reopening one starts its
 * tries over). Several holds in one day are one try.
 */
export function holdDates(r: Record_): string[] {
  const events = Array.isArray(r.events) ? r.events : [];
  const closed = events.findLastIndex((e) => e?.kind === "skipped");
  return [...new Set(events.slice(closed + 1).filter((e) => e?.kind === "held" && typeof e.on === "string").map((e) => e.on.slice(0, 10)))].sort();
}

/** The nearest date an application has to be finished by (its step's due date, its posting's close date), if not past. */
export function deadlineOf(r: Record_, todayStr = today()): string | undefined {
  return [r.due, r.closes].filter((d): d is string => typeof d === "string" && !!d).map((d) => d.slice(0, 10)).filter((d) => d >= todayStr).sort()[0];
}

/** The step a sent application still waits on, in the terms of a hold, so it comes back the same way. */
export function pendingPlan(r: Record_, answers: AnswerLookup, cfg: PipelineConfig, todayStr = today()): HoldPlan {
  const held = { ...r, events: [], updated: String(r.pending_held ?? r.pending_since ?? r.updated), hold_kind: r.pending_kind ?? "person-step", waits_on: r.pending_waits_on, hold_unsettled: r.pending_unsettled, hold_refused: r.pending_refused, closes: undefined };
  return holdPlan(held, answers, cfg, todayStr);
}

/**
 * When a held application is worked again. Every hold has an end: its blocker clears, its time comes round, or its
 * posting closes; after the pipeline's `hold_limit` tries `app hold` closes it instead.
 */
export type HoldPlan =
  | { state: "ready"; why: string; freed: boolean; on?: string }
  | { state: "waiting"; until?: string; on?: string; person: boolean };

export function holdPlan(r: Record_, answers: AnswerLookup, cfg: PipelineConfig, todayStr = today()): HoldPlan {
  const kind = String(r.hold_kind ?? "unsorted");
  // The skill's CAPTCHA rule says what happens to these; nothing here repeats or replaces it.
  if (kind === "captcha") return { state: "waiting", person: false };
  const id = waitsOn(r);
  const settled = !!id && settles(id, answers(id));
  // An answer already weighed against this form (`--unsettled`, `--refused`) frees it only once the answer changes.
  if (settled && !r.hold_unsettled && !r.hold_refused) return { state: "ready", why: `${id} is answered`, freed: true };
  const dates = holdDates(r);
  const tries = Math.max(1, dates.length);
  const person = !RETRY_KINDS.has(kind);
  const days = person ? cfg.hold_person_days : cfg.hold_retry_days[Math.min(tries, cfg.hold_retry_days.length) - 1] ?? 1;
  const on = id && !settled ? { on: id } : {};
  const last = dates.at(-1) ?? String(r.updated);
  // A deadline before that brings it back sooner: a last try on the day before, and never twice in one day.
  const before = deadlineOf(r, todayStr);
  const until = [addDays(last, days), ...(before ? [[addDays(before, -1), addDays(last, 1)].sort()[1]] : [])].sort()[0];
  if (until <= todayStr) return { state: "ready", why: `held ${dates.at(-1) ?? r.updated}, try ${tries + 1} of ${cfg.hold_limit}`, freed: false, ...on };
  return { state: "waiting", until, person, ...on };
}

/** Whether someone can be written to: a contact with an address that takes replies, or a named person. */
export function reachable(r: Record_): boolean {
  const c = r.contact;
  if (!c || typeof c !== "object") return false;
  return (!!c.email && !/(?:no|do-?not)[-_.]?reply/i.test(c.email)) || !!c.first || !!c.last;
}

/** Where a sent application's follow-up stands: due, due with nobody to write to, or so late it no longer helps. */
export function followUpState(r: Record_, cfg: PipelineConfig, todayStr = today()): "due" | "unreachable" | "lapsed" | null {
  if (r.status !== "submitted" || typeof r.follow_up !== "string" || r.follow_up > todayStr) return null;
  if (addDays(r.follow_up, cfg.follow_up_lapse_days) < todayStr) return "lapsed";
  return reachable(r) ? "due" : "unreachable";
}
