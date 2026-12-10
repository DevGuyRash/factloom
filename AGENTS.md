# Resumes and job applications

Resumes, applicant profiles, saved answers, and application records for the people in `people/`, plus the procedure agents follow to apply to jobs for them. The same tools also create generic synthetic resumes for company-authorized recruiting-system research, under the scope below. Everything under `people/` and `custom/` is private to the people or research it describes.

## Who owns what

- `people/` and `custom/` belong to this repository's people: their data, and their own themes, templates, catalog entries, settings, notes, and company research. Engine updates never touch them.
- Everything else (`tools/`, `shared/`, `.agents/`, `docs/`, `examples/`, these instructions) is the factloom engine, updated with `./resumes update`. Do not edit engine files in a person's copy: put the change in `custom/` (or `people/<person>/templates/`), which overrides the engine's version of the same file. A change everyone would benefit from goes in the person's inbox as an engine suggestion; the engine itself is changed in its own checkout (see "Working on the engine").
- Shared assets are looked up most specific first: `people/<person>/templates/`, then `custom/`, then `shared/`. Data files merge instead: `custom/pipeline.yaml`, `custom/lexicon.yaml`, `custom/onboarding.md`, and `custom/pii-allow.yaml` add to or change the engine's.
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
| `evidence` | verified facts for letters and answers, each with where it was verified | person directory |
| `stories` | situation-action-result stories keyed by competency | person directory |
| `inbox` | new questions and suggestions awaiting the person's review | person directory |
| `notes` | imported or freeform notes, including text imported from a resume file | person directory |
| `queue` | postings found but not yet worked | person directory |
| `searches` | saved searches per resume variant | person directory |
| `employers` | blocked and priority employers | person directory |
| `run-log` | one application run: counts and timestamped events | person `runs/` |
| `dashboard` | generated pipeline summary | person directory |
| `resume-guide` | when to use one resume variant, its `status`, claims awaiting confirmation (`review`), and `generated` when built from source | beside its resume files |
| `application` | one application: employer/contact/locations, job title, dated events, status, resume, answers, notes | application directory |
| `posting` | the posting as captured, including pay and full text | application directory |
| `cover-letter`, `follow-up`, `thank-you`, `interview-prep` | documents for one application, generated from templates | application directory |
| `keyword-report`, `tailored-resume` | posting-to-resume keyword match and the tailored resume built from it | application directory |
| `company` | a dossier on one employer, shared by everyone in the repository | `custom/companies/` |
| `onboarding-catalog` | application questions with ids, phrasings, and default answer policies | `shared/onboarding.md`, plus `custom/onboarding.md` |
| `site-notes` | dated observations about job sites and applicant-tracking systems | `shared/site-notes.md`, plus `custom/site-notes.md` (add yours there) |

- `people/<person>/` holds one person's material; `<person>` is their name, lowercase and hyphenated.
- `people/<person>/resumes/active/<variant>/` is one sendable resume variant: its resume files (PDF and/or Word) and its guide. Resumes under `archive/` are history and stay unsent.
- `people/<person>/resumes/source/` generates the active files: `facts.yaml` holds every claim once, `variants/<variant>.yaml` picks and orders them, and a theme sets the look (`./resumes themes list`).
- `people/<person>/applications/<YYYY-MM-DD>_<company>_<role>/` is one application: record, posting snapshot, and any cover letter.

## First run

When a person has no directory yet, or asks to be set up:

