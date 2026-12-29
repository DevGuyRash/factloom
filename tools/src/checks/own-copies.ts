// A person's or repository's own copy of a prompt is what agents and schedules follow instead of the engine's, so an
// engine update to that prompt changes nothing for them. Warns when the engine's has changed since the copy last did.
// `resumes update` ends with this check, so an update says what it could not bring in.
import { basename, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { git } from "../lib/git.ts";
import type { CheckContext, Rule } from "./types.ts";

const rule: Rule = {
  name: "own-copies",
  run({ root }: CheckContext) {
    const warnings: string[] = [];
    const copies = git(["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "custom/templates/documents/*-prompt.md.hbs", "people/*/templates/*-prompt.md.hbs"], root).out.split("\0").filter(Boolean);
    for (const copy of copies) {
      const engine = `shared/templates/documents/${basename(copy)}`;
      if (!existsSync(join(root, copy)) || !existsSync(join(root, engine))) continue;
      const custom = `custom/templates/documents/${basename(copy)}`;
      const fallback = copy !== custom && existsSync(join(root, custom)) ? custom : engine;
      if (readFileSync(join(root, copy)).equals(readFileSync(join(root, fallback)))) {
        warnings.push(`${copy}: identical to ${fallback}. Remove this copy to inherit future changes.`);
        continue;
      }
      if (fallback !== engine) continue;
      const pending = git(["diff", "--cached", "--name-only", "--", engine], root).out;
      const written = git(["log", "-1", "--format=%H", "--", copy], root).out;
      const newer = written && git(["log", "-1", "--format=%cs", `${written}..HEAD`, "--", engine], root).out;
      if (pending) warnings.push(`${copy}: used instead of ${engine}, which is changing in this update (docs/repository.md)`);
      else if (newer) warnings.push(`${copy}: used instead of ${engine}, which changed on ${newer}, after this copy: bring the change into the copy, or delete it (docs/repository.md)`);
    }
    return { errors: [], warnings };
  },
};
export default rule;
