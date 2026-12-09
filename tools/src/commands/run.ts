import { flag, has, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { rel, resolvePerson } from "../lib/repo.ts";
import { loadPipelineConfig } from "../lib/pipeline-config.ts";
import { endRun, logEvent, tryStartRun, workerOf } from "../lib/runlog.ts";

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
    "resumes run start [--takeover] [--worker w] [--person p]",
    'resumes run log --kind note|error|applied|held|skipped "message" [--worker w] [--person p]',
    "resumes run end [--worker w] [--person p]",
  ].join("\n       "),
  run(argv) {
    const [sub, ...rest] = argv;
    const a = parseArgs(rest, ["takeover"]);
    const person = resolvePerson(flag(a, "person"));
    const worker = workerOf(flag(a, "worker"));

    if (sub === "start") {
      const minutes = loadPipelineConfig().run_active_minutes;
      const result = tryStartRun(person, minutes, has(a, "takeover"), undefined, worker);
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
      return 0;
    }
    if (sub === "log") {
      const kind = flag(a, "kind");
      const message = a._[0];
      if (!kind || !(KINDS as readonly string[]).includes(kind) || !message) throw new Error(`run log needs --kind ${KINDS.join("|")} and a message`);
      console.log(rel(logEvent(person, kind as Kind, message, undefined, worker)));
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
      return 0;
    }
    console.error(`unknown run subcommand ${sub ?? ""}`.trim());
    return 2;
  },
};
export default command;
