import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { flag, has, parseArgs } from "../lib/args.ts";
import { DEFAULT_SOURCE, catalogEntry, defaultsInEffect, formatAnswer, loadAnswers, loadCatalog, loadKeptAnswers, loadPrivateAnswers, openCoreQuestions, privateAnswerApplies, privateAnswersPath, savedAnswersPath, sessionAnswersPath, sessionHeader, type Answer, type CatalogEntry, type Policy } from "../lib/catalog.ts";
import type { Command } from "../lib/command.ts";
import { findCredentials } from "./credentials.ts";
import { peek } from "../lib/frontmatter.ts";
import type { Record_ } from "../lib/applications.ts";
import { withFileLock } from "../lib/lock.ts";
import { loadPipelineConfig } from "../lib/pipeline-config.ts";
import { skipsByRule } from "../lib/queue.ts";
import { personDir, rel, repoRoot, resolvePerson, today } from "../lib/repo.ts";
import { answerLookup, grantsLeave, LEAVE_QUESTIONS } from "../lib/holds.ts";
import { addInboxEntry } from "../lib/inbox.ts";
import { anyActiveRun, workerOf } from "../lib/runlog.ts";
import { approvalPassages } from "../lib/standing.ts";
import { similarity } from "../lib/text.ts";
import { unclearLimit } from "../lib/usage.ts";
import { belongs, describeWorker, listWorkers, loadWorker, ownership, sessionAnswers } from "../lib/workers.ts";
import { freeWaiting } from "../lib/worklist.ts";
import { POLICIES } from "../lib/schema.ts";

