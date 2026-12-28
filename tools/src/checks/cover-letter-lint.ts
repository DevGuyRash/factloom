// Cover-letter checks, shared by `resumes check` (every letter) and `resumes letter` (before it
// renders one): the letter sits in an application directory whose record's company/role match the
// letter's own frontmatter (when the letter states them), the body mentions the company, it carries
// no draft markers, and it repeats no phrase the person has not confirmed (facts.yaml `confirm`).
import { lstatSync } from "node:fs";
import { dirname, relative } from "node:path";
import { DRAFT_MARKERS } from "../lib/schema.ts";
import { normalizeCompany, sameEmployer } from "../lib/text.ts";
import { allConfirms, factsPath, loadFacts } from "../render/spec.ts";
import type { CheckContext, Rule } from "./types.ts";

function unconfirmedPhrases(root: string, person: string): string[] | null {
  // Only an absent source is optional. An unreadable source cannot establish that there are no holds.
  try {
    lstatSync(factsPath(person, root));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
  try {
    const facts = loadFacts(person, root);
    return facts && typeof facts === "object" && !Array.isArray(facts) ? allConfirms(facts) : null;
  } catch {
    return null;
  }
}

type LetterInput = {
  rel: string;
  body: string;
  data?: Record<string, unknown> | null;
  record?: Record<string, unknown> | null;
  person?: string;
  root: string;
  /** The person's unconfirmed phrases, when the caller keeps them between letters. */
  phrases?: (person: string) => string[] | null;
};

/** Everything wrong with one letter, each message prefixed with `rel`; empty when the letter may be sent. */
export function letterProblems({ rel, body, data, record, person, root, phrases = (who) => unconfirmedPhrases(root, who) }: LetterInput): string[] {
  const errors: string[] = [];
  const hit = body.match(DRAFT_MARKERS);
  if (hit) errors.push(`${rel}: letter text contains '${hit[0]}'`);

  if (!record) {
    errors.push(`${rel}: no application record in its directory`);
  } else {
    const recCompany = record.company != null ? String(record.company) : undefined;
    const recRole = record.role != null ? String(record.role) : undefined;
    const letterCompany = data?.company != null ? String(data.company) : undefined;
    const letterRole = data?.role != null ? String(data.role) : undefined;
    // A letter may use the employer's everyday name ("Amazon" for "Amazon.com Services LLC") when it is a shorter form of the record's.
    if (letterCompany && recCompany && !sameEmployer(letterCompany, recCompany)) {
      errors.push(`${rel}: company '${letterCompany}' does not match the application record's '${recCompany}'`);
    }
    if (letterRole && recRole && letterRole.trim().toLowerCase() !== recRole.trim().toLowerCase()) {
      errors.push(`${rel}: role '${letterRole}' does not match the application record's '${recRole}'`);
    }
    const company = letterCompany ?? recCompany;
    if (company && !normalizeCompany(body).includes(normalizeCompany(company))) {
      errors.push(`${rel}: letter body does not mention ${company}${letterCompany ? "" : " (a letter that uses a shorter name sets `company:` in its frontmatter to that name)"}`);
    }
  }

  const who = person ?? (typeof data?.person === "string" ? data.person : undefined);
  if (who) {
    const unconfirmed = phrases(who);
    if (unconfirmed === null) {
      const source = relative(root, factsPath(who, root));
      errors.push(`${rel}: could not check unconfirmed phrases in ${source}; restore or repair facts.yaml before retrying`);
    } else {
      for (const phrase of unconfirmed) {
        if (body.toLowerCase().includes(phrase.toLowerCase())) errors.push(`${rel}: letter repeats unconfirmed phrase '${phrase}'`);
      }
    }
  }
  return errors;
}

const rule: Rule = {
  name: "cover-letter-lint",
  run(ctx: CheckContext) {
    const errors: string[] = [];
    const records = new Map(ctx.byType("application").map((d) => [dirname(d.path), d.data]));
    const read = new Map<string, string[] | null>();
    const phrases = (who: string) => read.has(who) ? read.get(who)! : read.set(who, unconfirmedPhrases(ctx.root, who)).get(who)!;
    for (const doc of ctx.byType("cover-letter")) {
      errors.push(...letterProblems({ rel: doc.rel, body: doc.body, data: doc.data, record: records.get(dirname(doc.path)), root: ctx.root, phrases }));
    }
    return { errors, warnings: [] };
  },
};
export default rule;
