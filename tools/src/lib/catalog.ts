import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { withFileLock } from "./lock.ts";
import { parse, peek, writeText } from "./frontmatter.ts";
import { dataLayers, engineRoot } from "./layers.ts";
import { findOne, personDir, rel, repoRoot, today, walkMarkdown } from "./repo.ts";
import { FILE_NAMES, LEAVE_QUESTIONS, POLICIES, isSensitiveAnswer } from "./schema.ts";

/** An onboarding-catalog id: lowercase dotted words, such as company.relatives or prefs.schedule.weekends. */
export const CATALOG_ID = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/;

export type Policy = (typeof POLICIES)[number];
/** `essential` entries are core entries asked before the first application; `core` covers both. */
/** `local`: the answer is someone's private detail (an address, references' contact details) and is kept only in git-ignored files. */
/** `default`: the answer used until the person gives another, so the entry is named once rather than asked. */
export type CatalogEntry = { id: string; core: boolean; essential: boolean; section: string; ask: string; seenAs?: string; shape?: string; policy: Policy; local: boolean; default?: string };
/** `phrasings`: the questions as forms worded them that this answer settled, so `onboarding find` matches the next one. */
/** `grants`: for a question that asks for leave (`holds.ts` lists them), whether the answer lets the agent go ahead. */
export type Answer = { id: string; local?: true; grants?: boolean; answer: string; policy: Policy; confirmed?: string; notes?: string; source?: string; phrasings?: string[]; /** Read as blank: what was on file came from an agent, not the person. Never written. */ madeUp?: true };

const field = (block: string, name: string) => block.match(new RegExp(`^- ${name}:[ \\t]*(.*)$`, "m"))?.[1].trim();

/**
 * Entries of the onboarding catalog: shared/onboarding.md, then custom/onboarding.md (an entry there
 * with the same id replaces the shared one, keeping the shared wordings unless it lists its own; new ids
 * are added).
 */
export function loadCatalog(root = repoRoot()): CatalogEntry[] {
  const byId = new Map<string, CatalogEntry>();
  for (const path of dataLayers("onboarding.md", root)) for (const e of catalogEntries(path)) byId.set(e.id, { ...e, seenAs: e.seenAs ?? byId.get(e.id)?.seenAs });
  return [...byId.values()];
}

/** Concrete years-of-experience IDs inherit the one existing skill template; other IDs match literally. */
export function catalogEntry(catalog: ReadonlyMap<string, CatalogEntry>, id: string): CatalogEntry | undefined {
  return catalog.get(id) ?? (/^experience\.years\./.test(id) ? catalog.get("experience.years.<skill>") : undefined);
}

const isCareerQuestion = (id: string): boolean =>
  /^(experience|skills|tools|credentials|education|career)\./.test(id) || ["ai.tools-usage", "history.omitted-roles", "history.reason-for-leaving"].includes(id);

/** The policy of the catalog's entry. A career question it does not have follows `experience.unlisted-skills`, any other is confirmed. */
export const answerPolicy = (catalog: ReadonlyMap<string, CatalogEntry>, id: string): Policy =>
  (catalogEntry(catalog, id) ?? (isCareerQuestion(id) ? catalog.get("experience.unlisted-skills") : undefined))?.policy ?? "confirm";

/**
 * An answer the person never gave: one marked as generated, or a career answer let through as automatic where its
 * question is one to confirm. Earlier rules had agents write such answers, and they must not outlive those rules.
 */
const madeUp = (x: Answer, policy: Policy, kept?: Answer): boolean =>
  !(x.confirmed || (kept?.confirmed && kept.answer === x.answer)) &&
  (/\bgenerated\b/i.test(`${x.source ?? ""} ${x.notes ?? ""}`) || (x.policy === "auto" && policy !== "auto" && isCareerQuestion(x.id)));

/** An answer as the person gave it. One they never gave reads as blank, so its question is open again; its wordings and its privacy stay. */
export const asGiven = (catalog: ReadonlyMap<string, CatalogEntry>, x: Answer, kept?: Answer): Answer =>
  x.answer && madeUp(x, answerPolicy(catalog, x.id), kept) ? { id: x.id, answer: "", policy: answerPolicy(catalog, x.id), local: x.local, phrasings: x.phrasings, madeUp: true } : x;

