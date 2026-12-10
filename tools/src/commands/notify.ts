import { flag, has, parseArgs } from "../lib/args.ts";
import type { Command } from "../lib/command.ts";
import { notify, type NotifyDeps, type NotifyOptions, type NotifyResult } from "../lib/notify.ts";
import { loadPipelineConfig } from "../lib/pipeline-config.ts";
import { repoRoot, resolvePerson } from "../lib/repo.ts";
import { breakerAlertForNotify, recordBreakerAlertAcceptance, workerOf, type BreakerConfig } from "../lib/runlog.ts";

type BreakerNotification =
  | { status: "not-pending" | "already-accepted" }
  | { status: "pending" | "accepted" | "stale"; result: NotifyResult };

/** Keep the scoped receipt tied to transport acceptance, not printing, previewing, or a successful command exit. */
export async function sendBreakerAlert(
  person: string,
  worker: string | undefined,
  alertId: string,
  cfg: BreakerConfig,
  message: string,
  opts: NotifyOptions = {},
  deps: NotifyDeps = {},
  root = repoRoot(),
): Promise<BreakerNotification> {
  const status = breakerAlertForNotify(person, worker, alertId, cfg, root);
  if (status !== "pending") return { status };
  const result = await notify(message, opts, deps);
  if (result.dryRun || result.via === "print") return { status: "pending", result };
  // Another activation may have ended this streak while the transport was in flight.
  try {
    return { status: recordBreakerAlertAcceptance(person, worker, alertId, root) ? "accepted" : "stale", result };
  } catch (error) {
    throw new Error("The transport accepted the notification, but the run log did not confirm its receipt. Check the receipt before retrying.", { cause: error });
  }
}

/** `notify <message>`: ntfy, else notify-send, else print. A breaker receipt is optional and scoped. */
const command: Command = {
  name: "notify",
  summary: "Send a notification (ntfy if RESUMES_NTFY_URL is set, else notify-send, else print)",
  usage: "resumes notify <message> [--title <text>] [--dry-run] [--breaker-alert <id>] [--person p] [--worker w]",
  async run(argv) {
    const a = parseArgs(argv, ["dry-run"]);
    const message = a._.join(" ");
    if (!message) { console.error(`usage: ${command.usage}`); return 2; }
    const opts = { title: flag(a, "title"), dryRun: has(a, "dry-run") };
    if (has(a, "breaker-alert")) {
      const alertId = flag(a, "breaker-alert");
      if (!alertId) { console.error("--breaker-alert needs the id printed by run start"); return 2; }
      const person = resolvePerson(flag(a, "person"));
      const worker = workerOf(flag(a, "worker"));
      const outcome = await sendBreakerAlert(person, worker, alertId, loadPipelineConfig(), message, opts);
      if (outcome.status === "not-pending") {
        console.error("No matching pending notification for this person, worker, and streak; nothing sent.");
        return 1;
      }
      if (outcome.status === "already-accepted") {
        console.error("Notification already accepted by the transport for this streak; nothing sent.");
        return 0;
      }
      if ("result" in outcome) {
        if (outcome.status === "accepted") console.error(`Notification accepted by the transport (${outcome.result.via}).`);
        else if (outcome.status === "stale") console.error(`Notification accepted by the transport (${outcome.result.via}), but the streak changed and no acceptance was recorded for the new streak.`);
        else if (!outcome.result.dryRun) console.error("Notification pending: the message was only printed here.");
      }
      return 0;
    }
    const result = await notify(message, opts);
    // Printing reaches nobody who is away: say so, so the message also goes in the run's summary.
    if (!result.dryRun) console.error(result.via === "print" ? "(not delivered: set RESUMES_NTFY_URL, or install notify-send, to reach the person; the message was only printed here)" : `(sent via ${result.via})`);
    return 0;
  },
};
export default command;
