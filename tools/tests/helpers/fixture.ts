// Throwaway repository for tests: AGENTS.md + people/ + shared templates copied from the real repo.
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findApplication, type Record_ } from "../../src/lib/applications.ts";
import { readDoc, writeDoc } from "../../src/lib/frontmatter.ts";
import { hostOf, resolveScam } from "../../src/lib/scam.ts";
import { loadCatalog } from "../../src/lib/catalog.ts";
import { LEAVE_QUESTIONS } from "../../src/lib/holds.ts";
import { fileURLToPath } from "node:url";

export const REAL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export function makeFixture(files: Record<string, string> = {}): { root: string; write: (rel: string, text: string) => string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "resumes-fixture-"));
  writeFileSync(join(root, "AGENTS.md"), "# fixture\n");
  mkdirSync(join(root, "people"), { recursive: true });
  cpSync(join(REAL_ROOT, "shared", "templates", "documents"), join(root, "shared", "templates", "documents"), { recursive: true });
  const write = (rel: string, text: string) => {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
    return p;
  };
  write("people/pat-lee/profile.md", "---\ntype: profile\nperson: pat-lee\nname: Pat Lee\nemail: pat@example.com\nphone: (555) 010-0100\nlocation: Phoenix, AZ\nlinks:\n  - https://github.com/example\napply: enabled\n---\n");
  for (const [k, v] of Object.entries(files)) write(k, v);
  return { root, write, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Explicit ordinary-workflow fixture setup: these fictional employers have been independently verified.
 * Scam tests exercise unreviewed/unsafe flows without this helper; this is not a production bypass.
 */
export function verifyFixtureApplication(root: string, ref: string): void {
  const app = findApplication("pat-lee", ref, root);
  const { data, body } = readDoc<Record_>(app.recordPath!);
  data.scam_review = resolveScam(data.scam_review, "cleared", "Fictional test employer and application route independently verified", "Fictional official careers fixture", "https://employer.example/careers", data.url ? [hostOf(data.url)!] : [], data.url);
  writeDoc(app.recordPath!, data, body);
}

/** Saved answers for every essential onboarding question, so a fixture person can reach the submit click. */
export function answerEssentials(root: string, person = "pat-lee"): void {
  const ids = loadCatalog(root).filter((e) => e.essential).map((e) => e.id);
  const blocks = ids.map((id) => `### ${id}\n- Answer: Fixture answer\n${LEAVE_QUESTIONS.has(id) ? "- Grants: yes\n" : ""}- Policy: auto\n- Confirmed: 2026-01-01`);
  writeFileSync(join(root, "people", person, "answers.md"), `---\ntype: answers\nperson: ${person}\n---\n\n# Answers\n\n${blocks.join("\n\n")}\n`);
}
