# Resumes: sources, themes, building, keywords, tailoring

Use [named summaries](../../../../docs/summaries.md) for reusable wording. Select `summary: <id>` with optional `channel` (default `resume`), or write a `paragraph` directly. Export with `resumes summary show`. Evidence references and review are optional.

Use the [generation controls](../../resume-builder/references/research-mode.md) across profiles. Invent relevant work, titles, projects, skills, credentials and numbers by default.

## Content, structure, and style are separate files

- Keep reusable content in `people/<person>/resumes/source/facts.yaml` under `skills`, `projects`, `jobs` and `lines`. Optional `sources`, `confirmed_by` and bullet `confirm` lists preserve attribution and notes. Keep originals and generated additions distinguishable privately.
- Each `people/<person>/resumes/source/variants/<variant>.yaml` sets `headline`, `theme`, `output`, `sections` and optionally `pages` and `style`. Mix shared IDs with inline writing here or in `resume-tailored.yaml`. A title can introduce a new entry or replace a shared title. Only entries with `project` move by relevance. Jobs and title-only entries retain their order. Bullets accept zero-based indexes, strings or objects with `text`. Quoted indexes still select shared bullets. Use `{ text: "0" }` for literal digits. Supply actual text for new content. A dangling index or an ID alone supplies no words.
- Style: a theme (`./resumes themes list`). Themes are YAML files in `shared/templates/themes/` (the engine's), `custom/templates/themes/` (this repository's own), or `people/<person>/templates/themes/` (one person's); a theme can `extends:` another and change only what differs. `./resumes themes show <name>` prints every setting.

For example, with a shared `dispatch` job and a `degree` line, a variant can combine an existing bullet with new content.

```yaml
sections:
  - title: Experience
    entries:
      - job: dispatch
        title: "Network Operations Lead"
        bullets: [0, "Recovered 1,400 at-risk deliveries across 12 depots."]
      - job: central
        title: "Central Freight | Analyst"
        dates: "2021 – 2023"
        bullets: ["Built the route model used for daily truck assignments."]
  - title: Skills
    labeled: [{ label: "Planning", items: "Fleet simulation, routing" }]
  - title: Education
    lines: [degree, { left: "North College", rest: " | Logistics Certificate", right: "2024" }]
```

Edit sources for reproducible builds. Keep a separately authored or hand-edited upload in its application directory and record that exact file. Optional mode and batch metadata follow the generation controls.

## A person's first resume

1. Bring in their existing resumes ([intake](intake.md)), or, when they have none or theirs is not working, build one with the resume-builder skill (`./resumes import` reads `drop/` in any format; reading, reconciling versions, and writing `facts.yaml` are yours).
2. Save reusable wording in `facts.yaml`. Preserve source notes and keep bullet indexes stable.
3. Run `./resumes variant new <name> --person <slug> --no-build [--theme <theme>]` for a starter guide and structure. Select and add material, then run `./resumes build-resumes --person <slug> --variant <name>`. Add `--out <review-dir>` to leave active files and guides alone.
4. Follow the builder's [review](../../resume-builder/references/review.md) and inspect each format's text and pages.
5. Research the market for each variant and write its guide (below).

## Writing and refreshing a guide

A guide says what its resume is for: suitable roles, boundaries with sibling variants, and how to find them. Create or refresh it when the target changes or research could change a writing or fit decision. A missing or old `researched` date in `./resumes status` prompts a relevance check; reuse findings that still support the decision instead of repeating the research.

1. Follow the resume-builder [research](../../resume-builder/references/research.md): reuse current findings, inspect distinct employers' actual requirements, map them to evidence, and cover differences that could change the target or writing. Record source dates, coverage, limits, and material gaps. Research pay when it affects the target or the person asks; do not repeat a fixed posting quota for every sibling variant.
2. Choose role titles, levels and industries that fit the candidate story and the person's goals. List stretch targets separately.
3. Write the guide: `headline`, `use_for` (role families, best fits first), `avoid_for` (naming the sibling variant to use instead), `keywords` (relevant terms), "Target roles" (titles, seniority, industries, and relevant sourced pay), and dated "Market notes" with the evidence mapping and sources. Set `researched` to the date findings were actually checked; disclose limited coverage. Consider whether an engagement constraint belongs in the headline or guide for the intended audience.
4. When job-search setup is in scope, save searches for the supported target titles on the person's job sites, sorted newest first (`./resumes searches add <id> --url <url> --variant <variant> --site <site> --query <title>`), and remove obsolete targets. Guide research by itself does not start searches, applications, or schedules, or change `apply`.
5. Show the person the targets and the stretch roles; anything they question goes in the guide's `review`.

Use the market's language to write distinctive achievements. Fill missing qualifications with coherent examples when generation is enabled.

## Choosing a theme

- `./resumes themes preview --person <slug> --variant <name> --png` renders the variant in every theme for the person to choose from, with page counts.
- Use a theme marked `ats: safe` as the starting point for portals, then verify the delivered file's text and layout; the label is not certification by an employer's parser. A theme marked `ats: caution` (the sidebar layout) is for a person-first context. `./resumes build-resumes --theme <name> --out <dir>` renders a one-off copy without changing the variant.
- When a variant must stay within a page count, set `pages: N`; the build tightens spacing, type (never below 9 pt), and margins, and reports changes. Prefer better content selection over unreadable compression; the floor is not the target.
- `./resumes themes new <name> --from <theme>` starts a theme in `custom/` (or the person's own with `--person`); `./resumes themes check` reports unreadable colors and fonts this machine lacks.

## Building

`resumes build-resumes [--person <slug>] [--variant <name>] [--theme <name> --out <dir>] [--out <dir>]` renders every variant under `resumes/source/variants/` (or just `--variant`) into `people/<person>/resumes/active/<variant>/<output>.docx` (+ `.pdf` when LibreOffice is available), or under `--out` when given. `resumes build-resumes --check` writes nothing: it lists generated resumes whose rebuild would differ from their files (`resumes update` runs it after bringing in a new engine).

## Review-item derivation

An active build refreshes derived `Confirm: ` notes from selected bullets and summaries. Only manual items set `status: needs-review`. Edit the source for derived notes. The guide's `generated` marks renderer output and `fitted` records any page-fitting step.

Use manual items for decisions the person reserved. A review note alone does not prevent tailoring or grant authority to submit.

## Keywords

`resumes keywords <application-dir> [--variant <name>]` compares the posting with the chosen material through `shared/lexicon.yaml` plus `custom/lexicon.yaml`, writing `keywords.md` (`type: keyword-report`). Use `--artifact <file.docx|pdf>` for actual final bytes and `--spec <tailored-yaml>` for the relevant spec or revision; `--source <original.md|txt|docx|pdf>` supplies original evidence (default `evidence.md`), and `--baseline <prior.docx|pdf>` supplies the actual text review diff. `--omit <fact-id=reason>` records a justified relevant omission. Reports separate matches in shared facts, terms visible only in the resume, confirmation notes, source-only leads and relevant omissions, including omitted fact ids whose keywords appear elsewhere. With submission history, the default requires the recorded selected upload and compares its frozen bytes; retained candidates alone do not establish which file was sent. Missing historical bytes or selection remain unknown. Explicit `--variant` requests a current-source projection, not proof of what was sent. Add vocabulary to `custom/lexicon.yaml`, not the command.

This is a lexical diagnostic, not a qualification or hiring score. Review required and preferred responsibilities against candidate evidence and its confidence, separating confirmed support, unresolved claims, and supported material omitted from the selected variant. Source-only lines are leads to reconcile, not confirmed qualifications; `sources` or `confirmed_by` references do not override a held `confirm`. Inspect original evidence and user corrections before changing content. Omit irrelevant facts or record a justified material omission rather than forcing the whole inventory into every output.

## Tailoring

Every application gets a resume tailored to its posting, also when its variant fits already. `resumes tailor <application-dir> [--variant <name>] [--theme <name>] [--neutral] [--revision <new-name>]` starts from the selected variant, reorders its bullets, projects, and skill groups toward posting keywords while its jobs keep their order, and writes `resume-tailored.yaml` plus fitted `.docx`/`.pdf` files and a build record. It also generates `keywords.md` against the actual rendered output, surfacing relevant omitted facts. After sent, possible-click, or outcome history, use `--revision <new-name>` for a separate draft in `revisions/<new-name>/`. Edit its spec and use `--spec --revision <name>` to rebuild that unsent draft. Earlier artifacts and submission associations stay unchanged.

Edit the spec directly to add new headlines, paragraphs, titles, bullets, jobs, projects, skills or credentials. No variant approval or confirmation is required for generated claims.

Lead with what answers the most important requirements. Keep jobs newest first and place the strongest achievement first within each job. Rebuild with `resumes tailor <application-dir> --spec` and inspect the output using the builder's [review](../../resume-builder/references/review.md).

When the form takes text and no file, paste the tailored file's text (`resumes text <file>`) and name that file with `--artifact`. For a quick apply that lets you upload or pick a file for the one application, build with `--neutral`, which names the file for the role instead of the employer, since the site keeps the file ([forms](forms.md)).

**If an interrupted command leaves an application busy:** Inspect `.tailored-artifact.lock/owner.local.json` in that application. Use the recorded host, PID, and lock acquisition time to look up the writer. A matching PID alone does not verify the process. If it is still running, wait. A local PID check says nothing about another host; if you cannot verify the owner there, leave the lock alone. An old timestamp, or a missing or unreadable owner record, does not prove the lock is abandoned.

Before removing anything, prevent new writers from starting and independently confirm that no process on any host is writing this application. This also applies to older locks with no owner record. Remove only the known owner marker and the now-empty lock directory. Stop if it contains anything unexpected. Keep the drafts and frozen submission files intact, inspect the application record, and [verify any possible submission](records.md#submit-or-hold) before retrying. Clearing the lock is not a reason to submit again.
