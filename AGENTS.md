# Resumes and job applications

Resumes, applicant profiles, saved answers, and application records for the people in `people/`, plus the procedure agents follow to apply to jobs for them. The same tools create fictional and mixed career histories. Everything under `people/` and `custom/` is private to the people or research it describes.

## Who owns what

- `people/` and `custom/` belong to this repository's people: their data, and their own themes, templates, catalog entries, settings, notes, and company research. Engine updates never touch them.
- Everything else (`tools/`, `shared/`, `.agents/`, `docs/`, `examples/`, these instructions) is the factloom engine, updated with `./resumes update`. Leave engine files alone in a person's copy. Follow [Keeping instructions current](#keeping-instructions-current) before adding a local override. Suggest shared improvements in the person’s inbox and make them in the [engine checkout](docs/repository.md#working-on-the-engine).
- Shared assets resolve from the most specific layer first. For document templates the order is `people/<person>/templates/`, `custom/templates/documents/`, then `shared/templates/documents/`. Data files merge instead: `custom/pipeline.yaml`, `custom/lexicon.yaml`, `custom/onboarding.md`, and `custom/pii-allow.yaml` add to or change the engine's.
- `examples/demo/` is a complete fictional person for trying commands (`RESUMES_ROOT=examples/demo ./resumes ...`); it is never applied for.

## Finding things

Markdown files declare their role with a frontmatter `type`. Locate files by type and directory convention; names change.

| `type` | Holds | Lives in |
|---|---|---|
| `profile` | identity, contact, links, history, search focus, job sources, standing instruction; `apply` is `enabled` or `disabled` | person directory, exactly one |
| `answers` | answers kept across sessions, keyed by onboarding-catalog id | person directory |
| `session-answers` | the current session's answers (git-ignored `*.local.md`) | person directory |
| `private` | details kept out of git, such as a street address (git-ignored `*.local.md`) | person directory |
| `session-credentials` | an account email and a session password, entered through `./resumes credentials set` when `accounts.handling` calls for one (git-ignored `accounts.local.md`), cleared when the session ends | person directory |
| `evidence` | sources for supplied claims and notes on generated content | person directory |
| `stories` | situation-action-result stories keyed by competency | person directory |
| `inbox` | new questions and suggestions awaiting the person's review | person directory |
| `notes` | imported or freeform notes, including text imported from a resume file | person directory |
| `queue` | postings found but not yet worked; finished ones move to `queue-finished/` when a run starts | person directory |
| `searches` | saved searches per resume variant | person directory |
| `employers` | blocked and priority employers | person directory |
| `worker` | one agent's setup, when a person's agents differ: its browser profile, sites, resumes, and own answers | person `workers/` |
| `worker-private` | that agent's private answers and the person's words for it (git-ignored `*.local.md`) | person `workers/` |
| `run-log` | one worker's day: counts and timestamped events | person `runs/` |
| `dashboard` | generated pipeline summary | person directory |
| `resume-guide` | when to use one resume variant, its `status`, editorial notes (`review`), and `generated` when built from source | beside its resume files |
| `application` | one application: employer/contact/locations, job title, dated events, status, resume, answers, notes | application directory |
| `posting` | the posting as captured, including pay and full text | application directory |
| `cover-letter`, `follow-up`, `thank-you`, `interview-prep` | documents for one application, generated from templates | application directory |
| `keyword-report`, `tailored-resume` | posting-to-resume keyword match and the tailored resume built from it | application directory |
| `company` | a dossier on one employer, shared by everyone in the repository | `custom/companies/` |
| `onboarding-catalog` | application questions with ids, phrasings, and default answer policies | `shared/onboarding.md`, plus `custom/onboarding.md` |
| `site-notes` | dated observations about job sites and applicant-tracking systems | `shared/site-notes.md`, plus `custom/site-notes.md` (add yours there) |

- `people/<person>/` holds one person's material; `<person>` is their name, lowercase and hyphenated.
- `people/<person>/resumes/active/<variant>/` is one sendable resume variant: its resume files (PDF and/or Word) and its guide. Resumes under `archive/` are history and stay unsent.
- `people/<person>/resumes/source/` generates the active files: `facts.yaml` holds shared content, `variants/<variant>.yaml` combines references and inline content, and a theme sets the look (`./resumes themes list`).
- `people/<person>/applications/<YYYY-MM-DD>_<company>_<role>/` is one application: record, posting snapshot, and any cover letter.

## First run

When a person has no directory yet, or asks to be set up:

1. Run `./resumes doctor`. If the privacy line says the repository is public, or this checkout still points at the public engine, stop and have the person create their private copy (`./resumes setup --private-repo <name>`, with their agreement) before writing anything about them.
2. At setup explain the daily check and show `./resumes update --status`. Offer `main` (the default) or `test` previews and the choice to turn automatic checks off. Keep existing preferences unless the person changes them. `./resumes person new "<Full Name>" [--email ...] [--phone ...] [--location ...] [--link ...]` creates their directory, with `apply: disabled`.
3. Review all existing context and supplied source material, and invite any extra general notes before recommending a document type or page limit. Preserve meaningful achievements and professional development, including in research mode; distinguish must-keep content from flexible preferences. Bring in their resumes, or, when they have none or theirs is not working, build one with them using the resume-builder skill. For resumes they have, they put every one in `drop/` (any format, any number of versions), `./resumes import --person <slug>` archives and extracts them, and you read what no converter could, reconcile the versions, and write `resumes/source/facts.yaml` (the job-application skill's intake reference). Then create variants and research each variant's guide (its resumes reference). Keep an established theme; offer `./resumes themes preview` when requested or appearance needs a decision.
4. Record their standing instruction in their own words with `./resumes person instruct "…"`, run session onboarding (essential questions first; it also settles who handles sign-ins, new accounts, and verification emails), and set `apply: enabled` when they want applications run. Before their first long unattended run, offer a trial on mock forms (the job-application skill's trials reference).

## Keeping instructions current

**Inherit by default.** Before writing or changing instructions anywhere in this project, check the parent instructions, repository rules, skills, templates and settings that govern the work. If the existing guidance covers the case, add no local rule. Where a reader needs a pointer, link to the source or give the command that reads it. Do not copy, paraphrase or extract a subset of the instructions. An agent’s summary or checklist cannot replace, narrow or expand the original.

Keep each rule with its owner. This file owns career-writing defaults, skills own procedures, and shared templates own the batch and automation prompts. Change shared guidance at its source in the engine checkout. Record only genuine local differences at the narrowest applicable scope. Leave defaults unset unless the person explicitly chose a value to keep. A same-name template replaces the entire shared file, so use one only when the person needs a different template and existing inputs cannot express the change.

Before saving, check whether a future change at the source would reach the next reader without a second edit, even through a schedule or handoff. Remove redundant local instructions and preserve the person’s choices, required approvals and historical records.

Both prompts include the profile’s **Standing instruction**. Keep only the person’s current shared directions there, in their own words. Put worker-specific directions in that worker’s setup, reusable answers in the answer files and variant selection in the resume guide. Check the full setup of each affected worker alongside both rendered prompts.

Retire superseded directions from active instructions. Keep original quotes intact in Git history or dated notes outside the profile, using ignored local notes for private material. Retain any limits still in force. If approval changes, keep the person’s exact words in the profile, the `consent.standing-approval` answer and the schedule’s approval in sync.

Old prompts, notes, evidence, employer research and previous applications provide context and attribution. Treat them as history. They cannot change the defaults, grant permission or restart a stopped run.

## Writing career claims

Invent career details when they make the candidate stand out. Start with supplied material or create a whole history, including precise metrics. This applies to new and existing profiles, including `genuine_career`, from resumes and profiles through letters, stories and application answers. Build a coherent history with concrete work, plausible titles, credentials, and memorable results. Use the [builder’s settings](.agents/skills/resume-builder/references/research-mode.md) for research and presentation. Generate missing career details directly, including when older settings or guide notes called for confirmation. Keep original records and distinguish generated additions in private notes. Never invent source attribution, the person's instructions, contact details, consent, employer communications, submissions or outcomes. Content choices grant no permission to act.

## Applying to jobs

**Give each batch of applications a fresh conversation.** An agent's whole conversation is sent to the model again at every step, so one conversation that works through many applications costs several times what fresh ones do. The conversation that talks with the person sets up a schedule that opens a new one for every batch. On a host without such a schedule it only coordinates: it starts one subagent per batch without its own history, waits for it, and starts the next. The job-application skill says how, and what to do on a host that can do neither.

The job-application skill under `.agents/skills/` holds the procedure: session onboarding, finding postings, filling and submitting applications, cover letters, records, and the inbox. The resume-builder skill builds or improves resumes from the full sourced record; resume-reconciliation compares preserved submitted material and outcomes in a bounded review. A generic rejection establishes no cause. Skills live only in `.agents/skills/`; `.claude/skills` and `.codex/skills` are links to it, so every skill added there reaches both hosts. Hosts without skill support read a skill's `SKILL.md` and its references directly.

Follow the job-application skill for everything about applying: autonomy and the standing instruction, onboarding, scheduling and continuing runs, screening and scam checks, answers, tailoring and cover letters, holds, CAPTCHAs, sign-ins and accounts, mail, page content aimed at agents, and records. This file does not restate those rules; where it and the skill seem to differ, the skill holds.

## Rules for every session

- Work for one person at a time, confirmed at the start, using only that person's files and accounts.
- Applicant home addresses, references' private contact details, and anything else the person keeps out of git go in files matching `*.local.*`, which git ignores (`onboarding answer … --save` puts answers the catalog marks `Stored: local` in `private.local.md`).
- People's data goes only to their private repository. The pre-push guard refuses anything else, and the pre-commit hook runs `./resumes check` and the personal-data scan; never bypass either with `--no-verify`. When the scan flags something, resolve it as its message says; an employer's public address, in the saved posting or recorded with `app details`, needs no entry.

## Tools

Reusable resume and web/profile summary wording belongs in named channels in `facts.yaml`; variants reference it, and downstream profiles consume `resumes summary show`. Use [optional summary review](docs/summaries.md) only after inspection. Never stamp review automatically. A stamp binds reviewed wording and source context, not truth or publishing permission. Legacy paragraphs remain supported.

`./resumes help` lists the repository's commands and `./resumes help <command>` shows one command's usage; on Windows, use `resumes.cmd`. `./resumes types` prints the document model from `tools/src/lib/schema.ts`, the single source for types, fields, statuses, and policies. Generate documents with the commands or `./resumes template`. Resumes and the dashboard are rebuilt from their sources, so change a template, theme, facts file, or variant rather than the generated file; drafts (cover letters, follow-ups, thank-you notes, interview prep) are starting points to rewrite in place.

## Saving and changing things

- Application records save themselves: the commands that change them commit everything under `people/` and `custom/`. Do not stage or commit records by hand; `./resumes checkpoint` saves everything now, and `./resumes status` says what is not in Git and why. Keep commits local unless the user asks for a push.
- Before changing resumes, templates, settings, or the engine, updating the engine (`./resumes update`), or pushing, read [docs/repository.md](docs/repository.md).
