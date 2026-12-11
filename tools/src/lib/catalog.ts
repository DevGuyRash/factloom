import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "./frontmatter.ts";
import { dataLayers } from "./layers.ts";
import { findOne, personDir, repoRoot, today } from "./repo.ts";
import { FILE_NAMES, POLICIES } from "./schema.ts";

export type Policy = (typeof POLICIES)[number];
/** `essential` entries are core entries asked before the first application; `core` covers both. */
/** `local`: the answer is someone's private detail (an address, references' contact details) and is kept only in git-ignored files. */
/** `default`: the answer used until the person gives another, so the entry is named once rather than asked. */
export type CatalogEntry = { id: string; core: boolean; essential: boolean; section: string; ask: string; seenAs?: string; shape?: string; policy: Policy; local: boolean; default?: string };
/** `phrasings`: the questions as forms worded them that this answer settled, so `onboarding find` matches the next one. */
/** `grants`: for a question that asks for leave (`holds.ts` lists them), whether the answer lets the agent go ahead. */
export type Answer = { id: string; grants?: boolean; answer: string; policy: Policy; confirmed?: string; notes?: string; source?: string; phrasings?: string[] };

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

const ANSWER_FIELDS = ["Answer", "Grants", "Policy", "Confirmed", "Notes", "Source", "Phrasings"];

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
      ...(/^(?:yes|no)$/i.test(f.get("Grants") ?? "") ? { grants: /^yes$/i.test(f.get("Grants")!) } : {}),
      confirmed: f.get("Confirmed") || undefined, notes: f.get("Notes") || undefined, source: f.get("Source") || undefined,
      ...(parsePhrasings(f.get("Phrasings"))?.length ? { phrasings: parsePhrasings(f.get("Phrasings")) } : {}),
    });
  }
  return out;
}

export const formatAnswer = (a: Answer) =>
  [`### ${a.id}`, `- Answer: ${a.answer}`, ...(a.grants !== undefined ? [`- Grants: ${a.grants ? "yes" : "no"}`] : []), `- Policy: ${a.policy}`, ...(a.confirmed !== undefined ? [`- Confirmed: ${a.confirmed}`] : []),
   ...(a.notes ? [`- Notes: ${a.notes}`] : []), ...(a.source ? [`- Source: ${a.source}`] : []),
   ...(a.phrasings?.length ? [`- Phrasings: ${formatPhrasings(a.phrasings)}`] : [])].join("\n");

export function savedAnswersPath(person: string, root = repoRoot()) {
  return findOne(person, "answers", root) ?? join(personDir(person, root), "answers.md");
}
export const sessionAnswersPath = (person: string, root = repoRoot()) => join(personDir(person, root), FILE_NAMES.sessionAnswers);
/**
 * Kept answers that must stay out of git: `private.local.md`, which git ignores. Another file of `type: private`
 * (a street address kept on its own) stands in only while that one does not exist.
 */
export function privateAnswersPath(person: string, root = repoRoot()) {
  const own = join(personDir(person, root), "private.local.md");
  return existsSync(own) ? own : findOne(person, "private", root) ?? own;
}

/** Answers the person chose to keep: the committed answers file, plus the private ones kept out of git. */
export function loadKeptAnswers(person: string, root = repoRoot()): Map<string, Answer> {
  return new Map([...loadAnswers(savedAnswersPath(person, root)), ...loadAnswers(privateAnswersPath(person, root))]);
}

export function loadAnswers(path: string): Map<string, Answer> {
  return existsSync(path) ? parseAnswers(parse(readFileSync(path, "utf8")).body) : new Map();
}

/** Whether the person has given an answer of their own: this session's (a default carried there is not one), or a confirmed saved one. */
function answeredByPerson(id: string, session: Map<string, Answer>, saved: Map<string, Answer>): boolean {
  const s = session.get(id);
  return !!(s?.answer && s.source !== DEFAULT_SOURCE) || !!(saved.get(id)?.answer && saved.get(id)?.confirmed);
}

/** Core catalog questions (essential ones included) that neither the saved answers nor this session's answers settle; an entry with a default is settled by it. */
export function openCoreQuestions(person: string, root = repoRoot()): CatalogEntry[] {
  const saved = loadKeptAnswers(person, root);
  const session = loadAnswers(sessionAnswersPath(person, root));
  return loadCatalog(root).filter((e) => e.core && !e.default && !answeredByPerson(e.id, session, saved));
}

/** The `Source` of an answer that came from the catalog's default rather than from the person. */
export const DEFAULT_SOURCE = "catalog default";

/** Entries whose default is in effect: the person has not answered them, so their default answers forms and steps. */
export function defaultsInEffect(person: string, root = repoRoot()): CatalogEntry[] {
  const saved = loadKeptAnswers(person, root);
  const session = loadAnswers(sessionAnswersPath(person, root));
  return loadCatalog(root).filter((e) => e.default && !answeredByPerson(e.id, session, saved));
}

export const sessionHeader = (person: string) => `---\ntype: session-answers\nperson: ${person}\nsession: ${today()}\n---\n`;
