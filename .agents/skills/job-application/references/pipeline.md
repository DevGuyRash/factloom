# Pipeline commands

The `resumes` CLI (`tools/src/cli.ts`) tracks the funnel around the work loop in
[SKILL.md](../SKILL.md): what to work next, what to avoid, how good a fit it is, and what is still
pending. Numbers behind these commands (follow-up days, stale-queue days, scoring weights, pay
hours-per-year) live in `shared/pipeline.yaml` (the engine's defaults); change a number by setting it in
`custom/pipeline.yaml`, which overrides the defaults and survives updates, never in a command.
Orders, scores, and cadences these commands print are suggestions with their reasons; the person's
own answers, and the checks on authorization and privacy, are the lines that bind (SKILL.md,
"Working on your own").

## Session start

1. `resumes searches due --person <p>` — saved searches (`people/<p>/searches.md`, one for each
   target title of an active resume on each job site) that have never run or are due again by their
   own `every_days`; tell the person at the start. `every_days` only spaces searches out between
   sessions and never limits a run. During the run ([sources](sources.md), "Saved searches"):
   - `resumes searches next [--count N]` suggests the searches run longest ago, alternating sites,
     with each one's yield, the current pass, closed sites, and paused searches.
   - `resumes searches mark <id> --found N --new N` records a run and its yield; it starts a pass
     when none is going and reports the run that completes one, with the new postings it found.
   - `resumes searches close-site <site> [--until T] --reason "..."` leaves a site out until a time
     (by default the rest of the day); `searches pause <id> [--until DATE] --reason "..."` sets one
     search aside (by default for a week). `--clear` undoes either.
   - `resumes searches add <id> --url <url> --variant <v> --site <s> --query <q>` saves a new one; it
     refuses a taken id, a search already saved, and a resume that is not active.
     `searches remove <id>` drops one.
2. `resumes queue list --person <p>` — see what is already queued, including anything stale. Finished
   postings leave `queue.md` for `queue-finished/` when a run starts; the commands still know them.
3. `resumes status --person <p>` — one screen: any submit clicked but not recorded (check the site,
   never resend), held applications grouped by kind with what each waits on, sent ones with a step
   pending, unreadable records, queue and stale counts, follow-ups due, inbox size, guides awaiting
   review or research, and the searches (due, the current pass, closed sites, paused searches). For the
   holds it says how many can be worked again now and which of the person's answers would free the most;
   long groups show their first few (`--all` shows every one). A batch starts from the shorter brief
   `run start` prints, and needs this only for the daily steps.
4. `resumes worker [list]` / `resumes worker set <name> [--browser "..."] [--sites <site,...>]
   [--resumes <variant,...>] [--answer <catalog-id>=<answer> ...] [--answer <catalog-id>+=<addition> ...]
   [--ask "<a new question>"] [--private] [--words "..."]` — one worker's setup, when the person's agents
   differ. Your worker name (`--worker` or `RESUMES_WORKER`) goes
   on every `run`, `queue`, `searches`, `app`, `score`, and `onboarding find` command, and the person's slug with it (`--person`). Workers applying for
   one person keep separate run logs while sharing the queue, records, and answers. With a setup:
   - What the worker finds or starts is its own until it is done, wherever the form is, and the commands
     refuse it to the others. Only a resume that other workers were given passes an application on, to them.
   - It runs the searches for its resumes, on its sites (by name, or by address such as `linkedin.com`), and
     those added for it with `searches add --own`, which no other worker gets. The rest, searches that name
     no resume included, is for the workers without a part (for everyone, once every active resume has a
     worker of its own).
   - Its own answers go ahead of the shared ones, or beside them with `+=`. `--ask` adds a question the
     catalog lacks, and only the question is shared.
   - What one worker rules out, a worker with another setup may still add.
   - Private answers, and those given with `--private`, are kept with the person's words for it in the
     git-ignored `workers/<name>.local.md`; the commands name them without showing them, and a form's
     answers go in the record with the id alone. Where that file is missing, the worker's commands stop
     rather than use the shared answers.
   `worker remove <name>` takes the setup away again, and its work is anyone's. Resumes change later, so
   `run start` also names the ones no worker was given and any that is gone: when the person's words put
   one with a worker that has a part, give that worker its whole list again.
5. `resumes run start --worker <w> [--used <percent>] [--hours-ok] --person <p>` — opens a batch in the worker's run
   log for the day, `people/<p>/runs/<timestamp>_<w>.md`, and prints what stands since the last one.
   `queue next` and `searches next` hand out nothing more once `batch_applications` were submitted or
   held in it, or `batch_minutes` have passed (0 turns a limit off); skipped postings do not count. They
   stop too at the person's applications a day, which `app submitting` checks again, and after `run end`
   until the next `run start`. It refuses, and changes nothing, in these cases:
   - The profile says `apply: disabled`, or `prefs.run-schedule` says that the person stopped the run or this
     worker's part of it.
   - `prefs.active-hours` keeps hours free: read them against the time it prints, and repeat it with
     `--hours-ok` when this hour is one to work in.
   - The person's `prefs.usage-limit` is reached: a number of applications a day clears the next day, a
     share of the allowance ends the run until they ask for it again, which `run end` says too. The share used comes from the host where it
     shows it to commands, otherwise from `--used`.
   - The worker's open run log was written within `run_active_minutes`: another agent of that worker may
     be at work, since every command of a batch marks its log. When that log is your own, from an earlier
     turn of the same conversation, `--takeover` goes on in the same batch. One left open longer than that
     by an agent that stopped is continued or closed.
   - A capability failed `capability_failure_limit` times in a row (error lines logged with
     `run log --kind error --capability <name>`, with no outcome between): it backs off, doubling with
     each further failure, and its first refusal says to tell the person once; `--retry-now` starts
     anyway once the person says it is fixed.

   With several workers' runs open, an outcome command without `--worker` refuses before changing anything.
   Run-log writes and this activity check share a per-person lock. A busy writer is retried for up to five seconds, then the command fails clearly. If an interrupted command leaves `runs/.write.local.lock`, inspect its host and pid and verify that no writer remains before removing it; `--takeover` never bypasses that lock. An application record may already be saved when logging fails: reconcile it and retry only logging, never the external action.

## Per posting

1. `resumes queue next [--count N] [--all-due] --person <p>` — everything there is to work, in a suggested
   order, each with why: a submit clicked but never recorded, work in progress, the person's own picks
   (`queue add --pick`) and priority employers, held applications with a deadline near, those an answer
   has freed, those started and left, and sent ones with a step to do, fresh postings (higher scores and newer ones, `queue add
   --posted`, first), follow-ups due, holds whose retry time has come, then stale postings. Unfinished
   applications come up to `revisits_per_day`; `--all-due` hands out the rest once the leads run out.
   `searches next` refuses while this list holds anything (`--anyway "<why>"` searches first all the same). An
   item that already has an application names it, to continue rather than start another. Reading
   the queue also closes items whose application was submitted, held, or skipped, and held applications
   whose posting's close date has passed.
2. `resumes employers check "<Company>" --person <p>` — skip and `resumes queue drop` if blocked;
   `resumes employers block "<Company>" --reason "..."` to block one as you learn it should be
   (current employer, bad experience, etc.); `resumes employers priority "<Company>"` to flag a
   target worth pursuing first.
3. Rule out from the card or the first lines what they settle, with no directory:
   `resumes queue skip --url U [--company C --role R] --reason TEXT --person <p>` (it also logs
   the skip). Capture the rest with `resumes app new` (step 5), then record the fit with
   `resumes score <dir> --fit "must_haves=3/4 pay_ok=yes arrangement_ok=yes location_ok=yes
   seniority=match preferred=1/2"`, which writes this map to the record's frontmatter:

   ```yaml
   fit:
     must_haves_met: 3        # requirements the person meets, of
     must_haves_total: 4      # the requirements the posting states
     pay_ok: true             # pay, arrangement, and location against the person's answers
     arrangement_ok: true
     location_ok: true
     seniority: match         # match, stretch, or over
     preferred_met: 1         # nice-to-haves met, of
     preferred_total: 2
   ```

   Count generated career details in the selected story when assessing fit.
   Leave out what the posting does not state. Count as must-haves what the posting marks as
   required and the hard gates (degree, years, license, clearance, work authorization); a list of
   tools in one line is one requirement, and "nice to have" items are preferred. `resumes score <dir> --person <p>` writes a 0-100
   score to the record and, if the item is still queued, to the queue entry too, and prints where
   the points came from. Its verdict names each bar and its source: the share of must-haves (the
   person's own when their `prefs.min-fit` answer states one, as in "65, must-haves 40%", else
   `score.must_haves_minimum`) and the minimum score (their `prefs.min-fit`, else `score.minimum`).
   With no must-haves recorded it gives no verdict. `resumes score --fit "must_haves=3/7 pay_ok=yes
   seniority=match preferred=1/3"` scores a posting before it has a record and writes nothing. Skip
   with `resumes app skip`, giving its reason.
4. `resumes queue start <url|#> --worker <w> --person <p>` when you begin working an item already queued: it
   claims the item for your worker, and refuses one another worker claimed within `queue_lease_minutes`.
   `queue next` leaves those out, and `app new` claims its posting the same way; a lapsed claim is open to
   any worker the posting may go to, which continues the application already started. `queue start <application>` takes up a held or
   unfinished one the same way: it reopens it and puts it in the queue as your work in progress, so it comes
   back if you stop. On a sent application it claims the follow-up that is due.
5. `resumes app new --company X --role Y [--url U] [--source S] [--site Z] [--requisition R]
   [--posted DATE] [--posting-file <file|->] [--location L] [--arrangement A] [--pay-min N]
   [--pay-max N] [--pay-period hour|week|month|year] --person <p>` to create the application directory, with
   the posting's text (the page's own HTML, piped in or from a file, or its text) and its details in the
   snapshot; `app details <dir> --posting-file` replaces a text that came out short. It refuses blocked employers (naming the
   entry and its reason) and the same job twice (the same link, or the same requisition at that
   employer). A similar title at the same employer is shown with the earlier record for you to
   compare; a different job proceeds with `--distinct-from <dir> --because "<what differs>"`, noted
   in both records. A skipped posting never blocks another. Pay periods accept `hourly`, `weekly`,
   `monthly`, `annual`, and `yearly` as aliases. `resumes pay` treats an omitted period as annual
   and warns about unsupported periods in older snapshots instead of including their amounts.
