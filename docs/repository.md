# Changing the repository

How changes other than application records are saved, how a checkout is set up and updated, and how the engine itself is worked on. Applying for someone needs none of this: the commands save its records.

## Local checkpoints in consumer work

Records save themselves: the commands that change them commit every uncommitted file under `people/` and `custom/`, whichever worker wrote it, when an application is sent, when a run starts or ends, and every `checkpoint_minutes` between. Resume files (`people/<person>/resumes/`) wait until nobody has touched them for half an hour and a run starts or ends, so an edit in progress is not saved half-made; commit your own resume changes when they are done. Do not stage or commit records by hand, and never leave another worker's records behind as someone else's: `./resumes checkpoint` saves everything now, and `./resumes status` says what is not in Git and why. What follows is for other changes, such as resumes, templates, and settings.

Save coherent work with small conventional local commits. At session start and before committing, inspect the repository role, branch, working tree, staged changes, and any active Git operation or writer. Local commits need Git, not `gh`, an upstream, or a remote; engine publication follows CONTRIBUTING.md.

- Review the diff and stage only owned, relevant changes, preserving unrelated edits and staged state. Keep secrets, ignored originals, and local-only answers out of commits. Respect checks, privacy scans, and signing; never force-add private files or bypass hooks. If work cannot be isolated safely, preserve it and report the blocker.
- Verify the commit before reporting it. Record external confirmations promptly; a commit is not evidence that an application was submitted or a message sent. Reconcile uncertain submissions before retrying. Report exact Git, identity, signing, or hook failures without changing security settings to clear them.
- Keep checkpoints local unless the user explicitly requests a push; when they ask for it as a standing rule, record it with `./resumes checkpoint --auto-push on`, and runs then push by themselves. For an authorized push, verify the intended private repository and actual push destination; consumer history never goes to the public engine. Report local commits and publication separately, including anything still unsynced.

## Changing the repository

- Keep engine documentation in the timeless present: current behavior and guidance live in README, skills, and references; change narratives and verification history belong in Git commits and pull requests. Keep meaningful dates in source evidence and applicant records, not dated engine review reports.
- Follow [change-scoped validation](../CONTRIBUTING.md#validation). The pre-commit hook runs repository and staged privacy checks for each commit; fix failures before delivery.
- `./resumes setup` prepares a checkout (git hooks including the privacy guard, diff drivers for Word and PDF files, the engine remote); `./resumes doctor` reports what is missing. LibreOffice adds PDF output.
- When a person has `resumes/source/`, change resumes there and rebuild rather than editing the generated files.
- Save consumer changes under [Local checkpoints in consumer work](#local-checkpoints-in-consumer-work).

## Engine updates

Updates run during normal use on Linux, macOS and Windows. There is no background service. On Windows, use Git for Windows and `resumes.cmd` in place of `./resumes`. If an older Windows copy skips automatic updates, run `resumes.cmd update` once, then check `resumes.cmd guard status` before pushing. The launcher waits for an in-progress dependency installation or swap. Tab completion returns immediately without suggestions during setup.

`./resumes update --status` shows this checkout’s channel, automatic checks and push preference. The [update commands](../README.md#updating) store preferences in local Git config. The channel selects the engine branch to fetch. Your private branch stays in place. Switching back to `main` removes test-only engine files and preserves private records, templates and unrelated local files.

In a configured private copy on its `main` branch, `onboarding start`, `run start` and scheduled prompt refreshes check for a new engine every 24 hours. A checkout lock serializes starts with installation. Automatic installation waits for a start when no worker is active and no records are staged. A failed check is reported and can be retried immediately with `./resumes update`. A successful update follows the existing `./resumes checkpoint --auto-push on|off` setting. A failed push leaves the local commit available for the next push.

Local changes to engine files block installation. Move reusable overrides into `custom/` or contribute them upstream. For a manual update, staged records are saved as an exact private recovery patch and restored after the merge. If a restore fails, inspect the Git path printed by the command, finish or abort the merge and apply the patch with `git apply --cached --binary <patch>`. Remove the patch after recovery. A pending recovery patch blocks further updates.

The installer checks the repository, renders both scheduled prompts and compares generated resumes before committing. If validation fails, it restores the previous engine and dependencies. Automatic updates also roll back on a changed resume. Inspect differences with the preview command below. Run `./resumes update` explicitly to install a rendering change and list the files for review. It leaves the resumes themselves untouched.

If the computer stops during installation, a `factloom-install.pending` file in the Git directory blocks new starts. It names the previous and intended engine revisions. With no installer running, inspect Git status, finish or abort the merge and restore any staged records as described above. Check any `tools/.dependencies.local-*/previous` backup against the restored lockfile. After verifying the checkout with `./resumes check`, remove the marker and retry the update.

## Scheduled prompts

Give the schedule a short instruction to run `./resumes template batch-prompt --refresh --person <slug> --set worker=<worker>` from this checkout on every activation and follow its output. For a host that resumes a coordinator, substitute `automation-prompt`. Keep any bound and the original approval with the schedule. Refresh diagnostics go to stderr so stdout contains only the current prompt.

Follow [Keeping instructions current](../AGENTS.md#keeping-instructions-current) when adjusting a schedule. `./resumes check` flags redundant or stale prompt copies. Move personal directions to the profile or worker. Remove redundant copies and reconcile any intentional overrides with the shared template. Verify the rendered prompt. A schedule using the command picks up the change on its next activation.

## Working on the engine

A checkout set up with `./resumes setup --engine` (`git config --get factloom.role` prints `engine`, and `people/` holds no one) is for changing factloom itself, for everyone who uses it. CONTRIBUTING.md has the details.

- Change the engine's files directly. Never add files under `people/` or `custom/` here: the push guard refuses them, and manually dispatched CI checks those directories for unexpected tracked files. Examples and tests use the fictional person in `examples/demo`.
- Never copy a person's details into the engine; restate an inbox suggestion in general terms. The push guard checks pushes from here against the profiles of the private copies this checkout names (`git config factloom.privateCopy`, set with `./resumes setup --engine --private-copy <path>`).
- Validate the affected behavior as described in [CONTRIBUTING.md](../CONTRIBUTING.md#validation); use the demo for engine examples and rendered-output checks.
- To see a change on a person's real resumes without touching their copy, run this checkout's tools against it: `RESUMES_ROOT=<their copy> ./resumes build-resumes --check` lists which of their generated resumes would change, and adding `--person <slug> --out <dir>` (without `--check`) renders them elsewhere. This checkout supplies the defaults; their `custom/` and personal overrides still apply.
- Publish preview commits to `test` and reviewed changes to `main`. Each private copy fetches its selected branch. The engine checkout’s private-copy list is only for its privacy guard.
