import { flag, has, parseArgs } from "../lib/args.ts";
import { checkpoint, notSaving, pushRecords, reportCheckpoint, setAutoPush, unpushed } from "../lib/checkpoint.ts";
import type { Command } from "../lib/command.ts";
import { repoRoot } from "../lib/repo.ts";

/** Commits every uncommitted record file now; --push sends the branch to its private remote, --auto-push lets runs do so. */
const command: Command = {
  name: "checkpoint",
  summary: "Commit every uncommitted record now, whoever wrote it (runs do this by themselves); --push sends them to your private repository",
  usage: "resumes checkpoint [--push] [--auto-push on|off]",
  async run(argv) {
    const a = parseArgs(argv, ["push"]);
    const root = repoRoot();
    const not = notSaving(root);
    if (not) {
      console.error(not.why);
      return 1;
    }
    if (has(a, "auto-push")) {
      const value = flag(a, "auto-push");
      if (value !== "on" && value !== "off") throw new Error("--auto-push takes on or off");
      if (!setAutoPush(value === "on", root)) throw new Error("Git could not save the setting");
      console.log(value === "on" ? "runs push records to origin when they start and end, where the push guard allows it" : "runs no longer push");
    }
    const r = await checkpoint({ resumes: "all" }, root);
    const lines = reportCheckpoint(r);
    console.log(lines.length ? lines.join("\n") : "every record is committed");
    let ok = r.state !== "failed";
    if (has(a, "push")) {
      const pushed = unpushed(root) === 0 ? { ok: true, message: "origin already has every commit" } : pushRecords(root);
      console.log(pushed.ok ? pushed.message : `not pushed: ${pushed.message}`);
      ok &&= pushed.ok;
    }
    return ok ? 0 : 1;
  },
};
export default command;