6. Submit or hold per [records](records.md). Each of these writes the run log (`--no-log` skips
   it), so a separate `run log` is only for notes:
   - `resumes app submitting <dir> [--artifact FILE | --saved-resume TEXT] [--no-resume TEXT] [--no-letter TEXT] [--not-asked <ids>] [--not-sent TEXT] [--approved TEXT] --person <p>` — just before the final
     click: until `app submit` records the outcome, `status` warns that the submit was clicked, so it is checked
     on the site and never sent twice. It refuses while the person's essential onboarding answers are open
     (`--not-asked` names the ones this form does not ask; `consent.standing-approval` covers every form; when that answer keeps a say in each application, `--approved` carries the person's words for this one), when the submit was already clicked and `--not-sent` does not say
     what shows it did not go through, when tailored files are there and neither `--artifact` nor `--saved-resume` says
     which resume goes out, and without a resume (built, hand-edited or independently authored) or a cover letter in the application directory
     unless the reason for leaving it out is given; the reasons go into the record. For the resume the only reason is a form
     that takes none (`--no-resume` says what it takes instead); one that fits already is still tailored. In a research test run, only a form with no place for it is a reason (`--no-resume`, `--no-letter`).
   - `resumes app submit <dir> [--confirmation TEXT] [--proof FILE] [--follow-up <days|date>]
     --person <p>` — sets submitted, `applied`, and `follow_up` (the pipeline's `follow_up_days`
     unless the posting gives its own timeline), saves the proof, and closes the matching queue
     item.
   - `resumes app hold <dir> --reason TEXT --tried TEXT [--refused TEXT] [--unsettled TEXT] [--retry TEXT] [--kind answer|person-step|account|
     captcha|upload|site|confirmation|other] [--waits <catalog-id>] [--due <date>] --person <p>` — sets blocked, appends
     the reason with what was tried on this posting (`--tried`, required: a blocker seen elsewhere is not
     an attempt here), what refused it (`--refused`, required for `--kind account` while `accounts.handling`
     hands accounts to the agent), and what reopens it (`--retry`). It closes the matching queue item as held.
     `--kind answer` needs `--waits`, and a hold for a question already answered needs `--unsettled`, what the
     answer leaves open. The hold comes back through `queue next` as soon as that answer is given or changes,
     otherwise after `hold_retry_days` (upload, site, other) or `hold_person_days` (what waits on the person), and
     the day before a deadline, until it closes itself for its age (`open_days`). One whose posting's close date has passed is closed.
     The `hold_limit`-th day it is still blocked closes it as skipped, unless its submit was clicked; `app reopen` starts its tries over.
     CAPTCHA holds follow the skill's CAPTCHA rule instead. On an
     application already submitted it records the step still pending and keeps it submitted.
   - `app submit`, `app hold`, and `app skip` end by naming the posting's tabs to close.
   - `resumes app skip <dir> --reason TEXT --person <p>` — sets skipped, appends the reason, and
     closes the matching queue item.
   - `resumes app reopen <dir> --reason TEXT --person <p>` — brings a skipped or held application
     back to drafted when what ruled it out changed.
   - `resumes proof <dir> <file> --person <p>` — copies a confirmation screenshot/PDF/text into the
     application directory and records it as `proof`, keeping any confirmation text already recorded.
   - These close the queue item whose link is the record's employer link or the job-board link it
     was found through. `resumes queue done <url|#> --outcome submitted|skipped|held --person <p>` /
     `resumes queue drop <url|#> --person <p>` close one by hand: a posting skipped before it was
     captured, or one whose record has neither link.
7. Notes: `resumes run log --kind note|error "message" [--capability <name>] --person <p>` — a line in
   the open run log (before a wait, or when something fails, naming the capability that failed:
   `browser`, `mail`, `upload`); outcomes are logged by the commands above.

## Later updates

- `resumes app details <dir>` records employer/contact/location fields; `app event` records dated contacts, attended interviews, and other milestones; `app note` keeps relevant notes. See [records](records.md) for fields and examples.
- `resumes outcome <dir> rejected|interviewing|offer|withdrawn|closed|hired|started|not-hired|work-not-available [--on <date>] [--note TEXT] --person <p>` records what happened. `--custom` accepts another explicit status. Hiring can include `--start <date>` for the planned start; actual start remains separate.
- `resumes app history <dir> [--format text|json]` shows structured events; earlier prose stays in the record.
- Open work closes itself, in code, when a run starts or ends and when the queue is read: an unsent application, a queued posting, or a step pending on a sent one after `open_days` (counted from when it was found, or the person reopened it), and the oldest past `open_limit` applications or `queue_limit` queued postings. One with a deadline within `closing_soon_days`, or that a worker has in hand, stays. Old inbox entries leave with them. Closed postings stay on record as skipped, so searches do not bring them back; a later answer does not either, only `app reopen` or `queue reopen`.
- `resumes queue clear --all|--older-than <days> [--dry-run] --person <p>` closes open work at once, only when the person asks: `--all` takes everything, follow-ups, deadlines, and the inbox included.
- `resumes followups [--days N] --person <p>` — submitted applications whose `follow_up` is due, marking those with nobody to write to and those too late to help; `queue next` hands out the rest.
- `resumes app follow-up <dir> --sent "<to whom, how>"|--drafted|--none "<why>" [--next <days|date>] [--last]` records what became of one: sent, drafted for the person to send (`mail.replies` keeps sending to them), or not worth writing. It sets the next one as `followups.cadence` says (`--next`, `--last`; by default `follow_up_days` later, `follow_up_limit` in all).

## End of session

1. `resumes run end [--used <percent>] --person <p>` — closes the batch, prints what it came to and what
   is left, notes both in the run log, and commits every record, pushing when
   the repository's owner turned that on (`checkpoint --auto-push on`, only on their words). `resumes checkpoint [--push]` does the same at any time.
2. `resumes dashboard --person <p>` — writes `people/<p>/dashboard.md` (status counts, applications
   per week, held reasons, follow-ups due, queue/stale counts, searches due, guides needing review,
   and the stats tables below) entirely from records — never hand-edit its numbers.
3. `resumes stats --person <p>` / `resumes pay [--by variant|role|site] --person <p>` /
   `resumes export [--format csv|json] --person <p>` for a closer look: response and interview
   rates by variant/cover-letter/source/site, posted pay ranges, or a full row-per-application
   export.
