import { flag, has, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { rel, resolvePerson, stamp } from "../lib/repo.ts";
import { activationBrief, lastActivity, restUntil } from "../lib/brief.ts";
import { loadPipelineConfig } from "../lib/pipeline-config.ts";
import { batchCounts, currentBatch } from "../lib/batch.ts";
import { endRun, logEvent, logWorker, notePause, tryStartRun, workerOf } from "../lib/runlog.ts";
import { checkUsage, formatAllowances } from "../lib/usage.ts";
import { loadWorker, requirePrivate } from "../lib/workers.ts";
import { expireOpen, worklist } from "../lib/worklist.ts";
import { moveFinished } from "../lib/queue.ts";

const KINDS = ["applied", "held", "skipped", "error", "note"] as const;
type Kind = (typeof KINDS)[number];

function usedFlag(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value.replace(/\s*%$/, ""));
  if (!value.trim() || !Number.isFinite(n) || n < 0 || n > 100) throw new Error("--used takes the percentage of the allowance the host shows as used, 0 to 100");
  return n;
}

/**
 * Tracks one batch of one worker (an agent in one browser): `start` opens its run log unless the person's usage limit
 * is reached, `log` appends a timestamped line and bumps its counts, `end` closes it and sums the batch up. Workers
 * applying for the same person keep separate logs.
 */
const command: Command = {
  name: "run",
  summary: "Track a work session in a run log: start, log an event, end",
  usage: [
    "resumes run start [--used <percent>] [--takeover] [--retry-now] [--worker w] [--person p]",
    'resumes run log --kind note|error|applied|held|skipped "message" [--capability <name>] [--worker w] [--person p]',
    "resumes run end [--used <percent>] [--worker w] [--person p]",
  ].join("\n       "),
  run(argv) {
    const [sub, ...rest] = argv;
    const a = parseArgs(rest, ["takeover", "retry-now"]);
    const person = resolvePerson(flag(a, "person"));
    const worker = workerOf(flag(a, "worker"));

    if (sub === "start") {
      const cfg = loadPipelineConfig();
      const minutes = cfg.run_active_minutes;
      requirePrivate(loadWorker(person, worker));
      const usage = checkUsage(person, usedFlag(flag(a, "used")));
      if (usage.pause) {
        const first = notePause(person, usage.pause, undefined, worker);
        console.error(`paused: ${usage.pause}. Start no batch and change nothing. ${first ? "Tell the person this once, then end." : "They were told already: end quietly."} (prefs.usage-limit)`);
        return 1;
      }
      let brief = "", expired: string | null = null;
      const result = tryStartRun(person, minutes, {
        takeover: has(a, "takeover"), retryNow: has(a, "retry-now"), breaker: cfg,
        prepare: () => {
          try {
            moveFinished(person);
            expired = expireOpen(person);
            brief = activationBrief(person, lastActivity(person, worker), undefined, worker);
          } catch (cause) {
            throw new Error(`could not prepare the activation brief; this activation did not start: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
          }
        },
      }, undefined, worker);
      if (!result.started && "backoff" in result) {
        const b = result.backoff;
        console.error(
          `${b.capability} failed ${b.count} times in a row for ${worker ? `worker ${worker}` : "this worker"} (last at ${b.lastAt.toISOString()}); backing off until ${b.until.toISOString()}. ` +
            (b.alertStatus === "accepted"
              ? "Notification accepted by the transport for this streak; no further send is needed. "
              : `Notification pending. If authorized, use ./resumes notify --breaker-alert ${b.alertId} with the same person and worker options and a message explaining what failed and what would fix it. `) +
            `End this activation without application changes. Use another route for ${b.capability} where one exists; another browser is another worker, with its own --worker name. ` +
            "When the person says it is fixed, `run start --retry-now` starts anyway.",
        );
        return 1;
      }
      if (!result.started) {
        const { active } = result;
        console.error(
          `a run log is still open: ${rel(active.path)} was written at ${active.lastWrite.toISOString()}, within ${minutes} minutes. ` +
            "If it is your own, from an earlier turn of this same conversation (a host that continues one thread), that turn has stopped: `run start --takeover`. " +
            `If another activation of ${worker ? `worker ${worker}` : "this unnamed worker"} may still be working in its browser, end this activation without changes, since two runs of one worker collide. ` +
            "An agent working in another browser is a separate worker: start it with its own --worker name.",
        );
        return 1;
      }
      console.log(rel(result.path));
      if (expired) console.error(expired);
      const room = [cfg.batch_applications > 0 ? `${cfg.batch_applications} applications submitted or held` : "", cfg.batch_minutes > 0 ? `${cfg.batch_minutes} minutes` : ""].filter(Boolean).join(" or ");
      if (room) console.error(`this batch: up to ${room}; queue next says when it is complete`);
      if (usage.unchecked) console.error(usage.unchecked);
      if (usage.allowances.length) logEvent(person, "note", `allowance used at the start: ${formatAllowances(usage.allowances)}`, undefined, worker);
      console.error(`since the last batch:\n${brief}`);
      return 0;
    }
    if (sub === "log") {
      const kind = flag(a, "kind");
      const message = a._[0];
      const capability = flag(a, "capability");
      if (!kind || !(KINDS as readonly string[]).includes(kind) || !message) throw new Error(`run log needs --kind ${KINDS.join("|")} and a message`);
      console.log(rel(logEvent(person, kind as Kind, message, undefined, worker, capability)));
      // app submit/hold/skip and queue skip log their own outcomes, one line per posting, so counts stay true.
      if (kind !== "note" && kind !== "error") console.error("note: app submit, hold, and skip and queue skip log outcomes themselves; log one posting per line, or the counts drift");
      return 0;
    }
    if (sub === "end") {
      const owner = logWorker(person, worker);
      const batch = currentBatch(person, owner);
      const { allowances } = checkUsage(person, usedFlag(flag(a, "used")));
      if (batch) logEvent(person, "note", `batch ended: ${batchCounts(batch)}${allowances.length ? `; allowance used ${formatAllowances(allowances)}` : ""}`, undefined, owner);
      const path = endRun(person, undefined, owner);
      if (!path) {
        console.error("no running log to end");
        return 1;
      }
      console.log(rel(path));
      if (batch) console.log(`this batch: ${batchCounts(batch)}${allowances.length ? `; allowance used ${formatAllowances(allowances)}` : ""}`);
      let left = 0, rest: Date | null = null;
      try {
        const expired = expireOpen(person);
        if (expired) console.error(expired);
        left = worklist(person, { worker: owner, all: true }).items.length;
        rest = restUntil(person, owner);
      } catch { /* the log is closed either way; an unreadable queue or record is the next start's to report */ }
      if (left) console.error(`left for the next batch: ${left} to work. Start it in a fresh conversation (the skill's "Batches"); the run goes on until the person stops it or its bound is reached.`);
      if (rest) console.error(`nothing is left to work: the next batch is worth starting after ${stamp(rest)}`);
      return 0;
    }
    console.error(`unknown run subcommand ${sub ?? ""}`.trim());
    return 2;
  },
};
export default command;
