import { existsSync, readdirSync, statSync, utimesSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { peek, readDoc, stringify, writeText } from "./frontmatter.ts";
import { withFileLock } from "./lock.ts";
import { flag, parseArgs } from "./args.ts";
import { personDir, rel, repoRoot, resolvePerson, today } from "./repo.ts";
import { renderTemplate } from "./templates.ts";

export type RunCounts = { submitted: number; held: number; skipped: number; errors: number };
type BreakerAlert = { id: string; status: "pending" | "accepted" };
export type RunLogDoc = { type: "run-log"; person: string; worker?: string; started: string; ended?: string; status: "running" | "finished"; counts: RunCounts; breaker_alert?: BreakerAlert;
  /** When the open batch started (`run start`); a log opened by a single logged outcome has none. */
  batch_started?: string };

export const runsDir = (person: string, root = repoRoot()) => join(personDir(person, root), "runs");

// One short-lived lock covers activation admission and every read/modify/write of a person's logs, for every worker.
function withRunLock<T>(person: string, root: string, work: () => T): T {
  return withFileLock(join(runsDir(person, root), ".write.local.lock"), (lock) =>
    `run log is busy: ${lock}. Retry logging after the writer finishes; an application record may already be saved, so do not repeat an external action. ` +
    "If a command stopped unexpectedly, inspect the lock's host and pid and verify that no writer remains before removing it; --takeover does not bypass this lock.", work);
}

const writeRunText = (path: string, text: string, keepTimes = false): void => writeText(path, text, { mode: 0o600, keepTimes });

function writeRunDoc(path: string, data: RunLogDoc, body: string, preserveTimes = false): void {
  writeRunText(path, stringify(data, body), preserveTimes);
}

function stamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** Every run log of a person, oldest first, for every worker. */
export function listRuns(person: string, root = repoRoot()): string[] {
  const dir = runsDir(person, root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => join(dir, f));
}

/**
 * A worker is one agent working one browser: several can apply for the same person at once, each with its own run
 * log, sharing the queue and the records. A worker name is a short lowercase word (the browser, and the agent when
 * several share a browser: `chrome`, `brave-codex`). Commands take `--worker`, else the RESUMES_WORKER environment
 * variable; with neither, the run log is the person's unnamed one, as before workers existed.
 */
export const WORKER = /^[a-z][a-z0-9-]{0,39}$/;

export function workerOf(explicit?: string): string | undefined {
  const name = (explicit ?? process.env.RESUMES_WORKER)?.trim().toLowerCase();
  if (!name) return undefined;
  if (!WORKER.test(name)) throw new Error(`worker "${name}" must be a short lowercase name starting with a letter, such as chrome or brave-codex`);
  return name;
}

const workerName = (worker: string | undefined) => worker ?? "the unnamed worker";
const runWorker = (path: string) => peek(path)?.worker as string | undefined;

/** One worker's run logs, oldest first. */
export function workerRuns(person: string, worker: string | undefined, root = repoRoot()): string[] {
  return listRuns(person, root).filter((p) => runWorker(p) === worker);
}

/** The most recent run log of one worker still `status: running`, or null. */
export function currentRun(person: string, root = repoRoot(), worker: string | undefined = workerOf()): string | null {
  return [...workerRuns(person, worker, root)].reverse().find((p) => peek(p)?.status === "running") ?? null;
}

/** The worker's latest run log when it is a batch that has ended, and no other is open. */
export function endedBatch(person: string, worker: string | undefined, root = repoRoot()): string | null {
  const latest = workerRuns(person, worker, root).at(-1), log = latest ? peek(latest) : null;
  return latest && log?.batch_started && log.status !== "running" && !currentRun(person, root, worker) ? latest : null;
}

/** The workers that have a run log still `running`. */
function runningWorkers(person: string, root: string): (string | undefined)[] {
  return [...new Set(listRuns(person, root).filter((p) => peek(p)?.status === "running").map(runWorker))];
}

/**
 * The worker a command's log line belongs to: the named one, else the only worker with a running log. With several
 * running and none named, it refuses rather than mixing one worker's outcomes into another's counts.
 */
export function logWorker(person: string, worker: string | undefined = workerOf(), root = repoRoot()): string | undefined {
  if (worker !== undefined) return worker;
  const running = runningWorkers(person, root);
  if (running.length <= 1) return running[0];
  throw new Error(`several workers have a run open (${running.map(workerName).sort().join(", ")}); pass --worker <name> or set RESUMES_WORKER`);
}

/** A worker's run log still `running` that was written to within `minutes`: another activation of that worker at work. */
export function activeRun(person: string, minutes: number, root = repoRoot(), now = Date.now(), worker: string | undefined = workerOf()): { path: string; lastWrite: Date } | null {
  const path = currentRun(person, root, worker);
  return path ? recent(path, minutes, now) : null;
}

const OF_A_BATCH = new Set(["app", "queue", "searches", "score"]);

/**
 * Marks the worker's open run as at work after a command a batch lives by, so another agent started for the same
 * browser meanwhile is turned away without anyone logging a line for each posting.
 */
export function stillAtWork(command: string, argv: string[]): void {
  if (!OF_A_BATCH.has(command)) return;
  const a = parseArgs(argv);
  const path = currentRun(resolvePerson(flag(a, "person")), repoRoot(), workerOf(flag(a, "worker")));
  if (path) utimesSync(path, new Date(), new Date());
}

/** Any worker's run log written to within `minutes`. */
export function anyActiveRun(person: string, minutes: number, root = repoRoot(), now = Date.now()): { path: string; lastWrite: Date } | null {
  for (const worker of runningWorkers(person, root)) {
    const active = activeRun(person, minutes, root, now, worker);
    if (active) return active;
  }
  return null;
}

function recent(path: string, minutes: number, now: number): { path: string; lastWrite: Date } | null {
  const lastWrite = statSync(path).mtime;
  return now - lastWrite.getTime() < minutes * 60000 ? { path, lastWrite } : null;
}

/**
 * Opens the worker's run log for the day; returns its path. A day keeps one per worker: a later activation the same
 * day continues the log that day's first one started, so its counts are the day's and a quiet activation adds no
 * file. The worker's other run logs left `running` by an activation that stopped without `run end` are closed after
 * publication, ended at their last write. Other workers' logs are theirs and stay as they are.
 */
export function startRun(person: string, root = repoRoot(), worker: string | undefined = workerOf()): string {
  return withRunLock(person, root, () => startRunUnlocked(person, root, worker));
}

/** A capability a run needs (the browser connection, the mailbox, uploads): a short lowercase word, such as `browser`. */
export const CAPABILITY = /^[a-z][a-z0-9-]{0,39}$/;

type Failures = { capability: string; count: number; lastAt: Date };
export type Streak = Failures & { alertId: string; alertStatus: "none" | BreakerAlert["status"] };
export type Backoff = Streak & { until: Date };
export type BreakerConfig = { capability_failure_limit: number; capability_backoff_minutes: number; capability_backoff_max_minutes: number };

const LOG_LINE = /^- (\d{4}-\d{2}-\d{2}T[\d:.]+Z) \[([a-z]+)(?::([a-z][a-z0-9-]*))?\] (.*)$/;

/** The events of a run log's body, oldest first. */
export const logLines = (body: string): { at: string; kind: string; text: string }[] =>
  body.split("\n").flatMap((line) => { const m = line.match(LOG_LINE); return m ? [{ at: m[1], kind: m[2], text: m[4] }] : []; });

/**
 * The failures of one capability that end the worker's log, newest first, across its logs: error lines logged with
 * `run log --kind error --capability <name>`, until an outcome (applied, held, skipped) or any other error. Notes
 * between them do not break the streak and never prove a notification was accepted.
 */
export function capabilityStreak(person: string, worker: string | undefined, root = repoRoot()): Streak | null {
  let streak: Failures | null = null;
  let oldest: { file: string; line: number; at: string } | undefined;
  const alerts = new Map<string, BreakerAlert["status"]>();
  const done = () => {
    if (!streak || !oldest) return null;
    // Use the oldest error, not the current count or latest failure: more failures extend this same streak.
    const alertId = createHash("sha256").update(JSON.stringify([person, worker, streak.capability, oldest])).digest("hex");
    return { ...streak, alertId, alertStatus: alerts.get(alertId) ?? "none" } satisfies Streak;
  };
  for (const path of [...workerRuns(person, worker, root)].reverse()) {
    const { data, body } = readDoc<RunLogDoc>(path);
    const alert = data.breaker_alert;
    if (alert && (alert.status === "pending" || alert.status === "accepted") && !alerts.has(alert.id)) alerts.set(alert.id, alert.status);
    const lines = body.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(LOG_LINE);
      if (!m) continue;
      const [, at, kind, capability] = m;
      if (kind === "note") continue;
      if (kind !== "error" || !capability || (streak && capability !== streak.capability)) return done();
      if (streak) streak.count++;
      else streak = { capability, count: 1, lastAt: new Date(at) };
      oldest = { file: basename(path), line: i, at };
    }
  }
  return done();
}

