import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { peek } from "./frontmatter.ts";
import { answerLookup } from "./holds.ts";
import { repoRoot, stamp, today } from "./repo.ts";
import { listRuns, type RunLogDoc } from "./runlog.ts";

/** How much of one of the plan's allowances is used, account-wide, and when it starts over. */
export type Allowance = { used: number; resets?: number };

const TAIL_BYTES = 4 * 1024 * 1024;

function tail(path: string): string {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd), length = Math.min(size, TAIL_BYTES), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * The allowances the agent's host shows to commands. Codex names its session in CODEX_THREAD_ID and writes the
 * account's percentages into its session files; they are its own format and not a documented one, so anything
 * unexpected counts as not shown. Other hosts show theirs to the person only: the agent passes the number it sees
 * with --used.
 */
export function hostAllowances(env: NodeJS.ProcessEnv = process.env, now = Date.now()): Allowance[] {
  if (!env.CODEX_THREAD_ID) return [];
  try {
    const sessions = join(env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
    // sessions/YYYY/MM/DD: the newest day that has any, since a long session keeps the day it began.
    const newest = (dir: string) => readdirSync(dir).filter((d) => /^\d+$/.test(d)).sort().reverse();
    const days = newest(sessions).slice(0, 2).flatMap((y) => newest(join(sessions, y)).slice(0, 2).flatMap((m) => newest(join(sessions, y, m)).map((d) => join(sessions, y, m, d)))).slice(0, 14);
    const files = days.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".jsonl")).map((f) => join(d, f)));
    const written = files.map((path) => ({ path, at: statSync(path).mtimeMs })).sort((a, b) => b.at - a.at);
    // The percentages are the account's, so the last session written has the newest ones, whoever's it is.
    for (const { path } of written.slice(0, 5)) {
      const line = tail(path).split("\n").reverse().find((l) => l.includes('"rate_limits"') && l.includes('"used_percent"'));
      if (!line) continue;
      const limits = JSON.parse(line).payload.rate_limits as Record<string, { used_percent?: number; resets_at?: number } | null>;
      return [limits.primary, limits.secondary].flatMap((w) => {
        const resets = typeof w?.resets_at === "number" ? w.resets_at * 1000 : undefined;
        return typeof w?.used_percent === "number" && !(resets && resets <= now) ? [{ used: w.used_percent, ...(resets ? { resets } : {}) }] : [];
      });
    }
  } catch { /* not shown */ }
  return [];
}

/** The limits in a `prefs.usage-limit` answer: a share of the allowance, applications a day, or both. */
export function parseUsageLimit(answer: string | undefined): { percent?: number; perDay?: number } {
  const percent = answer?.match(/(\d{1,3}(?:\.\d+)?)\s*(?:%|percent)/i)?.[1];
  const perDay = answer?.match(/(\d+)\s*(?:applications?|apps?|submissions?)?\s*(?:a|per|each|\/)\s*day/i)?.[1];
  return { ...(percent ? { percent: Number(percent) } : {}), ...(perDay ? { perDay: Number(perDay) } : {}) };
}

/** Applications every worker submitted today, from the day's run logs. */
export const submittedToday = (person: string, root = repoRoot()): number =>
  listRuns(person, root).filter((p) => p.split(/[\\/]/).at(-1)!.startsWith(today())).reduce((n, p) => n + (Number((peek(p) as RunLogDoc | null)?.counts?.submitted) || 0), 0);

export type UsageCheck = { allowances: Allowance[]; pause: string | null; unchecked: string | null };

/** Whether the person's limit leaves room for another batch. `used` is what the agent sees in its host, when it can. */
export function checkUsage(person: string, used: number | undefined, root = repoRoot()): UsageCheck {
  const allowances = used === undefined ? hostAllowances() : [{ used }];
  const limit = parseUsageLimit(answerLookup(person, root)("prefs.usage-limit")?.answer);
  const over = limit.percent === undefined ? undefined : allowances.filter((a) => a.used >= limit.percent!).sort((a, b) => (b.resets ?? Infinity) - (a.resets ?? Infinity))[0];
  const sent = limit.perDay === undefined ? 0 : submittedToday(person, root);
  const pause = over ? `${over.used}% of the allowance is used and their limit is ${limit.percent}%; ${over.resets ? `it starts over at ${stamp(new Date(over.resets))}` : "go on when it starts over, or when they raise the limit"}`
    : limit.perDay !== undefined && sent >= limit.perDay ? `${sent} applications went out today and their limit is ${limit.perDay} a day; go on tomorrow` : null;
  const unchecked = limit.percent !== undefined && !allowances.length
    ? `their usage limit of ${limit.percent}% can't be checked: this host shows commands no usage. Pass --used <percent> when you can see it; otherwise tell them once that the limit is not enforced here.` : null;
  return { allowances, pause, unchecked };
}

export const formatAllowances = (list: Allowance[]) => list.map((a) => `${a.used}%`).join(" and ");
