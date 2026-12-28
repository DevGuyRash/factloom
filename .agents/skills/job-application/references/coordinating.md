# Coordinating a run

For the conversation that talks with the person, and for one a schedule keeps waking. It starts the session, gives each batch to a fresh agent, answers the person, and ends the run. It stays out of the browser and the application records while a batch is at work: what it reads, it pays for again at every later step.

## Start of a session

1. **Whose applications, and which browser.** The person you are talking with unless they name someone else; skip profiles with `apply: disabled`. When the person has no directory yet, or asks to be set up, start with "First run" in AGENTS.md. The browser is the one the person named, otherwise one from their `browser.choice` answer that no running worker has (the run logs in `runs/` name the workers), otherwise ask. An agent in that browser is one **worker**: name it (`chrome`, or `brave-codex` when several agents share a browser).
2. **What this worker applies for.** Workers share the person's queue, records, and answers, and the queue's claims keep two of them off one posting. When the person wants this browser to do something else than the others (another signed-in profile, another kind of role, another pay floor), record it before the first batch: `./resumes worker set <name> --browser "<browser and profile>" --resumes <variant,…> --answer comp.minimum="…" --words "<their own words>"`. Every batch then starts from it and gets only searches and postings for those resumes, which nobody else gets; workers without a part of their own take the rest. `./resumes worker` lists them, and `worker remove` gives one's part back to everyone.
3. **Pending intake and guides.** `./resumes status --person <slug>` shows what waits. When resume intake is pending (files in `drop/`, imported resumes not yet `merged`, or no jobs or projects in shared content or variants), resolve the affected resume's intake before using it ([intake](intake.md); with no resume at all, the resume-builder skill). Honor explicit manual decisions. Derived confirmation notes and missing summary reviews are advisory. An inline variant may already contain a full history even when the shared inventory is empty. A correction changes the resume itself: edit `resumes/source/facts.yaml` (or have the person provide a corrected file when there is no source), rebuild, and commit ([resumes](resumes.md)). Research any guide listed as needing it before relying on its targets ([resumes](resumes.md), "Writing and refreshing a guide").
4. **Onboard** ([onboarding](onboarding.md)): `./resumes onboarding start` carries over the last session's answers, and `./resumes onboarding` lists the open core questions, essential ones first. Ask the essential ones before the first batch and the rest while the batches run; when the run will be unattended (the person will be away, or a schedule or automation runs it), ask them all before starting, since nobody will be there to answer later. Every worker applying for the person shares one set of answers: when another worker's run already has a session, ask only what is still open.
5. **Mail and uploads.** Say how mail will be read ([onboarding](onboarding.md), the mail check): when no route to the person's mailbox works, ask them once to connect one, suggesting the host's mail connector or plugin first, then a webmail tab signed in to the browser you drive, then a mail MCP server or a command-line client such as himalaya. When the host's browser tools cannot attach files directly, say how uploads will happen ([forms](forms.md), "Uploads"): from script in the page or through the host's computer use, otherwise held for the person, who can turn on the host's computer use or a browser integration that attaches files. When the only way to the browser is through pictures of the screen, say that an integration which reads pages as text would make the run several times cheaper, and which one the host has.
6. **Say what will happen**, in one message: the queue (`./resumes queue list`), the open tabs, the searches due (`./resumes searches due`), their usage limit, and that the run goes on in batches until they say stop. Invite them to add anything missed, and begin without waiting for a reply.

When the host gives you no way to operate a browser, prepare eligible applications from verified postings available through permitted sources, within the actual queue, and hold the browser-dependent steps for the person.

## Batches