function upsert(path: string, header: string, entry: string, id: string) {
  const text = existsSync(path) ? readFileSync(path, "utf8") : `${header}\n`;
  const blocks = text.split(/^(?=### )/m);
  const i = blocks.findIndex((b) => b.startsWith(`### ${id}\n`));
  if (i >= 0) blocks[i] = `${entry}\n\n`; else blocks.push(`${blocks[blocks.length - 1].endsWith("\n\n") ? "" : "\n"}${entry}\n`);
  writeFileSync(path, blocks.join(""));
}

/** Longer than this, an "answer" is usually an explanation; the value goes in the answer and the rest in --notes. */
const MAX_ANSWER = 200;
/** An onboarding-catalog id: lowercase dotted words, such as company.relatives or prefs.schedule.weekends. */
export const CATALOG_ID = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/;

/** The wordings an answer settled, earlier ones first, without repeats, keeping the most recent dozen. */
function unionPhrasings(...lists: (string[] | undefined)[]): string[] | undefined {
  const all = [...new Set(lists.flatMap((l) => l ?? []).map((p) => p.trim()).filter(Boolean))];
  return all.length ? all.slice(-12) : undefined;
}

/**
 * Adds a question met during a run to this repository's catalog additions, worded for any employer, so later forms
 * and onboarding find it. It is marked for the person's review; the engine's catalog stays as it is.
 */
export function addCustomEntry(id: string, ask: string, seen: string | undefined, policy: Policy): void {
  const path = join(repoRoot(), "custom", "onboarding.md");
  withFileLock(join(repoRoot(), "custom", ".catalog.local.lock"), (lock) => `the catalog additions are busy: ${lock}; retry`, () => {
    const text = existsSync(path) ? readFileSync(path, "utf8") : "---\ntype: onboarding-catalog\n---\n\n# Onboarding catalog additions\n\nQuestions this repository adds to the engine's catalog (shared/onboarding.md).\n";
    if (new RegExp(`^### ${id.replace(/\./g, "\\.")}\\b`, "m").test(text)) return;
    const section = /^## Added during runs$/m.test(text) ? "" : "\n## Added during runs\n";
    const entry = [`### ${id}`, `- Ask: ${ask}`, ...(seen ? [`- Seen as: "${seen.replace(/"/g, "'")}"`] : []), `- Shape: the value forms take`, `- Policy: ${policy}`, `- Added: ${today()}, during a run; for the person's review`].join("\n");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${text.replace(/\s*$/, "")}\n${section}\n${entry}\n`);
  });
}

/** Every worker applying for one person reads and writes the same answer files: their writes take turns. */
function withAnswersLock<T>(person: string, work: () => T): T {
  return withFileLock(join(personDir(person), ".answers.local.lock"), (lock) =>
    `answers are busy: ${lock}. Retry after the other writer finishes. If a command stopped unexpectedly, inspect the lock's host and pid and verify that no writer remains before removing it.`, work);
}

/**
 * Writes the session-answers file under the answers lock: the saved answers, the last session's answers that still
 * stand (a saved answer confirmed after that session wins), and the catalog defaults in effect. `fresh` starts from
 * the saved answers alone. Used by `onboarding start`, and by `app new` when a session has none yet.
 */
export function writeSessionAnswers(person: string, fresh = false): { count: number; carried: number; unconfirmed: number; noted: string[]; defaulted: string[] } {
  const sessionPath = sessionAnswersPath(person);
  const catalog = new Map(loadCatalog().map((e) => [e.id, e]));
  return withAnswersLock(person, () => {
    const saved = loadKeptAnswers(person);
    // The last session's answers carry over: the person gave them, and they stand until changed. A saved
    // answer confirmed after that session is newer and wins. --fresh starts from the saved answers alone.
    const previous = fresh || !existsSync(sessionPath) ? new Map<string, Answer>() : loadAnswers(sessionPath);
    const previousDate = existsSync(sessionPath) ? String(peek(sessionPath)?.session ?? "") : "";
    const merged = new Map<string, Answer>();
    // Notes (per-employer exceptions, wording for free-text fields) travel with their answers.
    for (const x of saved.values()) if (x.answer) merged.set(x.id, { id: x.id, answer: x.answer, grants: x.grants, local: x.local, policy: x.policy, notes: x.notes, source: x.source, phrasings: x.phrasings });
    let carried = 0;
    for (const x of previous.values()) {
      // A default is the catalog's, not the person's: it is written fresh below, so a changed default takes effect.
      if (!x.answer || x.source === DEFAULT_SOURCE) continue;
      const s = saved.get(x.id);
      const newerSaved = s?.confirmed && previousDate && s.confirmed > previousDate;
      if (newerSaved) continue;
      if (s?.answer !== x.answer) carried++;
      merged.set(x.id, { id: x.id, answer: x.answer, grants: x.grants, local: x.local ?? s?.local, policy: x.policy, notes: x.notes ?? (s?.answer === x.answer ? s.notes : undefined), source: x.source, phrasings: unionPhrasings(x.phrasings, s?.phrasings) });
    }
    const defaulted: string[] = [];
    for (const e of catalog.values()) {
      if (!e.default || merged.has(e.id)) continue;
      merged.set(e.id, { id: e.id, answer: e.default, policy: e.policy, source: DEFAULT_SOURCE });
      defaulted.push(e.id);
    }
    const entries = [...merged.values()].map(formatAnswer);
    writeFileSync(sessionPath, `${sessionHeader(person)}\n${entries.join("\n\n")}${entries.length ? "\n" : ""}`);
    const unconfirmed = [...saved.values()].filter((x) => x.answer && !x.confirmed).length;
    const noted = [...merged.values()].filter((x) => x.notes).map((x) => x.id);
    return { count: entries.length, carried, unconfirmed, noted, defaulted };
  });
}

/** Keeps how a form worded a question with the answer already there, so the next form's wording finds it; the answer stays as it is. */
function keepWording(person: string, id: string, seen: string): number {
  return withAnswersLock(person, () => {
    const path = sessionAnswersPath(person), current = loadAnswers(path).get(id) ?? loadKeptAnswers(person).get(id);
    if (!current?.answer) {
      console.error(`${id} has no answer to keep this wording with: onboarding answer ${id} "<answer>" --seen "${seen}"`);
      return 1;
    }
    upsert(path, sessionHeader(person), formatAnswer({ ...current, phrasings: unionPhrasings(current.phrasings, [seen]) }), id);
    console.log(`${id}: wording kept`);
    return 0;
  });
}

/**
 * Session onboarding helper. `onboarding` lists saved answers and the core questions still open, essential ones first;
 * `onboarding start` writes the session-answers file from the saved answers;
 * `onboarding answer <id> <text>` records an answer for this session (and `--save` keeps it); with `--seen` and no
 * text it keeps a form's wording with the answer that is there.
 */
const command: Command = {
  name: "onboarding",
  summary: "Show open core questions, start the session-answers file, record answers",
  usage: 'resumes onboarding [--worker w] [--person p] | onboarding start [--fresh] [--person p] | onboarding find "<question as asked>" ["<another>" ...] [--worker w] [--person p] | onboarding answer <catalog-id> --seen "<question as asked>" [--person p] | onboarding answer <catalog-id> <answer> [--seen "<question as asked>"] [--ask "<question for any employer>"] [--notes <text>] [--policy auto|confirm|ask|person] [--grants yes|no] [--free-text] [--save] [--person p]',
  run(argv) {
    const a = parseArgs(argv, ["save", "fresh", "free-text"]);
    const person = resolvePerson(flag(a, "person"));
    const sub = a._[0] ?? "status";
    const privatePath = privateAnswersPath(person), privateState = loadPrivateAnswers(person);
    const savedPath = savedAnswersPath(person), sessionPath = sessionAnswersPath(person);
    const catalog = new Map(loadCatalog().map((e) => [e.id, e]));
    if (sub === "start") {
      // Every worker applying for this person shares these answers: a fresh start would drop answers another
      // worker's run is using, and every rewrite holds the answers lock so concurrent answers are never lost.
      const busy = has(a, "fresh") ? anyActiveRun(person, loadPipelineConfig().run_active_minutes) : null;
      if (busy) {
        console.error(`another worker's run is open (${rel(busy.path)}): its session answers stand. Run onboarding start without --fresh, or change answers one at a time with onboarding answer.`);
        return 1;
      }
      const r = writeSessionAnswers(person, has(a, "fresh"));
      console.log(`wrote ${rel(sessionPath)} with ${r.count} answers (${r.carried} carried over from the last session)${r.unconfirmed ? `; ${r.unconfirmed} saved answers have no Confirmed date and came from notes or the profile` : ""}`);
      if (r.noted.length) console.log(`answers with notes (exceptions or wording that change how they apply): ${r.noted.join(", ")}`);
      if (r.defaulted.length) console.log(`defaults in effect (${r.defaulted.length}), named to the person once as what you will do, until they say otherwise: ${r.defaulted.join(", ")}`);
      return 0;
    }
    if (sub === "find") {
      // The catalog entries a form's question most likely is, with this session's answer: no reading 400 lines.
      // Several quoted questions are looked up together, one-word labels among them; words without quotes are one question.
      const given = a._.slice(1), questions = given.length > 1 && (given.some((q) => /\s/.test(q.trim())) || given.every((q) => /^\p{Lu}/u.test(q))) ? given : [given.join(" ")];
      if (!questions[0]) throw new Error('onboarding find needs "<question as asked>"');
      const worker = workerOf(flag(a, "worker")), own = loadWorker(person, worker), hidden = own?.data.private ?? [];
      const session = sessionAnswers(person, undefined, worker), saved = loadAnswers(savedPath), { answers: kept, privateIds } = privateState;
      const words = (s: string) => s.replace(/[._<>-]/g, " ");
      // Every wording a form used that an answer already settled counts, so the next form's wording finds the same answer.
      const phrasings = (id: string) => [session.get(id), saved.get(id), kept.get(id)?.record].flatMap((record) => record?.phrasings ?? []);
      const years = catalog.get("experience.years.<skill>");
      // A private concrete skill can exist only in its kept file before a session starts.
      const privateSkills = years?.local ? [...kept.keys()].filter((id) => /^experience\.years\./.test(id)) : [];
      const answeredOnly = [...new Set([...session.keys(), ...saved.keys(), ...privateSkills])].filter((id) => !catalog.has(id) && years && /^experience\.years\./.test(id))
        .map((id): CatalogEntry => ({ ...years!, id, ask: `${years!.ask} (${id.slice("experience.years.".length)})` }));
      // A full label match keeps word order; only rank the remaining candidates by their sets of words.
      const orderedLabel = (s: string) => s.normalize("NFC").toLowerCase().trim()
        .replace(/^["“]|["”]$/g, "").replace(/[?!.]+$/, "").trim().replace(/\s+/g, " ");
      const rank = (asked: string) => [...catalog.values(), ...answeredOnly]
        .map((e) => {
          const question = orderedLabel(asked);
          const labels = [words(e.id), e.ask, ...(e.seenAs ?? "").split(/",\s*"/), ...phrasings(e.id)];
          const exact = question !== "" && labels.some((p) => orderedLabel(p) === question);
          return { e, exact, s: exact ? 1 : Math.max(...labels.map((p) => similarity(asked, p))) };
        })
        .sort((x, y) => y.s - x.s || Number(y.exact) - Number(x.exact))
        .slice(0, 5);
      for (const asked of questions) {
        const ranked = rank(asked), [first, second] = ranked, exact = ranked.filter((r) => r.exact);
        // A clear match stands alone; the runners-up are shown while the choice is open.
        const clear = first?.s >= 0.6 && first.s - (second?.s ?? 0) >= 0.2 ? [first] : null;
        if (questions.length > 1) console.log(`"${asked}"`);
        for (const { e, s } of exact.length ? exact : clear ?? ranked) {
          const current = session.get(e.id), ordinary = saved.get(e.id), local = kept.get(e.id);
          const usePrivate = privateAnswerApplies(local, ordinary);
          const record = current ?? (usePrivate ? local.record : ordinary), answer = record?.answer;
          // A carried private answer remains private even if the catalog or its original file changes.
          const shown = answer && (e.local || record?.local || privateIds.has(e.id))
            ? `answered (private; read it from ${rel(own && hidden.includes(e.id) ? own.privatePath : current ? sessionPath : usePrivate ? local.path : savedPath)})`
            : answer ? `answer: ${answer}` : e.default ? `no answer yet; the default applies: ${e.default}` : "no answer yet";
          console.log(`${e.id} (${e.policy}, match ${s.toFixed(2)}): ${shown}\n  ask: ${e.ask}`);
        }
      }
      return 0;
    }
    if (sub === "answer") {
      const [, id, ...words] = a._;
      if (id && !words.length && flag(a, "seen")?.trim()) return keepWording(person, id, flag(a, "seen")!.trim());
      if (!id || !words.length) { console.error(command.usage); return 2; }
      // One skill's years (experience.years.python) follow the catalog's experience.years.<skill> entry.
      const entry = catalogEntry(catalog, id);
      const policy = (flag(a, "policy") ?? entry?.policy ?? "confirm") as Policy;
      if (!POLICIES.includes(policy)) { console.error(`policy must be one of ${POLICIES.join(", ")}`); return 2; }
      const seen = flag(a, "seen")?.trim();
      const worker = workerOf(flag(a, "worker"));
      const own = loadWorker(person, worker), adds = own?.own.also[id] !== undefined;
      if (own && !adds && (own.own.answers[id] !== undefined || own.missing.includes(id))) {
        console.error(`worker ${worker} has its own answer to ${id}, and this would change every other worker's: change its own with worker set ${worker} --answer ${id}="...", or keep a form's wording with onboarding answer ${id} --seen "..."`);
        return 2;
      }
      const answer = words.join(" ");
      // Leave to act is recorded as a yes or no beside the person's words, never read out of them later.
      const said = flag(a, "grants")?.toLowerCase();
      if (has(a, "grants") && (!LEAVE_QUESTIONS.has(id) || (said !== "yes" && said !== "no"))) { console.error(`--grants takes yes or no, and goes with ${[...LEAVE_QUESTIONS].join(", ")}`); return 2; }
      const grants = LEAVE_QUESTIONS.has(id) ? (said ? said === "yes" : grantsLeave({ answer })) : undefined;
      if (LEAVE_QUESTIONS.has(id) && grants === undefined) {
        console.error(`say whether this answer lets you go ahead without the person: --grants yes when it does, within whatever limits their words set, or --grants no when they keep the step or a say in each case. Go by their words, and ask them when those leave it open.`);
        return 2;
      }
      // An answer is the value a form takes; who said it, why, and its basis go in --notes. Checked before anything is written.
      if (answer.length > MAX_ANSWER && !has(a, "free-text") && !entry?.local) {
        console.error(`an answer is the value a form takes (${answer.length} characters here, more than ${MAX_ANSWER}): give the value, and put its basis, conditions, and the person's words in --notes; pass --free-text for a free-text field's wording`);
        return 2;
      }
      if (!entry) {
        // A removed private entry must not become public via catalog creation or the review inbox.
        if (loadAnswers(sessionPath).get(id)?.local || loadAnswers(savedPath).get(id)?.local || loadPrivateAnswers(person).privateIds.has(id)) {
          console.error(`${id} was kept privately and is no longer in the catalog. Restore its private catalog entry before recording another answer.`);
          return 2;
        }
        // A question the catalog lacks becomes an entry worded for any employer, so every later form finds this answer;
        // an id made up on the spot without one is never found again.
        const ask = flag(a, "ask")?.trim();
        if (!ask || !CATALOG_ID.test(id)) {
          const spaced = (s: string) => s.replace(/[._<>-]/g, " ");
          const near = [...catalog.values()].map((e) => ({ id: e.id, s: Math.max(similarity(spaced(id), spaced(e.id)), similarity(spaced(id), e.ask), seen ? similarity(seen, e.ask) : 0) }))
            .filter((x) => x.s > 0).sort((x, y) => y.s - x.s).slice(0, 3).map((x) => x.id);
          console.error(`${id} is not in the catalog${near.length ? `; closest: ${near.join(", ")}` : ""}. Use a catalog id when one fits (onboarding find "<question as asked>"); for a new question, give a lowercase dotted id and --ask "<the question worded for any employer>", with --seen "<the question as this form asked it>", to add it to custom/onboarding.md.`);
          return 2;
        }
        addCustomEntry(id, ask, seen, policy);
        addInboxEntry(person, { question: seen ?? ask, answer, decided: "derived:session answer", id, suggest: `review the catalog entry added to custom/onboarding.md during a run: "${ask}"` });
        console.log(`added ${id} to custom/onboarding.md, for the person's review (inbox)`);
      }
      // Other workers may be answering at the same moment: read and write the answer files under one lock.
      const given = { answer, ...(grants !== undefined ? { grants } : {}) };
      const before = answerLookup(person)(id);
      const changed = before?.answer !== answer || (LEAVE_QUESTIONS.has(id) && before.grants !== grants);
      const { notes, keepPrivate } = withAnswersLock(person, () => {
        // Notes stay with an answer until replaced (--notes "<text>") or cleared (--notes "").
        const kept = loadPrivateAnswers(person), local = kept.answers.get(id), saved = loadAnswers(savedPath), ordinary = saved.get(id);
        const privatePrev = privateAnswerApplies(local, ordinary) ? local.record : undefined;
        const sessionPrev = loadAnswers(sessionPath).get(id), savedPrev = privatePrev ?? ordinary;
        const keepPrivate = !!(entry?.local || kept.privateIds.has(id) || sessionPrev?.local || savedPrev?.local);
        if (keepPrivate && has(a, "save") && !existsSync(privatePath)) {
          // Creating the canonical store changes which legacy entries can supply an answer. Never let
          // that operation turn a refusal into a default, or reveal an older conflicting ordinary decision.
          const review = new Set(kept.firstSaveReview);
          review.delete(id); // This explicit, validated answer is being kept in the canonical store.
          for (const [other, prior] of kept.answers) {
            const ordinary = saved.get(other);
            if (other !== id && ordinary?.answer && formatAnswer(ordinary) !== formatAnswer(prior.record)) review.add(other);
          }
          if (review.size) {
            const ids = [...review], source = kept.answers.get(ids[0])!.path;
            throw new Error(`cannot create ${rel(privatePath)} without changing existing answers: ${ids.join(", ")}. Review the historical private file ${rel(source)} and reconcile those entries locally before retrying; no answer was written.`);
          }
        }
        const notes = flag(a, "notes") ?? sessionPrev?.notes ?? (savedPrev?.answer === answer ? savedPrev.notes : undefined);
        const phrasings = unionPhrasings(privatePrev?.phrasings, sessionPrev?.phrasings ?? savedPrev?.phrasings, seen ? [seen] : undefined);
        // The person's own answer replaces a default, and with it the default's source.
        const priorSource = sessionPrev?.source ?? (privatePrev?.answer === answer ? privatePrev.source : undefined);
        const source = priorSource === DEFAULT_SOURCE ? undefined : priorSource;
        upsert(sessionPath, sessionHeader(person), formatAnswer({ ...given, id, policy, local: keepPrivate ? true : undefined, notes, source, phrasings }), id);
        if (has(a, "save")) {
          // A private detail is kept, but only in the git-ignored private file, never in the committed answers file.
          const keepPath = keepPrivate ? privateAnswersPath(person) : savedPath;
          const header = keepPrivate ? `---\ntype: private\nperson: ${person}\n---\n\n# Private details (kept out of git)\n` : `---\ntype: answers\nperson: ${person}\n---\n\n# Answers\n`;
          const keptPrev = keepPrivate ? privatePrev : savedPrev;
          const savedNotes = flag(a, "notes") ?? notes ?? keptPrev?.notes;
          upsert(keepPath, header, formatAnswer({ ...given, id, policy, confirmed: today(), notes: savedNotes, source: keptPrev?.source ?? (keepPrivate ? source : undefined), phrasings: unionPhrasings(keptPrev?.phrasings, phrasings) }), id);
        }
        return { notes, keepPrivate };
      });
      if (keepPrivate) console.log(`${id}: answered privately (read it from ${rel(has(a, "save") ? privatePath : sessionPath)})`);
      else console.log(`${id}: ${answer}${has(a, "save") ? " (saved)" : ""}${notes ? `\n  notes: ${notes}` : ""}`);
      const unread = id === "prefs.usage-limit" ? unclearLimit(answer) : null;
      if (unread) console.log(`note: ${unread}`);
      // An account needs a password from somewhere, and a run nobody attends cannot ask for it later.
      if (id === "accounts.handling" && grants) {
        if (!/password manager|session password/i.test(answer)) console.log("note: this names no source for passwords: ask whether they come from the person's password manager or a session password, and record the answer with it");
        else if (/session password/i.test(answer) && !findCredentials(person, repoRoot())) console.log("note: no session password is saved: have the person run `./resumes credentials set` in a terminal (open one for them when you can), before the run starts");
      }
      if (id === "accounts.handling" && grants && !answerLookup(person)("accounts.email")) console.log("note: ask now which email new accounts use, and record it as accounts.email: without it no account can be made");
      if (adds) console.log(`note: this is every worker's answer; ${worker} still adds its own to it (worker set changes that)`);
      // Held applications waiting on this answer come back through `queue next`, but not those of a worker with its own.
      const elsewhere = new Set(listWorkers(person).filter((w) => w.answers?.[id] !== undefined || (w.private?.includes(id) && loadWorker(person, w.worker)!.own.also[id] === undefined)).map((w) => w.worker));
      const { owners } = ownership(person);
      const goesByIt = (r: Record_) => { const whose = owners(belongs(r)); return !whose.length || whose.some((w) => !elsewhere.has(w)); };
      for (const line of freeWaiting(person, id, given, changed, goesByIt)) console.log(line);
      // What the earlier answer ruled out, to screen again when the new one widens it.
      const ruledOut = skipsByRule(person).get(id);
      const n = ruledOut ? ruledOut.queue.length + ruledOut.apps.length : 0;
      if (n) console.log(`${n} posting(s) were skipped under ${id}: if this answer lets any back in, see them with \`queue list --rule ${id}\` (queue reopen, or app reopen)`);
      // An answer is the value a form takes; who said it and when belong in --notes.
      if (/^(\d{4}-\d{2}-\d{2}\b|[A-Z][\w.'-]*(?: [A-Z][\w.'-]*)?,? (?:\d{4}-\d{2}-\d{2}|said|wrote)\b)/.test(answer)) {
        console.log("note: an answer is the value a form takes; put who said it and when, and their own words, in --notes");
      }
      return 0;
    }
    const saved = loadAnswers(savedPath), { answers: kept, privateIds } = privateState, session = loadAnswers(sessionPath);
    console.log(`saved answers (${rel(savedPath)}):`);
    for (const x of saved.values()) {
      const entry = catalogEntry(catalog, x.id);
      const shown = !x.answer ? "(blank)" : x.local || session.get(x.id)?.local || privateIds.has(x.id) || entry?.local ? "(private; value hidden)" : x.answer;
      console.log(`  ${x.confirmed ? "✓" : "?"} ${x.id}: ${shown}${x.confirmed ? "" : "  ← confirm with the person"}`);
    }
    // Name private answers under the files that actually supplied them; never print their content.
    const byPath = new Map<string, string[]>();
    for (const [id, local] of kept) if (local.record.answer && privateAnswerApplies(local, saved.get(id))) {
      const { path } = local;
      if (!byPath.has(path)) byPath.set(path, []);
      byPath.get(path)!.push(id);
    }
    for (const [path, ids] of byPath) console.log(`kept privately (${rel(path)}, ignored by git): ${ids.join(", ")}`);
    // A worker's setup answers only what differs; the rest is asked once, for every worker.
    const worker = workerOf(flag(a, "worker")), own = loadWorker(person, worker);
    if (own) for (const line of describeWorker(own)) console.log(line);
    const inEffect = sessionAnswers(person, undefined, worker), open = openCoreQuestions(person, undefined, inEffect);
    const groups: [string, CatalogEntry[]][] = [
      [`open essential questions (${open.filter((q) => q.essential).length}): forms ask these most; settle them before applying while the person is here, otherwise the applications that need one wait on it`, open.filter((q) => q.essential)],
      [`other open core questions (${open.filter((q) => !q.essential).length}): ask in batches while the person is here, or all before a run they will not attend`, open.filter((q) => !q.essential)],
    ];
    for (const [title, questions] of groups) {
      console.log(`\n${title}`);
      let section = "";
      for (const q of questions) {
        if (q.section !== section) { section = q.section; console.log(`  ${section}`); }
        // Entries that say how to derive or propose the answer are for you to work out and the person to confirm.
        console.log(`    ${q.id}${/^Derived|\bPropose\b/.test(q.ask) ? " [propose from the records]" : ""}: ${q.ask}`);
        if (q.id === "consent.standing-approval") for (const line of approvalPassages(person)) console.log(`      ${line}`);
      }
    }
    const defaults = defaultsInEffect(person, undefined, inEffect);
    if (defaults.length) {
      console.log(`\ndefaults in effect (${defaults.length}): not asked; name them once as what you will do, and the person can opt out of any. A person who reviews each application is asked these instead.`);
      for (const d of defaults) console.log(`  ${d.id}: ${d.default}`);
    }
    console.log(existsSync(sessionPath) ? `\nsession file: ${rel(sessionPath)}` : "\nno session file yet: run `resumes onboarding start`");
    return 0;
  },
};
export default command;