function allAsGiven(answers: Map<string, Answer>, root: string, kept = answers): Map<string, Answer> {
  const catalog = new Map(loadCatalog(root).map((e) => [e.id, e]));
  return new Map([...answers].map(([id, x]) => [id, asGiven(catalog, x, kept.get(id))]));
}

/**
 * Adds a question met during a run to this repository's catalog additions, worded for any employer, so later forms
 * and onboarding find it. It is marked for the person's review; the engine's catalog stays as it is.
 */
export function addCustomEntry(id: string, ask: string, seen: string | undefined, policy: Policy, saveWorker?: () => void): void {
  const root = repoRoot();
  const path = join(root, "custom", "onboarding.md");
  withFileLock(join(root, "custom", ".catalog.local.lock"), (lock) => `the catalog additions are busy: ${lock}; retry`, () => {
    if (catalogEntries(path).some(e => e.id === id)) return saveWorker?.();
    const previous = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    const text = previous ?? "---\ntype: onboarding-catalog\n---\n\n# Onboarding catalog additions\n\nQuestions this repository adds to the engine's catalog (shared/onboarding.md).\n";
    const section = /^## Added during runs$/m.test(text) ? "" : "\n## Added during runs\n";
    const entry = [`### ${id}`, `- Ask: ${ask}`, ...(seen ? [`- Seen as: "${seen.replace(/"/g, "'")}"`] : []), `- Shape: the value forms take`, `- Policy: ${policy}`, `- Added: ${today()}, during a run; for the person's review`].join("\n");
    mkdirSync(dirname(path), { recursive: true });
    writeText(path, `${text.replace(/\s*$/, "")}\n${section}\n${entry}\n`);
    // Keep the catalog lock until the worker accepts the question. Restore exactly what preceded a rejected setup.
    try { saveWorker?.(); }
    catch (error) {
      if (previous === undefined) unlinkSync(path);
      else writeText(path, previous);
      throw error;
    }
  });
}