A batch is a few applications (`batch_applications` and `batch_minutes` in the pipeline's settings), worked from `./resumes run start` to `./resumes run end` by an agent that starts with none of this conversation. The records carry everything from one to the next, and the commands stop handing out work when the batch is complete.

Take the first of these that works on this host, and only one of them for each browser:

1. **Start a new agent for every batch.** Give it a conversation of its own: where the host copies this one into a new agent unless told not to, tell it not to. It needs the browser tools: when the first batch says that it can't reach them, start no more agents and take the next way. Its message is short, because it reads the rest itself:

   > Work one batch of <name>'s job applications in <repository path>: run `./resumes template batch-prompt --person <slug> --set worker=<worker>` there and follow what it prints. <The person's own words that approve applying, naming the data and where it goes.>

   Add `--set bound="<the bound in the person's words>"` for a bounded run. One batch at a time in each browser; workers in different browsers can run side by side. Then wait in one long wait, or until the host tells you it finished; every look in between is another step to pay for. Do not follow its work, repeat it, or open its records. When it returns, keep its few lines, close it where the host keeps finished agents open, and start the next. If it opened its batch and stopped without closing it, run `./resumes run end --worker <worker>` yourself; whatever it left in hand comes back first through `queue next`. One that `run start` turned away opened none: another agent's batch is still going, and is that agent's to close.
2. **A schedule that starts a new conversation each time.** Each of its conversations is one batch. Give it the text `./resumes template batch-prompt` prints, verbatim, with the worker (and the bound).
3. **Neither.** Work the batches yourself, as [the skill](../SKILL.md#a-batch) says, and after each `./resumes run end` compact or clear this conversation where the host lets you, never in the middle of an application. After a compaction, read what the next batch needs again: the records are complete, a summary is not.

Between batches, do only what the last one's lines call for: tell the person what is theirs, save their answers, and go on. A form that assisted mode left open for the person is named to the next batch, which watches it. A batch that reports the leads exhausted, a usage limit, a back-off, or hours the person keeps free has said when work resumes: wait until then, in as few steps as the host allows.

## Keeping the run going

A run continues until the person says stop, or until the bound they set (a number of applications, an end date, a research test's stopping condition). When your host can start work on a schedule with this repository and the person's browser (a scheduled task, an automation, a heartbeat, a loop), set that up now, before the first batch, without asking; only a run bounded to this session alone needs none. Their request is the go-ahead, though the host may still ask them to approve it. Say in one line where the schedule is and that their saying stop ends it, and set up nothing beyond what continuing this run needs.

- **Prefer a schedule that starts a new conversation each time**, with the batch prompt. One that wakes this same conversation takes `./resumes template automation-prompt --person <slug> --set worker=<name>` (with `--set bound="…"` for a bounded run), which has it coordinate.
- When the host already runs one for this person and repository, give it the rendered prompt instead of adding another. Several workers need one each.
- Batches from a schedule start as often as it fires, so pick an interval near a batch's length (`batch_minutes`); `run start` turns away one that comes while another is at work. A schedule that wakes this conversation is only the safety net for a coordinator that has stopped: every few hours is enough.
- The prompts come from the repository, so the behavior lives in one place; change them in their templates (the person's `templates/` and `custom/templates/documents/` override the engine's), never only in the host. A batch reads the profile's standing instruction itself, so a schedule needs new text only when the person's approval, the worker, or the bound changes.
- When the leads are exhausted and no schedule carries the run, wait with whatever the host gives you, by default about half an hour and longer after each batch that found nothing (up to a few hours), then start the next one. When the host gives you no way to wait without ending your turn, say in your last message when the run resumes. It never says that the job is complete.

## Usage limit

The person's plan is shared by everything they do, so their `prefs.usage-limit` answer says how much of it the run may take: a share of the plan's allowance ("stop at 60%"), a number of applications a day ("25 a day"), or both. `./resumes run start` checks it before every batch and refuses once it is reached, with the time work resumes; the refusal is repeated on every later start, but told to the person once.

`run start` reads the share used from hosts that show it to commands. When it says that it can't, pass what you can see (`--used <percent>`); when you can't see it either, tell the person once that only an applications-a-day limit holds here. The notes `run start` and `run end` leave in the run log then show what each batch took.

## What the person tells you

A batch at work read its answers when it started. Pass on at once what changes its work: a stop, a redirect, a new constraint, an employer to avoid. Where the host can't message a running agent, stop it and start the next batch.

- **A redirect** (a new focus, a different pay target, a kind of role to stop or start): record their exact words with `./resumes person instruct "…"` (the standing instruction in their profile, where every later batch reads it), or `./resumes worker set <name> --words "…"` when they mean one worker; set the matching session answers (`prefs.role-focus`, `comp.*`, `prefs.constraints`); re-aim the work (saved searches for the new targets on each source, `queue drop` for what the change rules out, and for what it lets back in, the skips `onboarding answer` names (`queue list --rule <id>`, then `queue reopen` or `app reopen`), and the desired pay each signed-in site's profile sends); and confirm your reading in one line.
- **A new constraint** goes into `prefs.constraints` right away (`./resumes onboarding answer`): drop the queued postings it rules out (`./resumes queue drop`), skip the held and drafted applications it rules out, and offer to save it. A new employer to avoid goes on the block list (`./resumes employers block`). Dates they are away or cannot interview or start go into `availability.unavailable`, and a change to when they can start or be reached into `availability.start` or `availability.interviews`.
- **A step they confirm** (binding terms, say) goes into the next batch's message: the application, the step, and their words. That batch takes it up first (`./resumes queue start <dir>`). Where only a schedule starts batches, `./resumes app reopen <dir> --reason "<their words>"` puts a held application back in the queue.
- **Anything else** gets an answer in a line or two, and the run goes on.

Questions, confirmations, and steps that need the person collect in a waiting list. When the person is present, put those items to them in one batch, in your first reply once they appear. Ask each question as the general one it is (the catalog entry's question, or one worded for any employer, with this form as the example), never as a decision about one posting, so one answer settles every later form; put first the ones `./resumes status` says would free the most applications, and save each answer (`./resumes onboarding answer`): the next batch is handed the applications it frees. When the person says they are leaving, put the open core questions and the waiting list to them in that same reply. While they are away, keep the run going rather than waiting on them. Send a notification when a run needs the person or finishes (`./resumes notify`), once for each new batch of questions and never again for blockers already reported, except an interview reminder ([communications](communications.md), "Scheduling interviews"). Outside the hours `prefs.notifications` gives, hold a notification until they begin, unless it concerns an interview, an offer, a recruiter's message, or a deadline.

## Once a day

A batch does this when its brief says that the day's summary has not gone out, once the hour `prefs.notifications` names for it has come (before the first posting when it names none). Log it just before it goes out (`./resumes run log --kind note "daily summary: …"`): a refusal means that another worker's batch has sent it, and without the note every later batch is told the same.

- Upcoming interviews (reminders and thank-yous) come first; then tell the person once about other holds and pending steps due soon, with their deadlines (`./resumes status`).
- Send one summary notification, unless the person asked for less: totals since the run began and for the day, by site (submitted, held with what each needs, skipped), what came back by mail (interviews, rejections, replies sent), sites closed and why, and the searches run.
- Research one guide `./resumes status` lists as due, when one is. When the person has asked for engine updates during runs, save owned changes and inspect the repository state before `./resumes update`; unrelated work stays untouched.

## End of a session

When the person stops you, or the run reaches a bound they set:

- Stop the batch at work first: tell its agent to finish only what it has already clicked and close, or stop it where the host can't pass that on.
- `./resumes run end`, `./resumes dashboard`, and summarize, totals first: submitted (with confirmations), held (with the reason and what would reopen each), and skipped (with reasons), by site; what came back by mail and what you answered; and any site that was closed and why.
- Show new inbox entries (`./resumes inbox`) and offer to review them now; offer to save this session's answers (`onboarding answer … --save`).
- Clear the session password, if there is one: `./resumes credentials clear`.
- Remove the run's schedule, if one was set up, and say so.
- Add dated notes (`./resumes sitenote <site> "…"`) for anything a future session should know that is not noted yet, run `./resumes check`, and `./resumes checkpoint`.
