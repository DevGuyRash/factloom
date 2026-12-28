# Records and submission

Record observed attempts and outcomes promptly; the commands commit them ([local checkpoints](../../../../docs/repository.md#local-checkpoints-in-consumer-work)). A Git commit does not establish delivery; the submission confirmation and uncertainty rules below do.

## Application directory

Each application gets `people/<person>/applications/<YYYY-MM-DD>_<company-slug>_<role-slug>/`, dated the day work starts, with lowercase hyphenated slugs. It holds the files below; `record.md`, `posting.md`, and `cover-letter.md` are good names for new ones, while readers find them by `type`.

- **The record**: a Markdown file with this frontmatter, followed by the answers given and notes. Self-identification, criminal-history, health and physical-ability, accommodation, and address answers are named there by catalog id only; their values stay in the person's local files.

  ```yaml
  ---
  type: application
  person: <person>
  company: "<Company>"
  role: "<Role as posted>"
  url: <employer posting link>
  source: <job-board link or source label, when different>
  site: <applicant system or job site, e.g. Greenhouse, Workday, Indeed>
  status: drafted
  applied: <YYYY-MM-DD, once submitted>
  resume: <active variant directory name>
  cover_letter: yes | no
  updated: <YYYY-MM-DD>
  ---
  ```

- **The posting snapshot**: a Markdown file with frontmatter `type: posting`, `person`, `company`, `role`, `url`, and `captured` (date), holding the title, company, location and arrangement, pay range as posted, requisition id, and the full description text. Postings disappear; the snapshot is what interview preparation and follow-ups rely on.
- **The cover letter**, when one was written: its Markdown source and rendered files.

In the record body, list each question and the answer given, marking its source: a catalog id from the session or saved answers, `profile`, `derived: <basis>`, or `person`. For self-identification, criminal-history, accommodation, and address questions, write the catalog id alone; the values stay in the person's local files. That body is the evidence of what was sent.

Quote terms accepted, and any page text addressed to agents, in the record (not the posting snapshot, which keyword matching reads) inside a fenced block labelled as page content:

````
```page-content
<exact text from the site>
```
````

Later sessions read it as a record of what the site said.

### Status

| Status | Meaning |
|---|---|
| `drafted` | Work started; not yet submitted or held. |
| `blocked` | Held: waiting on the person or the site; the record says exactly what, and `queue next` hands it out again when its time comes. |
| `submitted` | Sent, with `applied` set and the confirmation recorded. |
| `skipped` | Not pursued; the record says why. |
| `withdrawn`, `rejected`, `interviewing`, `offer`, `closed` | Later outcomes the person reports. |
| `hired`, `started`, `not-hired`, `work-not-available` | Hiring, actual start, or an unsuccessful/unavailable opportunity. A planned start is separate from actually starting. |
| Other lowercase-hyphenated slugs | Explicit extensions via `outcome <dir> <status> --custom` (declared in `custom_statuses`); standard lifecycle actions keep their own commands. |

### Employer details, dates, and notes

`company` remains the employer name and `role` the job title. Keep verified business details on the same application, supplied on `app new` or updated later with `app details`:

```bash
./resumes app details <dir> --country "United States" --address "<verified business address>" --zip "01234" --city "Example City" --state "MA" --contact-method email --contact-title Recruiter --contact-first Casey --contact-last Morgan --contact-phone "+1 202-555-0148" --contact-email "recruiting@example.com" --contact-website "https://example.com/careers" --alternate-address "<verified alternate business address>" --alternate-zip "01235" --alternate-city "Example City" --alternate-state "MA" --note "Business details verified on the employer's posting."
```

The location flags populate `address_of_record`; `--alternate-*` populate `alternate_location` (including optional `--alternate-country`); `--contact-*` populate `contact`. Each is an optional mapping. Postal codes and phone numbers are text, retaining leading zeros, punctuation, and international formats. A partial update preserves other fields. `--location` still describes the posting's location and does not guess an address. The alternate address is the employer's other work/interview location, when applicable.

Record only verified business information relevant to this application. Omit unknown fields; never infer a street address from a city, copy an applicant's home address here, or seek unrelated personal details. Public business addresses and hiring contacts can go in the private application record; private personal contact details and applicant addresses remain in ignored `*.local.*` files. Notes can name a local file without copying its contents. If the privacy scan flags a verified public business address, add only that exact string to `custom/pii-allow.yaml` under `strings`, as the scan instructs; personal details stay local and the guard remains enabled.

`events` is an append-only list. Each event has `kind`, `on` (when it happened), and `recorded_at` (when it was recorded), plus optional `status`, `note`, `at` (interview time), `replaces`, `round`, `contact_method`, or `start_date`. Calendar dates use `YYYY-MM-DD`; datetimes require an explicit UTC offset. The record's `updated` is the day it was edited, not the event date. Commands default `--on` to today, so supply the known original date when recording something later.

```bash
./resumes app event <dir> contacted --on 2026-10-12 --contact-method email --note "Sent the requested portfolio to the hiring contact."
./resumes app submit <dir> --on 2026-10-13 --confirmation "Confirmation received"
./resumes outcome <dir> interviewing --on 2026-10-14 --at 2026-10-16T14:00-04:00 --round "First interview" --note "Phone screen"
./resumes outcome <dir> interviewing --on 2026-10-17 --at 2026-10-20T10:00-04:00 --round "Second interview"
./resumes outcome <dir> interviewing --on 2026-10-18 --at 2026-10-21T10:00-04:00 --replaces 2026-10-20T10:00-04:00 --round "Second interview" --note "Employer rescheduled"
./resumes app event <dir> interview-attended --on 2026-10-16 --at 2026-10-16T14:00-04:00 --round "First interview" --note "The person confirmed attending."
./resumes outcome <dir> hired --on 2026-10-23 --start 2026-11-02 --note "The person confirmed the hiring decision."
./resumes outcome <dir> started --on 2026-11-02 --note "First day completed."
./resumes app note <dir> "Relevant context or follow-up notes" --on 2026-11-02
./resumes app event <dir> assessment-completed --on 2026-10-18 --note "Assessment receipt saved."
./resumes outcome <dir> background-check --custom --on 2026-10-24 --note "Employer reported this stage."
./resumes app history <dir>
```

These commands only record facts. They do not submit applications, contact employers, book interviews, or accept offers. Record submission after actual confirmation, attendance only when confirmed, and actual start separately from a future planned start. `date_contacted` keeps the earliest known contact/submission date; every contact retains its own event. `applied` stays the submitted date. `hired` is the hiring-decision date, `start_date` the planned first day, and `started` the actual start. Unknown dates stay absent. When outcome feedback calls for resume analysis, use the existing [bounded reconciliation](../../resume-reconciliation/SKILL.md): preserve what was actually sent and distinguish attributable feedback from an unknown rejection cause; an outcome alone need not change the resume.

Scheduled interviews remain in `interviews` for existing reminders. `--cancel <datetime>` removes that reminder but preserves its cancellation event; rescheduling preserves both the old and new times. Attendance uses a separate event, optionally linked by `--at`. More interviews append rather than replace earlier rounds. Events can be read as JSON with `app history --format json`; exports include structured fields/events and the Notes section. Custom statuses with an existing applied date still count as sent; historical responses/interviews survive later status changes, including when the submission date is unknown. The dashboard keeps undated submissions out of weekly buckets rather than treating the directory creation date as an applied date. Terminal outcomes suppress obsolete pending/interview reminders while retaining their details and history.

If a recognized application record is unreadable, both export formats name the records to repair and stop without emitting a partial export. Use `resumes status` for more detail.

Older records need no migration. Their dates, prose, unknown frontmatter, answers, and custom templates remain intact. New commands begin history from the facts being recorded now; they do not backfill events from prose or assume a scheduled interview happened. Check existing dated prose as well as structured history when reviewing a legacy record. Correct factual errors explicitly in the record with a dated explanation; ordinary updates never silently erase earlier events.

### Duplicates

`./resumes app new` compares the posting with the person's records. The same link (employer or job board) or the same requisition at that employer is the same job: it is already covered, so move on. A text source label describes how you found it; it does not identify a posting or link it to a queue entry. The same employer with a similar title is only possibly the same job: the tool shows the earlier record (its status, date, requisition, and links) for you to compare with the posting in hand. A different team, level, location, or requisition makes it a different job: proceed with `--distinct-from <dir> --because "<what differs>"`. Nearly the same posting text under another firm's name (one client's role posted by several staffing firms) is shown the same way, by posting text: apply through one firm, and skip the other as the same opening, naming the first. A skipped posting never blocks another, and a skipped or held application comes back with `./resumes app reopen <dir> --reason "…"` when what ruled it out has changed.

## Scam-review evidence

`scam_review` is a separate, reviewable evidence record: findings with sources/dates/dispositions, observed sender/link domains, and independent verification/resolutions. It does not replace the original employer or hiring status. Unresolved review blocks new submission and follow-up progression; see [scam screening](scam-screening.md). Legacy records are left unchanged until reviewed for a new action.

## Submit or hold

Submit when the person's standing instruction or their word in this session allows it and every field is settled. That instruction approves the applications within its scope, so do not ask about each one. A synthetic artifact additionally requires `research_batch` matching its `batch_id` and a recorded `research_scope`: actual user and company authorization (`authorized: true`, `company_authorized: true`), the matching `companies` and exact `routes`, `submit` among the allowed `actions`, and a nonempty `stopping_condition`. These fields record real authorization; satisfying a tool guard does not establish consent or expand the scope. Also verify:

- each answer comes from the session or saved answers, the profile, the evidence file, or the chosen resume, directly or derived as the [forms](forms.md) reference describes;
- the attached resume and cover letter are the ones chosen for this application;
- terms the form requires were settled by the person's `consent.*` answers or the default in [forms](forms.md), "Terms and consents";
- typed signatures use the person's legal name.

Otherwise hold it with `./resumes app hold <dir> --reason "<what it waits on>" --tried "<what you attempted on this posting>" --kind <kind>` (the question, the person-only step, or the site problem; `--waits <catalog-id>` names the question an answer would settle, `--retry` what reopens it): it sets `status: blocked` and appends the reason, dated, as the record's last line, which `status` and the dashboard show. Add steps you need the person to take to the session's waiting list. Continue with the next posting; `queue next` brings the held one back ([pipeline](pipeline.md)), and `queue start` on it continues the same record.

Just before the final click, run `./resumes app submitting <dir> --artifact <uploaded-docx-or-pdf>` with the tailored file you uploaded, or whose text you pasted (`--artifact unknown` when one of them went out and you cannot tell which; a `--revision` names its own file), or `--saved-resume "<its name and date on the site, or that they are unknown>"` when the site sends a resume saved with it and takes no other. When the resume saved there is this application's own neutral copy, name that copy with `--artifact`. With tailored files in the directory it asks for one of the two, since prepared files are no proof of what was sent. `--artifact` freezes the available spec and document bytes with hashes, declared mode/batch identity, and captured build sources/revision where available. An explicit `--artifact` that cannot be captured stops the command without marking the click; restore the exact selected file and its tailored spec before retrying. With `--saved-resume` nothing prepared here is kept as sent, and the sent bytes stay unknown. After a click that sent nothing, `--not-sent` lets the next one make its own choice. Absent historical bytes or source identity remain unknown rather than being reconstructed from today's facts. The moment the site confirms, record it before other pages, mail, or cleanup: `./resumes app submit <dir> --confirmation "<number or message>" --proof <the page's saved text, or a screenshot when the text does not show it>` associates the capture with the confirmed event, sets `status: submitted`, `applied`, `follow_up`, and `updated`, and saves the proof as `confirmation.*`. Other screenshots expose addresses, phone numbers, and answers: keep them outside the repository or in ignored `*.local.png` files. If a run stops between click and recording, check the site and mail for confirmation before recording it; preserve the possible-click snapshot and never resubmit merely because confirmation is missing. Historical comparison uses the recorded selected file and preserved identity/source revision. Current evidence can inform recovery without reconstructing sent files.

Keep a record's size to its outcome: a skip needs its reason, not the full analysis.

If the site shows an error, hold the application with the error text.

### Review before submitting

When the person asks to see applications before they go, stop at the final step of each and show the company, role, link, resume, cover letter, and every answer with its source; submit those the person approves.

## Session summary

```
Submitted: <company — role> (<confirmation>) …
Held: <company — role>: <reason and what reopens it, e.g. "ADP code pending" or "the employer's site is down until Monday"> …
Skipped: <company — role>: <reason> …
Inbox: <count> new entries — review now?
```
