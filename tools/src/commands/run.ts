import { flag, has, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { rel, resolvePerson } from "../lib/repo.ts";
import { activationBrief, lastActivity } from "../lib/brief.ts";
import { loadPipelineConfig } from "../lib/pipeline-config.ts";
import { endRun, logEvent, tryStartRun, workerOf } from "../lib/runlog.ts";
import { closedOutLine, closeOut, worklist } from "../lib/worklist.ts";

const KINDS = ["applied", "held", "skipped", "error", "note"] as const;
type Kind = (typeof KINDS)[number];

/**
 * Tracks one work session of one worker (an agent in one browser): `start` opens its run log, `log` appends a
 * timestamped line and bumps its counts, `end` closes it. Workers applying for the same person keep separate logs.
 */
const command: Command = {
  name: "run",
  summary: "Track a work session in a run log: start, log an event, end",
  usage: [
    "resumes run start [--takeover] [--retry-now] [--worker w] [--person p]",
    'resumes run log --kind note|error|applied|held|skipped "message" [--capability <name>] [--worker w] [--person p]',
    "resumes run end [--worker w] [--person p]",
  ].join("\n       "),
  run(argv) {
    const [sub, ...rest] = argv;
    const a = parseArgs(rest, ["takeover", "retry-now"]);
    const person = resolvePerson(flag(a, "person"));
    const worker = workerOf(flag(a, "worker"));

    if (sub === "start") {
      const cfg = loadPipelineConfig();
      const minutes = cfg.run_active_minutes;
      let brief = "", expired: string | null = null;
      const result = tryStartRun(person, minutes, {
        takeover: has(a, "takeover"), retryNow: has(a, "retry-now"), breaker: cfg,
        prepare: () => {
          try {
            expired = closedOutLine(closeOut(person, { expire: true }));
            brief = activationBrief(person, lastActivity(person, worker));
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
      if (expired) console.error(`${expired}, too old or no longer accepting applications; nothing to do about them`);
      console.error(`since the last activation:\n${brief}`);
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
      const path = endRun(person, undefined, worker);
      if (!path) {
        console.error("no running log to end");
        return 1;
      }
      console.log(rel(path));
      let left = 0;
      try {
        const expired = closedOutLine(closeOut(person, { expire: true }));
        if (expired) console.error(`${expired}, too old or no longer accepting applications; nothing to do about them`);
        left = worklist(person, { worker, all: true }).items.length;
      } catch { /* the log is closed either way; an unreadable queue or record is the next start's to report */ }
      if (left) console.error(`left for the next activation: ${left} to work (queue next). An activation ends when the work runs out or the host stops it; if neither has happened, run start again and go on.`);
      return 0;
    }
    console.error(`unknown run subcommand ${sub ?? ""}`.trim());
    return 2;
  },
};
export default command;