/**
 * The backoff a worker owes after `capability_failure_limit` failures in a row: `capability_backoff_minutes` from the
 * last failure, doubling with each failure past the limit up to `capability_backoff_max_minutes`. Null when none is due.
 */
export function capabilityBackoff<T extends Failures>(streak: T | null, cfg: BreakerConfig, now = Date.now()): (T & { until: Date }) | null {
  if (!streak || streak.count < cfg.capability_failure_limit) return null;
  const minutes = Math.min(cfg.capability_backoff_minutes * 2 ** (streak.count - cfg.capability_failure_limit), cfg.capability_backoff_max_minutes);
  const until = new Date(streak.lastAt.getTime() + minutes * 60000);
  return until.getTime() > now ? { ...streak, until } : null;
}

export type RunStartResult =
  | { started: true; path: string }
  | { started: false; active: { path: string; lastWrite: Date } }
  | { started: false; backoff: Backoff };

export type StartOptions = { takeover?: boolean; retryNow?: boolean; breaker?: BreakerConfig; prepare?: () => void };

/**
 * Checks the worker's recent activity and opens its log under the same lock, so only one activation of a worker
 * enters. A worker whose run keeps failing on one capability backs off first: the activation is refused without
 * touching the browser, and the first refusal records a pending alert without attempting a send.
 */
