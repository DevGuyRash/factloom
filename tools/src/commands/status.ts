import { flag, has, parseArgs } from "../lib/args.ts";
import { saveState } from "../lib/checkpoint.ts";
import type { Command } from "../lib/command.ts";
import { listPeople, rel, repoRoot, resolvePerson } from "../lib/repo.ts";
import { closures, loadSearchesDoc, passStatus } from "../lib/searches.ts";
import { pendingSnapshot } from "../lib/stats.ts";
import { relative, whenMs } from "../lib/when.ts";
import { approvalAdvice, approvalOpen } from "../lib/standing.ts";

/** How many lines a group shows before `--all`: a long run's backlog would otherwise fill the reader's context. */
const SHOWN = 3;
/** How much of a reason a line shows before `--all`; the record has it whole. */
const REASON = 90;

/**
 * One-screen "what's pending": submits clicked but not recorded (first, since resending is the worst mistake), held
 * applications (how many can be worked again now, the answers that would free the most, then a few of each kind), sent ones with a step pending, unreadable records, the queue, follow-ups, the inbox,
 * guides needing review or research, and the searches: due, the current pass, closed sites, and paused searches.
 */
const command: Command = {
  name: "status",
  summary: "One-screen summary of what's pending",
  usage: "resumes status [--all] [--person p]",
  run(argv) {
    const a = parseArgs(argv, ["all"]);
    let person: string;
    try {
      person = resolvePerson(flag(a, "person"));
    } catch (e) {
      // During setup the only person still has applying disabled; status still covers them.
      const people = listPeople();
      if (flag(a, "person") || people.length !== 1) throw e;
      person = people[0];
    }
    const root = repoRoot();
    const s = pendingSnapshot(person, root);
    console.log(`status for ${person}`);
    const clip = (text: string) => (has(a, "all") || text.length <= REASON ? text : `${text.slice(0, REASON - 1).trimEnd()}…`);
    // A group's first lines, and how many more it holds.
    const show = <T>(items: T[], line: (item: T) => string) => {
      const shown = has(a, "all") ? items : items.slice(0, SHOWN);
      for (const item of shown) console.log(line(item));
      if (shown.length < items.length) console.log(`  … and ${items.length - shown.length} more (status --all)`);
    };
    show(s.scamReviews, (r) => `SCAM REVIEW ${r.state}: ${rel(r.dir, root)} (${r.company} — ${r.role}): ${r.reasons.join("; ") || "independent verification needed"}`);
    for (const c of s.submitClicked) {
      console.log(`SUBMIT CLICKED, NOT RECORDED: ${rel(c.dir, root)} (${c.company} — ${c.role}) at ${c.at}: check the site or mail for a confirmation and record it with app submit; never send it again`);
    }
    for (const u of s.unreadable) console.log(`unreadable record: ${rel(u.dir, root)}: ${u.error}`);
    // Interviews first: they are the one pending item with a clock the person cannot move.
    const upcoming = s.interviews.filter((i) => i.ms >= Date.now());
    const recent = s.interviews.filter((i) => i.ms < Date.now());
    if (s.interviews.length) {
      console.log(`interviews: ${upcoming.length} coming up, ${recent.length} in the last week`);
      for (const i of s.interviews) console.log(`  - ${i.at} (${i.when}${i.ms < Date.now() && !i.thankYou ? "; no thank-you drafted" : ""}) ${rel(i.dir, root)} (${i.company} — ${i.role})`);
    }
    // A moment with a clock (a due time, a close date), soonest first; one that has passed says so.
    const clock = (value: string | undefined, label: string) => {
      const ms = whenMs(value);
      return value && ms !== null ? ` [${label} ${value}, ${ms < Date.now() ? "overdue" : relative(ms)}]` : "";
    };
    const soonest = <T extends { due?: string }>(items: T[]) => [...items].sort((x, y) => (whenMs(x.due) ?? Infinity) - (whenMs(y.due) ?? Infinity));
    const blocked = approvalOpen(person, root);
    console.log(`held: ${s.held.length}`);
    if (s.held.length) {
      const ready = s.held.filter((h) => h.ready).length;
      const dates = s.held.flatMap((h) => (!h.ready && h.until ? [h.until] : [])).sort();
      console.log(`  to work again now: ${ready}${ready && !blocked ? " (queue next hands them out)" : ""}${dates.length ? `; ${dates.length} later, from ${dates[0]}` : ""}`);
      // The questions worth asking first: the ones that free the most.
      const open = new Map<string, number>();
      for (const h of s.held) if (h.on) open.set(h.on, (open.get(h.on) ?? 0) + 1);
      if (open.size) console.log(`  the person's answers that would free some: ${[...open].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([id, n]) => `${id} (${n})`).join(", ")}`);
    }
    if (blocked) console.log(`  nothing can be sent until consent.standing-approval is answered: ${approvalAdvice(person, root)}`);
    const kinds = [...new Set(s.held.map((h) => h.kind ?? "unsorted"))];
    for (const kind of kinds) {
      const group = soonest(s.held.filter((h) => (h.kind ?? "unsorted") === kind));
      if (kinds.length > 1 || kind !== "unsorted") console.log(`  ${kind} (${group.length})${kind === "captcha" ? ": the skill's CAPTCHA rule" : ""}:`);
      show(group, (h) => {
        const when = h.ready ? " [ready]" : h.until ? ` [again ${h.until}]` : "";
        const retry = h.retryWhen ? ` [retry when: ${clip(h.retryWhen)}]` : "";
        return `  - ${rel(h.dir, root)} (${h.company} — ${h.role}): ${clip(h.reason || "no reason recorded")}${h.waitsOn ? ` [waits on ${h.waitsOn}]` : ""}${h.clicked ? " [submit was clicked: check for a confirmation before anything else]" : ""}${when}${retry}${clock(h.due, "due")}${clock(h.closes, "posting closes")}`;
      });
    }
    if (s.pendingSteps.length) console.log(`sent, with a step pending: ${s.pendingSteps.length}`);
    show(soonest(s.pendingSteps), (p) => `  - ${rel(p.dir, root)} (${p.company} — ${p.role}): ${clip(p.pending)}${clock(p.due, "due")}`);
    console.log(`queue: ${s.queueOpen} open, ${s.queueStale} stale`);
    console.log(`follow-ups due: ${s.followupsDue.length}`);
    show(s.followupsDue, (f) => `  - ${rel(f.dir, root)} (${f.company} — ${f.role}) due ${f.followUp}`);
    console.log(`inbox entries: ${s.inboxCount}`);
    console.log(`guides needing review: ${s.guidesNeedingReview.length}`);
    for (const g of s.guidesNeedingReview) console.log(`  - ${rel(g.path, root)}`);
    console.log(`guides needing research: ${s.guidesNeedingResearch.length}`);
    for (const g of s.guidesNeedingResearch) console.log(`  - ${rel(g.path, root)} (${g.researched ? `researched ${g.researched}` : "never researched"})`);
    const unsaved = saveState(root);
    if (unsaved) console.log(`git: ${unsaved}`);
    console.log(`searches due: ${s.searchesDue}`);
    const doc = loadSearchesDoc(person, root).data;
    if (doc.items.length) {
      const p = passStatus(doc);
      const { closed, paused } = closures(doc);
      console.log(p.started ? `search pass since ${p.started}: ${p.ran} of ${p.open} open searches run, ${p.new} new` : `search passes: ${doc.last_pass ? `last ended ${doc.last_pass.ended} with ${doc.last_pass.new} new` : "none yet"}`);
      for (const c of closed) console.log(`  closed: ${c.site} until ${c.until}${c.reason ? ` (${c.reason})` : ""}`);
      for (const x of paused) console.log(`  paused: ${x.id} until ${x.paused_until}${x.paused_reason ? ` (${x.paused_reason})` : ""}`);
    }
    if (s.intake.dropWaiting || s.intake.pending.length || s.intake.noExperienceYet) {
      console.log(`resume intake: ${s.intake.dropWaiting} file(s) waiting in drop/, ${s.intake.pending.length} imported resume(s) not yet merged${s.intake.noExperienceYet ? "; no jobs or projects in shared content or variants yet" : ""} (the job-application skill's intake reference)`);
      for (const n of s.intake.pending) console.log(`  - ${n.status.padEnd(13)} ${rel(n.path, root)}`);
    }
    return 0;
  },
};
export default command;
