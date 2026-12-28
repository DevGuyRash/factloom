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
- `./resumes update` brings in the newest engine, and lists generated resumes that render differently afterwards so they can be rebuilt and reviewed. A copy of an agent prompt (`automation-prompt`, `batch-prompt`) under `people/` or `custom/` is used instead of the engine's, so an update never changes it: the check at the end of the update names one the engine's has overtaken, until the copy takes the change in or is deleted. Before deleting one, move what the person said in it to where every prompt reads it: their standing instruction (`person instruct`) or one browser's part (`worker set`). Then give any schedule that runs it the newly rendered prompt. Records under `people/` and `custom/` stay where they are, modified or not. The updater saves their exact staged content as a private recovery patch, unstages it for the merge, then restores that content to the index, preserving partially staged edits and staged deletions without changing working files. A failed restore or pending link commit retains the patch at the Git path printed by the command; inspect and finish or abort any merge before applying it with `git apply --cached --binary <patch>`, then remove it after successful recovery. A pending recovery patch blocks another update. Uncommitted changes to engine files stop an update, and so do records staged while an activation is at work (it is probably mid-commit).
- When a person has `resumes/source/`, change resumes there and rebuild rather than editing the generated files.
- Save consumer changes under [Local checkpoints in consumer work](#local-checkpoints-in-consumer-work).

## Working on the engine

A checkout set up with `./resumes setup --engine` (`git config --get factloom.role` prints `engine`, and `people/` holds no one) is for changing factloom itself, for everyone who uses it. CONTRIBUTING.md has the details.

- Change the engine's files directly. Never add files under `people/` or `custom/` here: the push guard refuses them, and manually dispatched CI checks those directories for unexpected tracked files. Examples and tests use the fictional person in `examples/demo`.
- Never copy a person's details into the engine; restate an inbox suggestion in general terms. The push guard checks pushes from here against the profiles of the private copies this checkout names (`git config factloom.privateCopy`, set with `./resumes setup --engine --private-copy <path>`).
- Validate the affected behavior as described in [CONTRIBUTING.md](../CONTRIBUTING.md#validation); use the demo for engine examples and rendered-output checks.
- To see a change on a person's real resumes without touching their copy, run this checkout's tools against it: `RESUMES_ROOT=<their copy> ./resumes build-resumes --check` lists which of their generated resumes would change, and adding `--person <slug> --out <dir>` (without `--check`) renders them elsewhere. This checkout supplies the defaults; their `custom/` and personal overrides still apply.
- A person's copy picks the change up with `./resumes update` once it is on the engine's main branch.
