// Several agents applying for one fictional person at once, each named on its own commands.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerEssentials, makeFixture, REAL_ROOT, verifyFixtureApplication } from "./fixture.ts";

export const PERSON = "people/pat-lee";
export type Run = { out: string; err: string };
export type Ctx = {
  fx: ReturnType<typeof makeFixture>;
  /** A command as one agent (null: without a name, as the conversation that talks with the person). */
  as: (worker: string | null, args: string[], expected?: number, env?: NodeJS.ProcessEnv) => Run;
  read: (file: string) => string;
};

export function setups(fn: (ctx: Ctx) => void) {
  return () => {
    const fx = makeFixture();
    const as: Ctx["as"] = (worker, args, expected = 0, extra = {}) => {
      const env: NodeJS.ProcessEnv = { ...process.env, RESUMES_ROOT: fx.root };
      for (const key of ["RESUMES_WORKER", "CODEX_THREAD_ID"]) delete env[key];
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee", ...(worker ? ["--worker", worker] : [])], { cwd: fx.root, env: { ...env, ...extra }, encoding: "utf8" });
      assert.equal(r.status, expected, `${worker ?? "(unnamed)"}: ${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    for (const v of ["accounts", "engineer"]) fx.write(`${PERSON}/resumes/active/${v}/guide.md`, `---\ntype: resume-guide\nperson: pat-lee\nvariant: ${v}\nstatus: active\n---\n# ${v}\n`);
    answerEssentials(fx.root);
    as(null, ["onboarding", "start"]);
    try { fn({ fx, as, read: (file) => readFileSync(join(fx.root, PERSON, file), "utf8") }); } finally { fx.cleanup(); }
  };
}

export const set = (as: Ctx["as"], name: string, ...args: string[]) => as(null, ["worker", "set", name, ...args]);
export const search = (as: Ctx["as"], id: string, url: string, ...args: string[]) => as(null, ["searches", "add", id, "--url", url, ...args]);
/** The searches an agent is offered, whatever is left to work. */
export const offered = (as: Ctx["as"], worker: string | null) => [...as(worker, ["searches", "next", "--count", "9", "--anyway", "to see them"]).out.matchAll(/^(\S+)\s+variant=/gm)].map((m) => m[1]).sort();
export const work = (as: Ctx["as"], worker: string | null) => as(worker, ["queue", "next", "--count", "9", "--all-due"]).out;
export const start = ({ fx, as }: Ctx, worker: string, name: string) => {
  as(worker, ["queue", "add", "--company", name, "--role", "Clerk", "--url", `https://jobs.example/${name}`]);
  const dir = as(worker, ["app", "new", "--company", name, "--role", "Clerk", "--url", `https://jobs.example/${name}`]).out.trim();
  verifyFixtureApplication(fx.root, dir);
  return dir;
};
export const answer = (as: Ctx["as"], id: string, text: string) => as(null, ["onboarding", "answer", id, text]);
export const find = (as: Ctx["as"], worker: string | null, id: string, env?: NodeJS.ProcessEnv) => as(worker, ["onboarding", "find", id.replace(/[.-]/g, " ")], 0, env).out.split("\n").find((l) => l.startsWith(`${id} `)) ?? "";
/** Every claim made long ago, as after an agent stopped. */
export const lapse = ({ fx, read }: Ctx) => fx.write(`${PERSON}/queue.md`, read("queue.md").replace(/claimed: .*/g, 'claimed: "2026-01-01T00:00:00.000Z"'));
