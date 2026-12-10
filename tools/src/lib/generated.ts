// Generated resumes: active variants whose guide says `generated: true`, built from resumes/source.
// Shared by the reproduction test and `resumes build-resumes --check` (which `resumes update` runs),
// which ask the same question: are the expected files present and up to date?
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { readDoc } from "./frontmatter.ts";
import { listPeople, personDir, repoRoot } from "./repo.ts";
import { stepByLabel, tighten, writeFitted } from "../render/fit.ts";
import { listVariants, loadFacts, loadVariant, resolveContent } from "../render/spec.ts";
import { loadTheme } from "../render/theme.ts";

export type Generated = { person: string; variant: string; docx: string };
type StaleGenerated = Generated & ({ reason: "missing" } | { reason: "different"; fresh: string });

/** Every generated resume under `root` and its configured .docx path, even if that file is absent. */
export function listGenerated(root = repoRoot()): Generated[] {
  const out: Generated[] = [];
  for (const person of listPeople(root)) {
    if (!existsSync(join(personDir(person, root), "resumes", "source", "variants"))) continue;
    for (const variant of listVariants(person, root)) {
      const active = join(personDir(person, root), "resumes", "active", variant);
      const guide = join(active, "guide.md");
      if (!existsSync(guide) || readDoc(guide).data.generated !== true) continue;
      const docx = join(active, `${loadVariant(person, variant, root).output}.docx`);
      out.push({ person, variant, docx });
    }
  }
  return out;
}

/** A .docx's document XML with Word's random relationship ids removed, for exact comparison. */
export async function normalizedXml(file: string): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(file));
  return ((await zip.file("word/document.xml")?.async("string")) ?? "").replace(/r:id="[^"]*"/g, "").replace(/ Id="[^"]*"/g, "");
}

/** Renders a variant's .docx into `dir` the way a build would (a page target needs the full build, with PDFs). */
export async function renderDocx(person: string, variantName: string, dir: string, root = repoRoot()): Promise<string> {
  const variant = loadVariant(person, variantName, root);
  const theme = loadTheme(variant.theme, root, { person, overrides: variant.style });
  const content = resolveContent(loadFacts(person, root), variant);
  // Loaded only to render: every command would otherwise start by loading the Word library.
  const { render } = await import("../render/docx.ts");
  // A page target was met with the fitting step the build recorded in the guide; reuse it, so no PDF is needed.
  // Without a recorded step, measure the way a build does.
  if (variant.pages) {
    const guide = join(personDir(person, root), "resumes", "active", variantName, "guide.md");
    const recorded = existsSync(guide) ? readDoc(guide).data.fitted : undefined;
    const step = typeof recorded === "string" ? stepByLabel(recorded) : undefined;
    if (!step) return (await writeFitted(theme, content, dir, variant.output, variant.pages)).files.find((f) => f.endsWith(".docx"))!;
    const out = join(dir, `${variant.output}.docx`);
    await render(tighten(theme, step), content, out);
    return out;
  }
  const out = join(dir, `${variant.output}.docx`);
  await render(theme, content, out);
  return out;
}

/** Generated resumes with missing output or output that differs from a fresh render. */
export async function staleGenerated(root = repoRoot(), generated: readonly Generated[] = listGenerated(root)): Promise<StaleGenerated[]> {
  const stale: StaleGenerated[] = [];
  let tmp: string | undefined;
  try {
    for (const g of generated) {
      if (!existsSync(g.docx)) {
        stale.push({ ...g, reason: "missing" });
        continue;
      }
      tmp ??= mkdtempSync(join(tmpdir(), "generated-"));
      const fresh = await renderDocx(g.person, g.variant, join(tmp, g.person, g.variant), root);
      if ((await normalizedXml(fresh)) !== (await normalizedXml(g.docx))) stale.push({ ...g, reason: "different", fresh });
    }
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
  return stale;
}
