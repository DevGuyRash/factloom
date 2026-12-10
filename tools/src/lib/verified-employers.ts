import { readDoc, writeDoc } from "./frontmatter.ts";
import { createCompany, findCompany } from "./companies.ts";
import { withFileLock } from "./lock.ts";
import { customDir } from "./layers.ts";
import { join } from "node:path";
import { loadPipelineConfig } from "./pipeline-config.ts";
import { rel, repoRoot } from "./repo.ts";
import { hostOf, resolveScam } from "./scam.ts";
import type { ScamReview } from "./schema.ts";

/**
 * What an independent verification of one employer established: its official page, and the application routes it covers,
 * each with when it was last verified itself: verifying one route says nothing new about another. */
export type EmployerVerification = { official_url: string; routes: { route: string; verified_at: string }[]; verified_at: string };

/** The dated routes of a saved verification. Undated ones (an older form, one date for all) are verified again. */
const datedRoutes = (v: EmployerVerification | undefined) => (Array.isArray(v?.routes) ? v.routes : []).filter((r) => typeof r?.route === "string" && typeof r.verified_at === "string");

/**
 * The employer's part of an application address: the host, and on it the first path segment, since applicant systems
 * host many employers side by side (boards.greenhouse.io/acme). A shared host alone never carries trust over.
 */
export function employerRoute(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  const host = hostOf(url);
  if (!host) return undefined;
  const first = new URL(url).pathname.split("/").filter(Boolean)[0]?.toLowerCase();
  return first ? `${host}/${first}` : host;
}

const withCompanies = <T>(root: string, work: () => T): T =>
  withFileLock(join(customDir(root), "companies", ".verified.local.lock"), (lock) => `company records are busy: ${lock}; retry`, work);

/** Keeps a cleared verification on the employer's dossier (custom/companies), adding this route to those it covers. */
export function rememberVerification(company: string, review: ScamReview, url: unknown, root = repoRoot()): void {
  const v = review.verification;
  const route = employerRoute(url);
  if (!v || !route) return;
  withCompanies(root, () => {
    const dossier = findCompany(company, root) ?? createCompany(company, {}, root);
    const { data, body } = readDoc<Record<string, unknown>>(dossier.path);
    const prior = data.verification as EmployerVerification | undefined;
    const routes = prior && hostOf(prior.official_url) === hostOf(v.official_url) ? datedRoutes(prior).filter((r) => r.route !== route) : [];
    writeDoc(dossier.path, { ...data, verification: { official_url: v.official_url, routes: [...routes, { route, verified_at: v.verified_at }], verified_at: v.verified_at } }, body);
  });
}

/** Drops an employer's remembered verification, when an application under its name turns out to be a scam. */
export function forgetVerification(company: string, root = repoRoot()): void {
  withCompanies(root, () => {
    const dossier = findCompany(company, root);
    if (!dossier) return;
    const { data, body } = readDoc<Record<string, unknown>>(dossier.path);
    if (!data.verification) return;
    const { verification: _, ...rest } = data;
    writeDoc(dossier.path, rest, body);
  });
}

/**
 * Clears a new application from the employer's remembered verification, when that is recent enough
 * (`employer_verification_days`), covers this application's route, and the posting itself raised nothing beyond the
 * unverified identity. Returns the cleared review, or null when the application needs its own verification.
 */
export function clearFromMemory(company: string, review: ScamReview | undefined, url: unknown, root = repoRoot(), now = Date.now()): ScamReview | null {
  const dossier = findCompany(company, root);
  const v = dossier?.data.verification as EmployerVerification | undefined;
  if (!dossier || !v?.official_url || typeof url !== "string") return null;
  const route = employerRoute(url);
  // The employer's own site is verified with every route; any other address by its own verification only.
  const verifiedAt = hostOf(url) === hostOf(v.official_url) ? v.verified_at : datedRoutes(v).find((r) => r.route === route)?.verified_at;
  if (!route || !verifiedAt) return null;
  const age = now - Date.parse(verifiedAt);
  if (!Number.isFinite(age) || age > loadPipelineConfig(root).employer_verification_days * 86400000) return null;
  if ((review?.findings ?? []).some((f) => f.disposition === "open" && f.code !== "identity-unverified") || review?.reviews?.at(-1)?.decision === "confirmed-scam") return null;
  return resolveScam(review, "cleared", `employer verified on ${verifiedAt.slice(0, 10)}; this route is one that verification covers`, rel(dossier.path, root), v.official_url, [hostOf(url)!], url);
}
