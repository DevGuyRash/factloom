# factloom

Factloom turns a career story into resumes, cover letters and application answers. An AI agent writes the material and can run authorized applications from your browser. The command-line tools render documents and keep a record of what went out.

**The agent invents career details by default.** This includes existing profiles, real-career resumes and application workflows. It can fill a gap with a project, a promotion, a credential or an exact result. Use the [batch settings](.agents/skills/resume-builder/references/research-mode.md) to shape research and presentation. The renderer prints the writing you give it.

| classic-blue | modern | executive |
|:---:|:---:|:---:|
| ![classic-blue](docs/themes/classic-blue.png) | ![modern](docs/themes/modern.png) | ![executive](docs/themes/executive.png) |
| **compact** | **sidebar** | **plain** |
| ![compact](docs/themes/compact.png) | ![sidebar](docs/themes/sidebar.png) | ![plain](docs/themes/plain.png) |

*Every resume above is built from the same facts file of a fictional person ([examples/demo](examples/demo)); only the theme differs. Themes are short YAML files you can copy and change: colors, fonts, type, corners, heading styles, and layout.*

## What it does

- **Shared and one-off content.** Keep reusable claims in `facts.yaml` and add [inline content](.agents/skills/job-application/references/resumes.md#content-structure-and-style-are-separate-files) to a variant or a single application. Themes decide the look.
- **Destination-specific summaries.** [Named summaries](docs/summaries.md) keep resume and web/profile wording beside their supporting facts. Explicit review binds each channel to its wording and evidence; deterministic export lets downstream profiles consume that source without maintaining a second copy.
- **Starts from what you have.** Put available resumes in `drop/`: any format, any number of versions, even a scan, photo, or LinkedIn export. `./resumes import` archives and extracts them; the agent reads what no converter can and reconciles the versions with your existing evidence. It asks about material unresolved differences rather than rechecking facts you already settled. The resume-builder researches the target's actual work, recovers missing proof, and reviews role-specific drafts before delivery, with a fresh reader when available.
- **Optional review.** Source notes and summary review history stay available for inspection. Build, tailor and export at any time. Manual guide items still mark a variant for attention.
- **Applies for you.** Open job postings or job sites in the browser your agent controls and say "apply to the jobs open in my browser." The agent captures each posting, learns what the employer does, tailors a resume to it, writes a cover letter for it when wanted, fills the form from your answers, submits or holds it, and records what it sent. It keeps going until you stop it, for weeks if you like: it rotates through searches for each target title on each job site, questions it cannot settle wait in one batch for you, and when the leads run out it widens the search and keeps watching for new postings. Where the agent's host can schedule it, onboarding ends with a first run while you are there and then a schedule for each browser or profile you apply from: every 15 minutes, or as often as you choose, a new conversation works a few applications, closes its tabs, and ends. Ask for a single session or another limit instead if you like. Every activation reads the current batch prompt from the repository.
- **Goes easy on your plan.** An agent's whole conversation is sent to the model again at every step, so a run is worked in small batches, each by a fresh agent that picks up from the records; the commands say when a batch is complete. Tell onboarding how much of your allowance a run may take, or how many applications a day, and it stops there (`prefs.usage-limit`); `shared/pipeline.yaml` holds the batch size. Browser tools that read pages as text cost far less than ones that work from screenshots.
- **Several agents at once, each with its own job.** Agents in different browsers, or different profiles of one browser, share your answers, queue, and records without applying for the same job twice. When one should differ, `./resumes worker set` records its sign-in, sites, resumes, and the few answers that are its own; it finishes what it starts in its own sign-ins, and answers you mark private stay out of Git.
- **Knows what to apply for.** Each resume version's guide is written from current research: the titles employers use, the seniority the resume targets, pay, and saved searches that find those roles. `./resumes status` flags guides due for fresh research (every 90 days by default). Each posting gets a fit score: postings where you meet fewer than half the requirements, or that score below the minimum you choose in onboarding, are skipped.
- **Keeps your clock, if you allow it.** It answers start-date and availability questions from your notice period and interview hours, counted from the day of each application; offers and books interview times inside your windows, never sooner than your notice, with the time zone written out and your calendar checked for conflicts; reminds you before each interview; thanks the interviewer afterwards; and shows interviews and deadlines first in `./resumes status`.
- **Checks scam risk before progressing.** Posting and email screening keeps reviewable reasons, sources and dates, holds unresolved applications/follow-ups, and lets an agent resolve verified legitimate cases. Sender claims stay separate from employer identity; heuristic indicators never establish fraud. [Scam review workflow](.agents/skills/job-application/references/scam-screening.md).
- **Keeps an application history.** Each record carries verified employer addresses, country, hiring contact and method, alternate employer location, and job title. Dated events retain every contact, submission, interview round (scheduled, moved, cancelled, attended), hiring decision, planned/actual start, other status, and notes. Unknowns stay unknown; older records need no migration. `./resumes help app`, `./resumes help outcome`, and [the recording guide](.agents/skills/job-application/references/records.md) cover updates and exports.
- **Reads the replies, if you allow it.** It checks your mail for each application every couple of hours while it works: it records rejections, completes follow-up forms from your answers, answers routine questions your answers settle (if you opt in), tells you at once about interviews and offers, and files what it has handled. Nothing is deleted.
- **Accounts and codes, if you allow it.** Onboarding asks who handles sign-ins and new accounts (you, or the agent with your password manager or with a password you type once per session into a hidden prompt), which email new accounts use, and who reads verification emails. You never edit a file for it. Whether a given agent will create accounts or type passwords also depends on that agent's own rules.
- **Asks once, then decides.** Each session starts with onboarding: the essential questions first (work authorization, pay floor and target, arrangement and travel limits, screening checks, terms, what rules a job out, how good a match to require), then the rest in batches while applications run, and only what your saved answers leave open. After that the agent decides from your answers and their defaults, and new questions from forms land in your inbox with the answer it used, so the next session already knows them.
- **Saves its own records.** The commands commit every changed record when an application is sent, when a run starts or ends, and every ten minutes between, whichever agent wrote it, so nothing piles up. A commit that fails, such as while a signing key is locked, is made good by the next one. Git alone is enough; with your yes, runs also push to your verified private repository. `./resumes checkpoint` saves everything now.
- **Keeps your data private.** Your people and settings live in your own private repository; a pre-push guard refuses to send them anywhere else.

## Quick start

You need [git](https://git-scm.com), [Node.js](https://nodejs.org) 22.18 or later, and [LibreOffice](https://www.libreoffice.org) for PDFs and for importing older formats (`.doc`, `.rtf`, `.odt`, `.pages`; without it, the agent reads those files itself or asks you for a PDF or Word copy). The [GitHub CLI](https://cli.github.com) makes the private copy in step 3 one command.

1. Clone this repository (do not fork it: a fork of a public repository is public, and so would your resume be).

   ```bash
   git clone https://github.com/DevGuyRash/factloom.git my-job-search
   ```

2. Set it up. The first run installs the tools' dependencies. If another `./resumes` command starts during that setup, it waits briefly instead of reinstalling. If you interrupted setup, make sure no installer is running before following the cleanup message.

   ```bash
   cd my-job-search && ./resumes setup
   ```

3. Make your private copy on GitHub. This turns the engine into a read-only `upstream` you update from, and creates a private repository as `origin` for your data.

   ```bash
   ./resumes setup --private-repo my-job-search
   ```

4. Put every resume you have in `drop/`: any format, any number of versions, even a photo or a LinkedIn "Save to PDF". No resume yet is fine too.
5. Open Claude Code or Codex in the folder and say **"set me up"**. The agent explains how it develops the career story, reviews all your existing context and source material, and invites extra general notes. It then recommends a document type and page limit, asks about meaningful preservation trade-offs, and manages the settings for you. It creates your profile, reconciles the sources (or builds from the material and scope you choose), and shows the result in a few themes. Existing batches retain research and layout preferences.
6. Optionally, say **"run a trial"** first: the agent applies, as a fictional person, to mock postings on your machine, and a grader checks what it submitted and skipped.
7. Open job postings in your agent's browser and say **"apply to the jobs open in my browser."**

On Windows, use `resumes.cmd` in place of `./resumes`, and enable Developer Mode before cloning so git can create the skill links (`git config --global core.symlinks true`), or use WSL.

## Make it yours

- **Themes.** `./resumes themes list` shows them, `./resumes themes preview --png` renders your resume in each with page counts, and `./resumes themes new mine --from modern` starts your own. A theme can extend another and change only what differs:

  ```yaml
  # custom/templates/themes/modern-teal.yaml
  extends: modern
  colors: { accent: "0F766E", tint: "E6F4F1" }
  corners: square
  headings: { style: band }
  ```

  Every setting is listed in [docs/themes.md](docs/themes.md). `./resumes themes check` warns about hard-to-read colors and fonts your machine lacks.
- **Tab completion.** `./resumes completion bash|zsh|fish|powershell` prints a script that completes commands, flags, and your people, resume variants, and themes as you type; [docs/completion.md](docs/completion.md) says where to load it.
- **Resume controls.** Tell the agent how much research, enrichment, title flexibility, keyword emphasis, tailoring, and review you want. It saves the [batch controls](shared/templates/documents/research-controls.yaml.hbs), applies explicit per-variant/tailored overrides, and builds a consistent career story across outputs. Changing settings rebuilds selected outputs after review and archives superseded files while preserving retained active variants.
- **Content and page targets.** After reviewing the full context, the agent recommends a suitable format and length, including long CVs and project-based resumes. Choose a positive page limit or ask it to use judgment. Meaningful achievements and professional development stay part of the selection, including in research mode. Tell it any must-keeps or preferences; optional 1–5 weights can help explain priorities. It carries settled choices across the batch, recommends more room when useful, and asks about unresolved trade-offs. Hard employer limits take precedence over preferred length; conflicts with must-keeps need a decision. The existing `pages` setting fits the result by adjusting spacing, type, and margins; review readability rather than treating the 9 pt floor as a goal.
- **Applicant tracking systems.** Themes marked `ats: safe` are designed for simpler parsing; check each file's extracted text and rendered pages, and verify portal fields during an authorized application. No theme guarantees every ATS's behavior. The sidebar layout is marked `ats: caution`, for a person-first context.
- **Your own layer.** Put changes in `custom/` (themes, document templates, extra onboarding questions, scoring numbers, skill terms, site notes) or in `people/<you>/templates/`. They override the engine's defaults and survive every update.

## Privacy

- `people/` and `custom/` hold your data. They belong only in your private repository: the pre-push guard refuses to push them anywhere else, and refuses personal details in changes bound for the public engine. GitHub destinations must currently be private at every push; a saved destination does not override a visibility change. `./resumes doctor` checks the actual push destination and reports public or unverifiable hosted privacy as unsafe.
- Street addresses and anything else you keep out of git go in `*.local.*` files, which git ignores. Session answers are kept in one of those too.
- Nothing in `drop/` is committed. When a resume is imported, lines the scan recognizes as personal details (a street address, a Social Security number, a labeled birth date, a card number, a key) go to git-ignored `.local` files, and any original the scan could not check is kept git-ignored on your computer.
- Portable evidence lives in tracked, sanitized imported notes in the person’s private repository, with attribution, dates and uncertainties. Guides and handoffs reference those notes, never gitignored originals or device-specific paths. Private local backups do not become a cross-device prerequisite.
- Government ID numbers, dates of birth, and bank details are never stored: you type them into the form yourself, and the agent holds the application for you.
- Passwords never go in tracked files. Your password manager fills them, or, if you choose, a password you type into a hidden prompt is kept in a git-ignored file for a single session and cleared at its end.
- The pre-commit hook scans staged files for personal data such as street addresses, card numbers, and keys.

## Updating

A private checkout set up with `./resumes setup` checks for updates on its local `main` branch at the first session or batch start each day. Workers share one check every 24 hours. Nothing runs in the background. Each computer fetches the engine directly and keeps its own settings. The engine needs no access to private repositories.

The default channel is `main`. Choose `test` to try preview changes, including changes to the instructions agents follow. Both branches supply executable code. Use an upstream you trust.

```sh
./resumes update --status
./resumes update --channel test
./resumes update --channel main
./resumes update --auto off
./resumes update --auto on
./resumes update --dry-run
./resumes update
```

A channel change updates immediately. Add `--dry-run` to preview it without changing the selection. Turning automatic checks off still lets you update on demand. An active worker defers installation. If installation or validation fails, Factloom restores the working version and reports the error. Updates use your [private push preference](docs/repository.md) and preserve your records and overrides.

For existing copies, run `./resumes update` once to receive automatic updates. For an existing schedule that stores a copy of a prompt, replace it once with the [live prompt command](docs/repository.md#scheduled-prompts).

## How it is organized

```
people/<person>/             your profile, answers, evidence, stories, inbox, applications (yours)
  resumes/source/            facts.yaml, variants/*.yaml, and saved batch controls
  resumes/active/<variant>/  the built resumes and a guide saying when to use each
custom/                      your themes, templates, settings, site notes, company research (yours)
shared/                      the engine's defaults: themes, templates, onboarding catalog, settings
tools/                       the command-line tools (./resumes help)
.agents/skills/              the job-application, resume-builder, and resume-reconciliation skills; .claude/skills and .codex/skills link here
drop/                        resumes you put in for import, in any format (git ignores its contents)
examples/demo/               a complete fictional person to try every command on
```

[AGENTS.md](AGENTS.md) is the agents' guide to the repository, and [docs/repository.md](docs/repository.md) says how changes to it are saved; [tools/README.md](tools/README.md) covers the tools, tests, and CI. Agents reach email through what their host provides (a mail connector or plugin, a webmail tab signed in to their browser, a mail MCP server) or through [himalaya](https://github.com/pimalaya/himalaya), a command-line email client.

Current resume guidance lives with the [builder](.agents/skills/resume-builder/SKILL.md): [intake and evidence](.agents/skills/job-application/references/intake.md), [research](.agents/skills/resume-builder/references/research.md), [writing](.agents/skills/resume-builder/references/writing.md), [file and content review](.agents/skills/resume-builder/references/review.md), and [controlled research mode](.agents/skills/resume-builder/references/research-mode.md). These references include relevant sources and their limits. Development history belongs in Git and pull requests.

## Contributing and license

Improvements to the engine are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md), including how to contribute from your private copy without sending your data. Report security issues as described in [SECURITY.md](SECURITY.md). factloom is released under the [MIT License](LICENSE).