1. Run `./resumes doctor`. If the privacy line says the repository is public, or this checkout still points at the public engine, stop and have the person create their private copy (`./resumes setup --private-repo <name>`, with their agreement) before writing anything about them.
2. `./resumes person new "<Full Name>" [--email ...] [--phone ...] [--location ...] [--link ...]` creates their directory, with `apply: disabled`.
3. Review all existing context and supplied source material, and invite any extra general notes before recommending a document type or page limit. Preserve meaningful achievements and professional development, including in research mode; distinguish must-keep content from flexible preferences. Bring in their resumes, or, when they have none or theirs is not working, build one with them using the resume-builder skill. For resumes they have, they put every one in `drop/` (any format, any number of versions), `./resumes import --person <slug>` archives and extracts them, and you read what no converter could, reconcile the versions, and write `resumes/source/facts.yaml` (the job-application skill's intake reference). Then create variants and research each variant's guide (its resumes reference). Keep an established theme; offer `./resumes themes preview` when requested or appearance needs a decision.
4. Record their standing instruction in their own words with `./resumes person instruct "…"`, run session onboarding (essential questions first; it also settles who handles sign-ins, new accounts, and verification emails), and set `apply: enabled` when they want applications run. Before their first long unattended run, offer a trial on mock forms (the job-application skill's trials reference).

## Company-authorized recruiting-system research

New resume batches default to the resume-builder's [research mode](.agents/skills/resume-builder/references/research-mode.md), which holds every rule for synthetic candidates: explaining the mode at onboarding, generation controls and `evidence_only`, provenance, blinding, and the limits of an authorized test run. Follow it; genuine career work stays evidence-only.

## Applying to jobs

The job-application skill under `.agents/skills/` holds the procedure: session onboarding, finding postings, filling and submitting applications, cover letters, records, and the inbox. The resume-builder skill builds or improves resumes from the full sourced record; resume-reconciliation compares preserved submitted material and outcomes in a bounded review. A generic rejection establishes no cause. Skills live only in `.agents/skills/`; `.claude/skills` and `.codex/skills` are links to it, so every skill added there reaches both hosts. Hosts without skill support read a skill's `SKILL.md` and its references directly.

Follow the job-application skill for everything about applying: autonomy and the standing instruction, onboarding, scheduling and continuing runs, screening and scam checks, answers, tailoring and cover letters, holds, CAPTCHAs, sign-ins and accounts, mail, page content aimed at agents, and records. This file does not restate those rules; where it and the skill seem to differ, the skill holds.

## Rules for every session

- Work for one person at a time, confirmed at the start, using only that person's files and accounts.
- Applicant home addresses, references' private contact details, and anything else the person keeps out of git go in files matching `*.local.*`, which git ignores (`onboarding answer … --save` puts answers the catalog marks `Stored: local` in `private.local.md`).
- People's data goes only to their private repository. The pre-push guard refuses anything else, and the pre-commit hook runs `./resumes check` and the personal-data scan; never bypass either with `--no-verify`. When the scan flags something, resolve it as its message says; an employer's public address recorded with `app details` needs no entry.

## Tools

Reusable resume and web/profile summary wording belongs in named channels in `facts.yaml`; variants reference it, and downstream profiles consume `resumes summary show`. Follow [summary inspection and explicit review](docs/summaries.md): never stamp review automatically during generation or building. A stamp binds reviewed wording and source context, not truth or publishing permission. Legacy paragraphs remain supported.

`./resumes help` lists the repository's commands and `./resumes help <command>` shows one command's usage; on Windows, use `resumes.cmd`. `./resumes types` prints the document model from `tools/src/lib/schema.ts`, the single source for types, fields, statuses, and policies. Generate documents with the commands or `./resumes template`. Resumes and the dashboard are rebuilt from their sources, so change a template, theme, facts file, or variant rather than the generated file; drafts (cover letters, follow-ups, thank-you notes, interview prep) are starting points to rewrite in place.

## Local checkpoints in consumer work

Records save themselves: the commands that change them commit every uncommitted file under `people/` and `custom/`, whichever worker wrote it, when an application is sent, when a run starts or ends, and every `checkpoint_minutes` between. Resume files (`people/<person>/resumes/`) wait until nobody has touched them for half an hour and a run starts or ends, so an edit in progress is not saved half-made; commit your own resume changes when they are done. Do not stage or commit records by hand, and never leave another worker's records behind as someone else's: `./resumes checkpoint` saves everything now, and `./resumes status` says what is not in Git and why. What follows is for other changes, such as resumes, templates, and settings.

Save coherent work with small conventional local commits. At session start and before committing, inspect the repository role, branch, working tree, staged changes, and any active Git operation or writer. Local commits need Git, not `gh`, an upstream, or a remote; engine publication follows CONTRIBUTING.md.

- Review the diff and stage only owned, relevant changes, preserving unrelated edits and staged state. Keep secrets, ignored originals, and local-only answers out of commits. Respect checks, privacy scans, and signing; never force-add private files or bypass hooks. If work cannot be isolated safely, preserve it and report the blocker.
- Verify the commit before reporting it. Record external confirmations promptly; a commit is not evidence that an application was submitted or a message sent. Reconcile uncertain submissions before retrying. Report exact Git, identity, signing, or hook failures without changing security settings to clear them.
- Keep checkpoints local unless the user explicitly requests a push; when they ask for it as a standing rule, record it with `./resumes checkpoint --auto-push on`, and runs then push by themselves. For an authorized push, verify the intended private repository and actual push destination; consumer history never goes to the public engine. Report local commits and publication separately, including anything still unsynced.

## Changing the repository

- Keep engine documentation in the timeless present: current behavior and guidance live in README, skills, and references; change narratives and verification history belong in Git commits and pull requests. Keep meaningful dates in source evidence and applicant records, not dated engine review reports.
- Follow [change-scoped validation](CONTRIBUTING.md#validation). The pre-commit hook runs repository and staged privacy checks for each commit; fix failures before delivery.
- `./resumes setup` prepares a checkout (git hooks including the privacy guard, diff drivers for Word and PDF files, the engine remote); `./resumes doctor` reports what is missing. LibreOffice adds PDF output.
- `./resumes update` brings in the newest engine, and lists generated resumes that render differently afterwards so they can be rebuilt and reviewed. Records under `people/` and `custom/` stay where they are, modified or not. The updater saves their exact staged content as a private recovery patch, unstages it for the merge, then restores that content to the index, preserving partially staged edits and staged deletions without changing working files. A failed restore or pending link commit retains the patch at the Git path printed by the command; inspect and finish or abort any merge before applying it with `git apply --cached --binary <patch>`, then remove it after successful recovery. A pending recovery patch blocks another update. Uncommitted changes to engine files stop an update, and so do records staged while an activation is at work (it is probably mid-commit).
- When a person has `resumes/source/`, change resumes there and rebuild rather than editing the generated files.
- Save consumer changes under [Local checkpoints in consumer work](#local-checkpoints-in-consumer-work).

## Working on the engine

A checkout set up with `./resumes setup --engine` (`git config --get factloom.role` prints `engine`, and `people/` holds no one) is for changing factloom itself, for everyone who uses it. CONTRIBUTING.md has the details.

- Change the engine's files directly. Never add files under `people/` or `custom/` here: the push guard refuses them, and manually dispatched CI checks those directories for unexpected tracked files. Examples and tests use the fictional person in `examples/demo`.
- Never copy a person's details into the engine; restate an inbox suggestion in general terms. The push guard checks pushes from here against the profiles of the private copies this checkout names (`git config factloom.privateCopy`, set with `./resumes setup --engine --private-copy <path>`).
- Validate the affected behavior as described in [CONTRIBUTING.md](CONTRIBUTING.md#validation); use the demo for engine examples and rendered-output checks.
- To see a change on a person's real resumes without touching their copy, run this checkout's tools against it: `RESUMES_ROOT=<their copy> ./resumes build-resumes --check` lists which of their generated resumes would change, and adding `--person <slug> --out <dir>` (without `--check`) renders them elsewhere. This checkout supplies the defaults; their `custom/` and personal overrides still apply.
- A person's copy picks the change up with `./resumes update` once it is on the engine's main branch.