export function tryStartRun(person: string, minutes: number, takeover: boolean | StartOptions = false, root = repoRoot(), worker: string | undefined = workerOf()): RunStartResult {
  const opts: StartOptions = typeof takeover === "boolean" ? { takeover } : takeover;
  const refusal = (): Exclude<RunStartResult, { started: true }> | null => {
    if (opts.breaker && !opts.retryNow) {
      const backoff = capabilityBackoff(capabilityStreak(person, worker, root), opts.breaker);
      if (backoff) {
        if (backoff.alertStatus === "none" && writeBreakerAlert(person, worker, root, { id: backoff.alertId, status: "pending" })) {
          backoff.alertStatus = "pending";
        }
        return { started: false, backoff };
      }
    }
    const active = activeRun(person, minutes, root, Date.now(), worker);
    if (active && !opts.takeover) return { started: false, active };
    return null;
  };
  let preparationFailure: { error: unknown } | undefined;
  if (opts.prepare) {
    const denied = withRunLock(person, root, refusal);
    if (denied) return denied;
    // Preparation is read-only and can scan the whole pipeline. Do not block other workers' logs while it runs.
    try { opts.prepare(); } catch (error) { preparationFailure = { error }; }
  }
  // Another activation may have started or hit backoff during preparation. Recheck and publish under one lock.
  return withRunLock(person, root, () => {
    const denied = refusal();
    if (denied) return denied;
    if (preparationFailure) throw preparationFailure.error;
    // A takeover is the conversation that opened the batch going on in it; any other start opens a new one.
    const open = opts.takeover ? currentRun(person, root, worker) : null;
    const batch = (open && (peek(open)?.batch_started as string | undefined)) ?? new Date().toISOString();
    return { started: true, path: startRunUnlocked(person, root, worker, batch) };
  });
}

