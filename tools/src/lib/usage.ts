import { closeSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sentToday } from "./applications.ts";
import { answerLookup } from "./holds.ts";
import { repoRoot, stamp } from "./repo.ts";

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
 * The allowances the agent's host shows to commands. Codex names the conversation in CODEX_THREAD_ID and writes the
 * account's percentages into that conversation's own session file, the only one read here. The format is its own and
 * not a documented one, so anything unexpected counts as not shown. Other hosts show theirs to the person only: the
 * agent passes the number it sees with --used.
 */
export function hostAllowances(env: NodeJS.ProcessEnv = process.env, now = Date.now()): Allowance[] {
  const thread = env.CODEX_THREAD_ID;
  if (!thread) return [];
  try {
    const sessions = join(env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
    // sessions/YYYY/MM/DD, by the day the conversation began.
    const newest = (dir: string) => readdirSync(dir).filter((d) => /^\d+$/.test(d)).sort().reverse().map((d) => join(dir, d));
    for (const day of newest(sessions).flatMap(newest).flatMap(newest)) {
      const file = readdirSync(day).find((f) => f.endsWith(`${thread}.jsonl`));
      if (!file) continue;
      const line = tail(join(day, file)).split("\n").reverse().find((l) => l.includes('"rate_limits"') && l.includes('"used_percent"'));
      if (!line) return [];
      const limits = JSON.parse(line).payload.rate_limits as Record<string, { used_percent?: number; resets_at?: number } | null>;
      return [limits.primary, limits.secondary].flatMap((w) => {
        const resets = typeof w?.resets_at === "number" ? w.resets_at * 1000 : undefined;
        return typeof w?.used_percent === "number" && !(resets && resets <= now) ? [{ used: w.used_percent, ...(resets ? { resets } : {}) }] : [];
      });
    }
  } catch { /* not shown */ }
  return [];
}

/**
 * The limits in a `prefs.usage-limit` answer: the share of the allowance after which the run pauses, applications a
 * day, or both. `unclear` is an answer, or a part of one, that nothing here can hold the run to.
 */
export function parseUsageLimit(answer: string | undefined): { percent?: number; perDay?: number; unclear?: boolean } {
  const said = answer?.trim() ?? "";
  if (!said || /^(?:no|none|no limit|unlimited)[.!]?$/i.test(said)) return {};
  // "Keep 30% free" names the share to leave, not the one to take.
  const kept = /\b(?:free|left|leave|keep|remain\w*|reserve\w*|spare)\b/i.test(said);
  const percent = kept ? undefined : said.match(/(\d{1,3}(?:\.\d+)?)\s*(?:%|percent)/i)?.[1];
  const perDay = said.match(/(\d+)\s*(?:(?:job\s+)?(?:applications?|apps?|submissions?|jobs?)\s*)?(?:(?:a|per|each|every)\s+day\b|daily\b|\/\s*day\b)/i)?.[1];
  return { ...(percent ? { percent: Number(percent) } : {}), ...(perDay ? { perDay: Number(perDay) } : {}), ...((!percent && !perDay) || (!percent && /%|percent/i.test(said)) ? { unclear: true } : {}) };
}

/** What to do about a limit the commands cannot read, or null. */
export const unclearLimit = (answer: string | undefined): string | null =>
  parseUsageLimit(answer).unclear ? 'prefs.usage-limit sets a limit the commands cannot read: record it as the share after which to pause ("60%"), a number of applications a day ("25 a day"), both, or "none", with their words in --notes' : null;

/** The person's limit of applications a day once every worker's together have reached it; null while there is room. */
export function dayFull(person: string, root = repoRoot(), except?: string): number | null {
  const { perDay } = parseUsageLimit(answerLookup(person, root)("prefs.usage-limit")?.answer);
  return perDay !== undefined && sentToday(person, root).filter((app) => app.name !== except).length >= perDay ? perDay : null;
}

/** `spent`: the share of the allowance the person gave is used, which ends their run until they ask for it again. */
export type UsageCheck = { allowances: Allowance[]; pause: string | null; spent: boolean; unchecked: string | null };

/** Whether the person's limit leaves room for another batch. `used` is what the agent sees in its host, when it can. */
export function checkUsage(person: string, used: number | undefined, root = repoRoot()): UsageCheck {
  const allowances = used === undefined ? hostAllowances() : [{ used }];
  const said = answerLookup(person, root)("prefs.usage-limit")?.answer, limit = parseUsageLimit(said);
  const over = limit.percent === undefined ? undefined : allowances.filter((a) => a.used >= limit.percent!).sort((a, b) => (b.resets ?? Infinity) - (a.resets ?? Infinity))[0];
  const full = dayFull(person, root);
  const pause = over ? `${over.used}% of the allowance is used and their limit is ${limit.percent}%; ${over.resets ? `it starts over at ${stamp(new Date(over.resets))}` : "this host does not show when it starts over"}`
    : full !== null ? `their limit of ${full} applications a day is reached; go on tomorrow` : null;
  const unchecked = unclearLimit(said) ?? (limit.percent !== undefined && !allowances.length
    ? `their usage limit of ${limit.percent}% can't be checked: this host shows commands no usage. When you can see it, pass it to every \`run start\` and \`run end\` (--used <percent>); otherwise tell them once that the limit is not enforced here.` : null);
  return { allowances, pause, spent: over !== undefined, unchecked };
}

export const formatAllowances = (list: Allowance[]) => list.map((a) => `${a.used}%`).join(" and ");