function catalogEntries(path: string): CatalogEntry[] {
  if (!existsSync(path)) return [];
  const { body } = parse(readFileSync(path, "utf8"));
  const out: CatalogEntry[] = [];
  let section = "";
  for (const chunk of body.split(/^(?=##+ )/m)) {
    const h2 = chunk.match(/^## (.+)$/m);
    if (h2 && !chunk.startsWith("###")) section = h2[1].trim();
    const h3 = chunk.match(/^### (\S+)(.*)$/m);
    if (!h3) continue;
    out.push({
      id: h3[1], core: /\((?:core|essential)\)/.test(h3[2]), essential: /\(essential\)/.test(h3[2]), section, ask: field(chunk, "Ask") ?? "",
      seenAs: field(chunk, "Seen as"), shape: field(chunk, "Shape"), policy: (field(chunk, "Policy") as Policy) ?? "ask", local: field(chunk, "Stored") === "local",
      ...(field(chunk, "Default") ? { default: field(chunk, "Default") } : {}),
    });
  }
  return out;
}

const ANSWER_FIELDS = ["Answer", "Grants", "Policy", "Confirmed", "Notes", "Source", "Phrasings", "Stored"];

/** Phrasings are kept quoted and separated by semicolons: `"Do you need sponsorship?"; "Will you require a visa?"`. */
const parsePhrasings = (text: string | undefined) => text ? [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\"/g, '"')) : undefined;
const formatPhrasings = (list: string[]) => list.map((p) => `"${p.replace(/"/g, '\\"')}"`).join("; ");

/**
 * An answer block's fields. A field runs on over the lines after it (a note with several conditions, wording
 * for a free-text field) until a blank line, a heading, or the next field.
 */
function answerFields(block: string): Map<string, string> {
  const out = new Map<string, string>();
  let current: string | null = null;
  for (const line of block.split("\n").slice(1)) {
    const m = line.match(/^- ([A-Z][a-z]+):[ \t]?(.*)$/);
    if (m && ANSWER_FIELDS.includes(m[1])) {
      current = m[1];
      out.set(current, m[2].trim());
    } else if (current && line.trim() && !line.startsWith("#")) out.set(current, `${out.get(current)}\n${line.trimEnd()}`);
    else current = null;
  }
  return out;
}

export function parseAnswers(text: string): Map<string, Answer> {
  const out = new Map<string, Answer>();
  for (const block of text.split(/^### /m).slice(1)) {
    const id = block.split("\n")[0].trim();
    const f = answerFields(block);
    out.set(id, {
      id, answer: f.get("Answer") ?? "", policy: (f.get("Policy") as Policy) ?? "confirm",
      ...(f.get("Stored") === "local" ? { local: true } : {}),
      ...(/^(?:yes|no)$/i.test(f.get("Grants") ?? "") ? { grants: /^yes$/i.test(f.get("Grants")!) } : {}),
      confirmed: f.get("Confirmed") || undefined, notes: f.get("Notes") || undefined, source: f.get("Source") || undefined,
      ...(parsePhrasings(f.get("Phrasings"))?.length ? { phrasings: parsePhrasings(f.get("Phrasings")) } : {}),
    });
  }
  return out;
}

export const formatAnswer = (a: Answer) =>
  [`### ${a.id}`, `- Answer: ${a.answer}`, ...(a.local ? ["- Stored: local"] : []), ...(a.grants !== undefined ? [`- Grants: ${a.grants ? "yes" : "no"}`] : []), `- Policy: ${a.policy}`, ...(a.confirmed !== undefined ? [`- Confirmed: ${a.confirmed}`] : []),
   ...(a.notes ? [`- Notes: ${a.notes}`] : []), ...(a.source ? [`- Source: ${a.source}`] : []),
   ...(a.phrasings?.length ? [`- Phrasings: ${formatPhrasings(a.phrasings)}`] : [])].join("\n");

export function savedAnswersPath(person: string, root = repoRoot()) {
  return findOne(person, "answers", root) ?? join(personDir(person, root), "answers.md");
}
export const sessionAnswersPath = (person: string, root = repoRoot()) => join(personDir(person, root), FILE_NAMES.sessionAnswers);
/** The only write destination for kept private answers. Other private documents are read-only inputs. */
export function privateAnswersPath(person: string, root = repoRoot()) {
  const path = join(personDir(person, root), "private.local.md");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error(`${rel(path, root)} must be a regular file or absent; not using this private store`);
  return path;
}

type PrivateAnswer = { record: Answer; path: string; fallback?: boolean };

/** A preexisting ordinary answer stays ahead of a newly discovered fallback. An actual canonical entry,
 * including a deliberately blank one, or the formerly active alternate without a canonical store, wins. */
export function privateAnswerApplies(local: PrivateAnswer | undefined, ordinary: Answer | undefined): local is PrivateAnswer {
  return !!local && (!local.fallback || !ordinary?.answer);
}

/** Without a canonical store, keep the historical first file in effect, including restrictions. Beside
 * a canonical store only recover populated private form details, never an extra source of authority. */
export function loadPrivateAnswers(person: string, root = repoRoot()) {
  const own = privateAnswersPath(person, root), canonicalExists = existsSync(own);
  const answers = new Map<string, PrivateAnswer>(), privateIds = new Set<string>();
  const firstSaveReview = new Set<string>();
  for (const [id, record] of loadAnswers(own)) { privateIds.add(id); answers.set(id, { record, path: own }); }
  for (const path of walkMarkdown(personDir(person, root))) {
    if (path === own) continue;
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    // A candidate we cannot safely classify must not make an old refusal disappear into a default.
    // With an existing canonical store this source was inactive; don't follow it or promote the next file.
    if (!stat.isFile()) {
      if (!canonicalExists) throw new Error(`cannot safely identify the historical private store: ${rel(path, root)} is not a regular file. Inspect that entry locally before continuing.`);
      break;
    }
    const meta = peek(path);
    if (meta?.type !== "private") continue;
    if (!basename(path).includes(".local.") || (meta.person !== undefined && meta.person !== person)) {
      if (!canonicalExists) throw new Error(`cannot safely use historical private file ${rel(path, root)}. Verify its owner and ignored *.local.md filename locally before continuing.`);
      break;
    }
    const effective = new Map(loadCatalog(root).map((e) => [e.id, e]));
    const engine = new Map(catalogEntries(join(engineRoot(), "shared", "onboarding.md")).map((e) => [e.id, e]));
    const fallback = canonicalExists;
    for (const [id, record] of loadAnswers(path)) {
      const entry = catalogEntry(effective, id), builtIn = catalogEntry(engine, id);
      const declaredLocal = !!(entry?.local || builtIn?.local);
      // Built-in decision/settings IDs do not become form details by being relabeled locally.
      // An unrecognized built-in override requires review instead of risking a change of authority.
      const formDetail = !builtIn || builtIn.local || builtIn.id === "experience.years.<skill>" ||
        isSensitiveAnswer(id);
      const decision = LEAVE_QUESTIONS.has(id) || record.grants !== undefined;
      const recoverable = !!record.answer && declaredLocal && formDetail && !decision;
      if (record.answer || decision) privateIds.add(id);
      // Any dropped value can change behavior, including defaults implemented outside the catalog.
      if (!fallback && !recoverable && (record.answer || decision)) firstSaveReview.add(id);
      if (!answers.has(id) && (!fallback || recoverable)) answers.set(id, { record, path, fallback });
    }
    break;
  }
  return { answers, privateIds, firstSaveReview };
}

function keptAnswers(person: string, root = repoRoot()): Map<string, Answer> {
  const kept = loadPrivateAnswers(person, root), answers = loadAnswers(savedAnswersPath(person, root));
  for (const [id, local] of kept.answers) if (privateAnswerApplies(local, answers.get(id))) answers.set(id, local.record);
  for (const id of kept.privateIds) {
    const record = answers.get(id);
    if (record) answers.set(id, { ...record, local: true });
  }
  return answers;
}

/** Answers the person chose to keep: the committed answers file, plus the private ones kept out of git. */
export const loadKeptAnswers = (person: string, root = repoRoot()): Map<string, Answer> => allAsGiven(keptAnswers(person, root), root);
/** This session's answers, shared by every worker (`sessionAnswers` in workers.ts adds a worker's own). */
export const loadSessionAnswers = (person: string, root = repoRoot()): Map<string, Answer> => allAsGiven(loadAnswers(sessionAnswersPath(person, root)), root, keptAnswers(person, root));

export function loadAnswers(path: string): Map<string, Answer> {
  return existsSync(path) ? parseAnswers(parse(readFileSync(path, "utf8")).body) : new Map();
}

/** Whether the person has given an answer of their own: this session's (a default carried there is not one), or a confirmed saved one. */
function answeredByPerson({ id }: CatalogEntry, session: Map<string, Answer>, saved: Map<string, Answer>): boolean {
  const s = session.get(id), kept = saved.get(id);
  return !!(s?.answer && s.source !== DEFAULT_SOURCE) || !!(kept?.answer && kept.confirmed);
}

/** Core catalog questions (essential ones included) that neither the saved answers nor this session's (or a worker's, when given) settle; an entry with a default is settled by it. */
export function openCoreQuestions(person: string, root = repoRoot(), session = loadSessionAnswers(person, root)): CatalogEntry[] {
  const saved = loadKeptAnswers(person, root);
  return loadCatalog(root).filter((e) => e.core && !e.default && !answeredByPerson(e, session, saved));
}

/** The `Source` of an answer that came from the catalog's default rather than from the person. */
export const DEFAULT_SOURCE = "catalog default";

/** Entries whose default is in effect: the person has not answered them, so their default answers forms and steps. */
export function defaultsInEffect(person: string, root = repoRoot(), session = loadSessionAnswers(person, root)): CatalogEntry[] {
  const saved = loadKeptAnswers(person, root);
  return loadCatalog(root).filter((e) => e.default && !answeredByPerson(e, session, saved));
}

export const sessionHeader = (person: string) => `---\ntype: session-answers\nperson: ${person}\nsession: ${today()}\n---\n`;
