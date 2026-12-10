import { readFileSync } from "node:fs";
import { openCoreQuestions } from "./catalog.ts";
import { parse } from "./frontmatter.ts";
import { findOne, rel, repoRoot } from "./repo.ts";

/** Whether the person has yet to approve sending their applications without being asked each time. */
export const approvalOpen = (person: string, root = repoRoot()) => openCoreQuestions(person, root).some((q) => q.id === "consent.standing-approval");

/** Words people use when they give, limit, or refuse that approval. They find the passages to read; they never decide. */
const ABOUT_APPROVAL = /\bapprov|\bautonom|\bauto[- ]?(?:apply|submit|approve)|\bwithout (?:my|asking|further)|\b(?:don['’]?t|do not|never|always|first) ask|\bask (?:me|first)|\bcheck with me|\bpermission/i;

/**
 * What the person said in their profile that bears on approval, quoted, the earliest place first: someone who set up
 * before this question existed has often answered it already, and should not be asked again. Only quoted words count,
 * since the text around them is an agent's.
 */
export function saidAboutApproval(person: string, root = repoRoot()): { path: string; quotes: string[] } | null {
  const path = findOne(person, "profile", root);
  if (!path) return null;
  const { body } = parse(readFileSync(path, "utf8"));
  const quotes = [...body.replace(/<!--[\s\S]*?-->/g, "").matchAll(/"([^"\n]{4,600})"|“([^”\n]{4,600})”/g)].map((m) => (m[1] ?? m[2]).trim()).filter((q) => !q.endsWith("?") && ABOUT_APPROVAL.test(q));
  return quotes.length ? { path: rel(path, root), quotes: [...new Set(quotes)] } : null;
}

const RECORD = 'onboarding answer consent.standing-approval "<their words>" --free-text --grants yes|no --save';

/** How to settle the open approval, in one line: from the person's own words when the profile has some, else by asking. */
export function approvalAdvice(person: string, root = repoRoot()): string {
  const said = saidAboutApproval(person, root);
  return said ? `${said.path} quotes them on it: read that (onboarding lists the passages) and record it (${RECORD}); ask only when their words leave it open` : "ask for it first";
}

/** The passages themselves, for the onboarding list. */
export function approvalPassages(person: string, root = repoRoot()): string[] {
  const said = saidAboutApproval(person, root);
  if (!said) return [];
  const clip = (q: string) => (q.length > 200 ? `${q.slice(0, 197)}...` : q);
  return [`they may have answered this already, in ${said.path}. When their words settle it, record them (${RECORD}); where two disagree the later ones stand; ask only when they leave it open:`,
    ...said.quotes.slice(0, 8).map((q) => `  "${clip(q)}"`), ...(said.quotes.length > 8 ? [`  ... and ${said.quotes.length - 8} more there`] : [])];
}