/** Called only under the person's run-log lock. */
function writeBreakerAlert(person: string, worker: string | undefined, root: string, alert: BreakerAlert): boolean {
  const path = workerRuns(person, worker, root).at(-1);
  if (!path) return false;
  const { data, body } = readDoc<RunLogDoc>(path);
  // Alert bookkeeping is not fresh browser work and must not extend the active-run window.
  writeRunDoc(path, { ...data, breaker_alert: alert }, body, true);
  return true;
}

/** A scoped notify may attempt transport only for an outstanding alert on the current backed-off streak. */
export function breakerAlertForNotify(person: string, worker: string | undefined, id: string, cfg: BreakerConfig, root = repoRoot()): "pending" | "already-accepted" | "not-pending" {
  if (!/^[0-9a-f]{64}$/.test(id) || !existsSync(runsDir(person, root))) return "not-pending";
  return withRunLock(person, root, () => {
    const current = capabilityStreak(person, worker, root);
    if (current?.alertId !== id) return "not-pending";
    if (current.alertStatus === "accepted") return "already-accepted";
    return current.alertStatus === "pending" && capabilityBackoff(current, cfg) ? "pending" : "not-pending";
  });
}

/** Recheck the same contiguous streak after transport I/O, without holding the run-log lock during the send. */
export function recordBreakerAlertAcceptance(person: string, worker: string | undefined, id: string, root = repoRoot()): boolean {
  if (!existsSync(runsDir(person, root))) return false;
  return withRunLock(person, root, () => {
    const current = capabilityStreak(person, worker, root);
    if (current?.alertId !== id || current.alertStatus === "none") return false;
    return current.alertStatus === "accepted" || writeBreakerAlert(person, worker, root, { id, status: "accepted" });
  });
}

/**
 * Notes on the worker's latest log that the person's usage limit pauses the run; false when that same pause is
 * noted there already, so a schedule that keeps waking a paused run tells them once.
 */
export function notePause(person: string, reason: string, root = repoRoot(), worker: string | undefined = workerOf()): boolean {
  if (!existsSync(runsDir(person, root))) return true;
  return withRunLock(person, root, () => {
    const path = workerRuns(person, worker, root).at(-1);
    if (!path) return true;
    const { data, body } = readDoc<RunLogDoc>(path);
    // The share used creeps up while other work goes on; the limit and the time it ends name the pause.
    const same = (text: string) => text.replace(/^[\d.]+/, "");
    const last = body.trimEnd().split("\n").at(-1)?.match(/ \[note\] paused: (.*)$/)?.[1];
    if (last !== undefined && same(last) === same(reason)) return false;
    // A pause is no work in the browser, so it must not extend the active-run window.
    writeRunDoc(path, data, `${body}- ${new Date().toISOString()} [note] paused: ${reason}\n`, true);
    return true;
  });
}

