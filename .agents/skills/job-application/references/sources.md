# Finding postings

## Open tabs

Classify each tab the person opened: a job posting, an application form, a search-results or listing page, a job source's home page, or a sign-in wall. Postings and forms are worked directly; listing pages and sources are worked as below; sign-in walls go on the waiting list.

## Job sources

The person's profile lists job sources (search engines, job boards, saved searches), and the person may name more in the session.

1. Build each search from the profile's search focus and the session's answers: role titles, work arrangement and location, pay floor, employment type, the person's constraints (`prefs.constraints`), and a recent posting window. Use the source's own filters where it has them, put exclusions in the query where the site takes them (kinds of work the person avoids, blocked employers), and save the filtered results link as the search (`./resumes searches add`). Quote multi-word titles where the site's query would otherwise match the words apart. When a site offers its own structured tools for searching, prefer them over reading pages, list them again after each navigation, and keep reading the page as the fallback.
2. Work through results in order. Read every result card on a page in one pass (a script over the page where your tools allow, rather than opening cards one at a time), and rule out from the card what it already settles (pay, location, arrangement, schedule, a blocked employer, required clearance, or any other constraint) with `./resumes queue skip`. A card can rule a posting out but never in: board labels for employment type, arrangement, and pay are often wrong, and pay a board marks as estimated is its own guess, so the employer's own page decides employment type, travel, location, arrangement, and pay. Lists that load more cards as you scroll are done only when scrolling adds nothing new.
3. Open the employer's own posting ([Where to apply](forms.md#where-to-apply)). The employer's page also says whether the posting is still open: a board can keep showing one that closed, which is skipped at once (`./resumes queue skip`).
4. Where a source can mark a posting as applied or hidden, mark it after submitting or skipping, so the source stays deduplicated for future sessions.
5. When a site's apply route itself fails, not just one posting (a one-click flow that can only send a resume it cannot replace, or a profile field it sends that cannot be corrected), note it (`./resumes sitenote`) and stop capturing that site's postings that offer only that route: skip them at the card, until the route is fixed.
6. Save a search that finds postings for a target title (`./resumes searches add`), so later passes run it again. A search is done for this pass when its newest results hold nothing new; move to the next.
7. A saved search's query, filters, and notes can lag behind the person's answers (an employment type they now accept, a new pay floor). When they disagree, search by the answers and correct the saved search.

Site notes record how each source and applicant system behaves: `shared/site-notes.md` ships with the engine, and `custom/site-notes.md` (`type: site-notes`) holds this repository's own. `./resumes sitenote <site>` shows one site's notes from both; read them when you reach the site, never the files whole. Add what you learn, dated, with `./resumes sitenote <site> "…"`.

## Saved searches

The saved searches are a rotation that carries the search from batch to batch and keeps a long run supplied:

1. **Cover every target.** Each active resume's guide names its target titles ("Target roles" and `use_for`). Keep a saved search for each of those titles on each job site the person uses, sorted newest first; one search can cover several titles where the site's query takes them together (OR, or a list), which keeps the number of searches, and the load on each site, down. Add missing ones with `./resumes searches add`, remove ones for resumes no longer active (`searches remove`), and correct any that disagree with the person's answers.
2. **Take the next one.** `./resumes searches next` suggests the searches run longest ago, whether or not they are due, with each one's yield so far (`--count 5` shows more); take another when you have a reason, such as a search that keeps finding new postings, or a site's morning batch. Each search picks up what was posted since its last run, and the suggested order alternates sites rather than running one site's searches back to back.
3. **Set aside what is not working.** A page that says it is checking your browser ("Just a moment…") is not a block: bring its tab to the front, give it half a minute, and reload once. A site that still stops you (a rate limit, a block page, a challenge on every page, a warning about automated activity, a lapsed sign-in) is closed for the rest of the day, or until the time the site gives: `./resumes searches close-site <site> --reason "…"`. Its searches drop out of the rotation and of the pass, and later batches see it too. Note the closure in the site notes. Put other steps only the person can take on the waiting list once. When the closure expires, check site availability with a fresh page load. A search that keeps finding nothing new, or whose page is broken, is paused (`./resumes searches pause <id> --until <date> --reason "…"`). A challenge on a single application form concerns only that application ([forms](forms.md), "Site behavior").
4. **Passes.** A pass is one turn through every open search. `searches mark` starts a pass when none is going and counts its new postings, and the run that completes a pass reports what the pass found. When a pass found nothing new, follow "When leads run out".

## When leads run out

Widen the search before treating the leads as exhausted, usually in this order (change it when you see a better one), working whatever turns up. A widening that keeps finding postings, such as a new title or an employer's careers page, becomes a saved search (`searches add`), so later passes cover it. Note in the run log which of these a batch tried, so the next one goes on from there. Once all of them found nothing, log it (`./resumes run log --kind note "leads exhausted"`): `run start` then tells the next batches when the leads are worth another look.

1. Every job source in the profile and every signed-in job site in the open tabs, past the first page of results.
2. Older postings: widen the posted-date window, up to about 30 days.
3. Close variants of the target titles, and the guides' keywords as queries.
4. Employers directly: the careers pages of companies named in the guides' market notes, the person's priority employers (`./resumes employers list`), and the company dossiers.
5. Filters that are preferences rather than constraints, such as a pay filter that hides postings without pay or a location filter on remote roles: relax them, and screen each posting against the person's answers instead.
6. The unfinished applications past the day's share: `./resumes queue next --all-due`.

When nothing new passes the screen, the leads are exhausted for now. Research a guide `./resumes status` lists as due and bring its searches in line, record the pass in the run log, send one notification with the run's totals and the questions only the person can answer (none when nothing changed since the last one), and end the batch, saying that the leads are exhausted and when the next search is due. New postings restart the work: only the person, or the bound they set, ends the run.
