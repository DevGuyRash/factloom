// A person's or repository's own copy of a prompt is what agents and schedules follow instead of the engine's, so an
// engine update to that prompt changes nothing for them. Warns when the engine's has changed since the copy last did.
// `resumes update` ends with this check, so an update says what it could not bring in.
import { basename, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { git } from "../lib/git.ts";
import { partialFiles, partialName } from "../lib/templates.ts";
import type { CheckContext, Rule } from "./types.ts";

// Only count shared passages the private prompt actually replaces. A prompt still using
// the same partial picks up edits to it automatically.
function promptParts(text: string): Set<string> {
  return new Set(Array.from(text.matchAll(/\{\{~?>\s*(factloom-prompt-[\w-]+)(?=[\s~}])/g), m => m[1]));
}

const rule: Rule = {
  name: "own-copies",
  run({ root }: CheckContext) {
    const warnings: string[] = [];
    const patterns = ["custom/templates/documents", "people/*/templates"].flatMap(dir => [
      `${dir}/*-prompt.md.hbs`, `${dir}/partials/factloom-prompt-*.hbs`,
    ]);
    const copies = git(["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...patterns], root).out.split("\0").filter(Boolean);
    if (!copies.length) return { errors: [], warnings };
    const customParts = partialFiles(join(root, "custom/templates/documents/partials"));
    for (const copy of copies) {
      const part = copy.includes("/partials/") ? partialName(basename(copy)) : undefined;
      const relative = part ? `partials/${part}.hbs` : basename(copy);
      const engine = `shared/templates/documents/${relative}`;
      if (!existsSync(join(root, copy)) || !existsSync(join(root, engine))) continue;
      const custom = `custom/templates/documents/${part ? "partials/" + (customParts.get(part) ?? basename(copy)) : relative}`;
      const fallback = copy.startsWith("people/") && existsSync(join(root, custom)) ? custom : engine;
      const local = readFileSync(join(root, copy), "utf8");
      const inherited = readFileSync(join(root, fallback), "utf8");
      if (local === inherited) {
        warnings.push(`${copy}: identical to ${fallback}. Remove this copy to inherit future changes.`);
        continue;
      }
      const kept = promptParts(local);
      const hidden = fallback === engine ? [engine] : [];
      for (const part of promptParts(inherited)) {
        if (!kept.has(part) && !customParts.has(part)) hidden.push(`shared/templates/documents/partials/${part}.hbs`);
      }
      if (!hidden.length) continue;
      const pending = git(["diff", "--cached", "--name-only", "--", ...hidden], root).out;
      const written = git(["log", "-1", "--format=%H", "--", copy], root).out;
      const newer = written && git(["log", "-1", "--format=%cs", `${written}..HEAD`, "--", ...hidden], root).out;
      if (pending) warnings.push(`${copy}: used instead of ${fallback}, which is changing in this update (docs/repository.md)`);
      else if (newer) warnings.push(`${copy}: used instead of ${fallback}, which changed on ${newer}, after this copy: bring the change into the copy, or delete it (docs/repository.md)`);
    }
    return { errors: [], warnings };
  },
};
export default rule;