function startRunUnlocked(person: string, root: string, worker: string | undefined, batch?: string): string {
  const runs = workerRuns(person, worker, root);
  const latest = runs[runs.length - 1];
  const continued = latest && basename(latest).startsWith(stamp().slice(0, 10)) ? latest : undefined;
  let path: string;
  if (continued) {
    const { data, body } = readDoc<RunLogDoc>(continued);
    const { ended: _ended, batch_started: _batch, ...rest } = data;
    const why = data.status === "running" ? "an earlier activation stopped without run end; continued here" : "continued by a later activation";
    writeRunDoc(continued, { ...rest, status: "running", ...(batch ? { batch_started: batch } : {}) }, `${body}- ${new Date().toISOString()} [note] ${why}\n`);
    path = continued;
  } else {
    const dir = runsDir(person, root);
    const base = `${stamp()}${worker ? `_${worker}` : ""}`;
    path = join(dir, `${base}.md`);
    for (let n = 2; existsSync(path); n++) path = join(dir, `${base}_${n}.md`);
    const started = new Date().toISOString();
    writeRunText(path, renderTemplate("run-log", { person, started, worker }, person, root));
    if (batch) {
      const { data, body } = readDoc<RunLogDoc>(path);
      writeRunDoc(path, { ...data, batch_started: batch }, body);
    }
  }
  // Publish the current running log before retiring older logs; readers never see a false idle gap.
  for (const old of runs.filter((p) => p !== path && peek(p)?.status === "running")) {
    const { data, body } = readDoc<RunLogDoc>(old);
    const ended = statSync(old).mtime.toISOString();
    writeRunDoc(old, { ...data, ended, status: "finished" }, `${body}- ${ended} [note] closed when the next run started; this run had stopped without run end\n`);
  }
  return path;
}

const KIND_TO_COUNT: Record<string, keyof RunCounts | undefined> = { applied: "submitted", held: "held", skipped: "skipped", error: "errors", note: undefined };

const isSummary = (text: string) => /^daily summary\b/i.test(text);

/** When and in which log the day's summary was noted, by any worker, or null while it is still due. */
export function summarySent(person: string, root = repoRoot()): string | null {
  const day = today(), before = new Date(Date.parse(`${day}T12:00:00`) - 86400000).toLocaleDateString("en-CA");
  // A batch that began before midnight keeps its log.
  for (const path of listRuns(person, root).filter((p) => basename(p) >= before)) {
    const line = logLines(readDoc<RunLogDoc>(path).body).find((l) => l.kind === "note" && isSummary(l.text) && new Date(l.at).toLocaleDateString("en-CA") === day);
    if (line) return `${line.at}, ${rel(path, root)}`;
  }
  return null;
}

/**
 * Appends a timestamped line to the worker's running log and bumps its counts; starts one if none is running. An
 * error can name the capability that failed (`[error:browser]`), which `run start` counts toward a backoff.
 */
export function logEvent(person: string, kind: "applied" | "held" | "skipped" | "error" | "note", message: string, root = repoRoot(), worker: string | undefined = workerOf(), capability?: string): string {
  if (capability !== undefined && (kind !== "error" || !CAPABILITY.test(capability))) throw new Error("--capability names what failed in an error line, as a short lowercase word such as browser, mail, or upload");
  return withRunLock(person, root, () => {
    const owner = logWorker(person, worker, root);
    const summary = kind === "note" && isSummary(message) ? summarySent(person, root) : null;
    if (summary) throw new Error(`the day's summary went out already (${summary}): send no other`);
    // What is recorded after a batch was closed opens no new one, on the next day either: that takes `run start`.
    const ended = endedBatch(person, owner, root);
    const path = currentRun(person, root, owner) ?? (ended && basename(ended).startsWith(stamp().slice(0, 10)) ? ended : startRunUnlocked(person, root, owner));
    const { data, body } = readDoc<RunLogDoc>(path);
    const field = KIND_TO_COUNT[kind];
    if (field) data.counts[field]++;
    if (ended) Object.assign(data, { status: "finished", ended: new Date().toISOString(), batch_started: data.batch_started ?? new Date().toISOString() });
    const line = `- ${new Date().toISOString()} [${kind}${capability ? `:${capability}` : ""}] ${message}\n`;
    writeRunDoc(path, data, body + line);
    return path;
  });
}

/** Closes the worker's running log: sets `ended` and `status: finished`. Returns its path, or null if none is running. */
export function endRun(person: string, root = repoRoot(), worker: string | undefined = workerOf()): string | null {
  return withRunLock(person, root, () => {
    const path = currentRun(person, root, logWorker(person, worker, root));
    if (!path) return null;
    const { data, body } = readDoc<RunLogDoc>(path);
    data.ended = new Date().toISOString();
    data.status = "finished";
    writeRunDoc(path, data, body);
    return path;
  });
}
