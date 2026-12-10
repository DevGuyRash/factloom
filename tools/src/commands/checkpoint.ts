import { has, parseArgs } from "../lib/args.ts";
import { checkpoint, notSaving, pushRecords, reportCheckpoint, unpushed } from "../lib/checkpoint.ts";
import type { Command } from "../lib/command.ts";
import { repoRoot } from "../lib/repo.ts";

/** Commits every uncommitted record file now, and with --push sends the branch to its private remote. */
const command: Command = {
  name: "checkpoint",
  summary: "Commit every uncommitted record now, whoever wrote it (runs do this by themselves); --push sends them to your private repository",
  usage: "resumes checkpoint [--push]",
  async run(argv) {
    const a = parseArgs(argv, ["push"]);
    const root = repoRoot();
    const why = notSaving(root);
    if (why) {
      console.error(why);
      return 1;
    }
    const r = await checkpoint({ resumes: true }, root);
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
