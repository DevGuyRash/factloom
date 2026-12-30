// Git and GitHub helpers for setup, update, and the push guard. Every call is local except the `gh`
// ones, which only read a repository's visibility.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { engineRoot } from "./layers.ts";

export type Run = { ok: boolean; out: string; err: string };

export function git(args: string[], cwd: string, input?: string, timeout?: number): Run {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", input, timeout, maxBuffer: 1 << 30 });
  return { ok: r.status === 0 && !r.error, out: (r.stdout ?? "").trim(), err: (r.stderr || r.error?.message || "").trim() };
}

export function gh(args: string[], cwd: string): Run {
  const r = spawnSync("gh", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0 && !r.error, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.error?.message ?? "").trim() };
}

/** Known GitHub authorities, with a slug only when the transport and repository path are understood. */
export function githubDestination(address: string): { slug?: string } | undefined {
  const value = address.trim();
  let path: string;
  const scp = /^(?:[^/@:\s]+@)?((?:ssh\.)?github\.com\.?):([^\s]*)$/i.exec(value);
  if (scp) {
    // A trailing DNS dot and ssh.github.com without an explicit port remain hosted, but unverified.
    if (scp[1].toLowerCase() !== "github.com") return {};
    path = scp[2];
  }
  else {
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      if (!["github.com", "github.com.", "ssh.github.com", "ssh.github.com."].includes(host)) return undefined;
      if (host.endsWith(".") || (host === "ssh.github.com" && (url.protocol !== "ssh:" || url.port !== "443"))) return {};
      const port = host === "ssh.github.com" ? "443" : { "ssh:": "22", "git:": "9418" }[url.protocol];
      if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol) || url.search || url.hash || (url.port && url.port !== port)) return {};
      path = url.pathname.replace(/^\//, "");
    } catch { return undefined; }
  }
  const match = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(path);
  return match ? { slug: `${match[1]}/${match[2]}`.toLowerCase() } : {};
}

/** GitHub URLs become lower-case owner/name; other URLs and paths keep their case. */
export function repoSlug(url: string): string {
  return githubDestination(url)?.slug ?? url.trim().replace(/\/$/, "").replace(/\.git$/, "");
}

export function sameRepo(a: string, b: string): boolean {
  if (!a || !b) return false;
  const githubA = githubDestination(a), githubB = githubDestination(b);
  return githubA || githubB ? Boolean(githubA?.slug && githubB?.slug && githubA.slug === githubB.slug) : repoSlug(a) === repoSlug(b);
}

/**
 * The engine repository updates come from: FACTLOOM_UPSTREAM when set (an organization's own fork,
 * or a test), else tools/package.json `repository.url`.
 */
export function upstreamUrl(): string {
  if (process.env.FACTLOOM_UPSTREAM) return process.env.FACTLOOM_UPSTREAM;
  const pkg = JSON.parse(readFileSync(join(engineRoot(), "tools", "package.json"), "utf8")) as { repository?: { url?: string } | string };
  const url = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  if (!url) throw new Error("tools/package.json has no repository.url");
  return url;
}

export type PushGuardReadiness = { state: "on" | "off" | "unverified"; detail: string; fix?: string; hooksPath?: string };

/** Check only the standard checkout hook. Never execute it or infer protection from external configuration. */
export function pushGuardReadiness(root: string): PushGuardReadiness {
  // The general Git helper trims output, but whitespace can identify a different directory.
  const raw = (args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    return r.status === 0 && !r.error ? r.stdout : undefined;
  };
  const configured = raw(["config", "--null", "--get", "core.hooksPath"]);
  const hooksPath = configured?.at(-1) === 0 ? configured.subarray(0, -1).toString("utf8") : undefined;
  const report = (state: PushGuardReadiness["state"], detail: string, fix?: string): PushGuardReadiness =>
    ({ state, detail, fix, hooksPath });
  const off = (detail: string, fix: string) => report("off", `off: ${detail}`, fix);
  if (!configured?.equals(Buffer.from(".githooks\0"))) {
    return off("core.hooksPath is not .githooks; other hooks were not inspected", "run ./resumes setup for the standard checkout hook");
  }
  const top = raw(["rev-parse", "--show-toplevel"]);
  const noWorktree = () => off("Git did not report a worktree for .githooks", "run from the Git checkout");
  if (top?.at(-1) !== 0x0a) return noWorktree();
  const pathBytes = top.subarray(0, process.platform === "win32" && top.at(-2) === 0x0d ? -2 : -1);
  const worktree = pathBytes.toString("utf8");
  if (!isAbsolute(worktree) || !pathBytes.equals(Buffer.from(worktree))) return noWorktree();

  const name = ".githooks/pre-push";
  const directory = join(worktree, ".githooks");
  const path = join(directory, "pre-push");
  const restore = `restore the tracked ${name} file from your checkout`;
  const missing = () => off(`${name} is missing`, restore);
  try {
    if (lstatSync(directory).isSymbolicLink()) {
      return report("unverified", "configured: .githooks is a symlink; the standard directory was not verified", "restore the standard .githooks directory from your checkout");
    }
    const hook = lstatSync(path);
    if (hook.isSymbolicLink()) return report("unverified", `configured: ${name} is a symlink; the standard file was not verified`, restore);
    if (!hook.isFile()) return off(`${name} is not a regular file`, restore);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return missing();
    return off(`could not inspect ${name}`, `check file access to ${name} before pushing`);
  }
  // Git for Windows invokes the shell script by its shebang. X_OK cannot verify that on Windows.
  if (process.platform === "win32") {
    const tracked = raw(["cat-file", "blob", "HEAD:" + name]);
    try {
      // Older clones can retain CRLF until the next checkout of the LF-pinned hook.
      const script = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
      if (tracked?.equals(Buffer.from(script)) && script.startsWith("#!/bin/sh\n")
        && script.endsWith(' guard pre-push "$1" "$2"\n')) {
        return report("on", `on: ${name} is configured and matches the tracked Git for Windows shell hook (not run)`);
      }
    } catch {
      return off(`could not read ${name}`, restore);
    }
    return report("unverified", `configured: ${name} does not match the tracked shell guard`, restore);
  }
  try {
    accessSync(path, constants.X_OK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return missing();
    if (code === "EACCES" || code === "EPERM") return off(`${name} is not executable`, `run chmod +x ${name}`);
    return off(`could not verify executable access to ${name}`, `check file access to ${name} before pushing`);
  }
  return report("on", `on: ${name} is configured and executable (not run)`);
}

export type Remote = { name: string; fetch: string; push: string };

export function remotes(cwd: string): Remote[] {
  const out = new Map<string, Remote>();
  for (const line of git(["remote", "-v"], cwd).out.split("\n").filter(Boolean)) {
    const m = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
    if (!m) continue;
    const r = out.get(m[1]) ?? { name: m[1], fetch: "", push: "" };
    r[m[3] as "fetch" | "push"] = m[2];
    out.set(m[1], r);
  }
  return [...out.values()];
}

/** The remote whose fetch URL is the public engine, if any. */
export const upstreamRemote = (cwd: string): Remote | undefined => remotes(cwd).find((r) => sameRepo(r.fetch, upstreamUrl()));

/** A GitHub repository's visibility ("PUBLIC", "PRIVATE", "INTERNAL"), or undefined when gh cannot tell. */
export function visibility(url: string, cwd: string): string | undefined {
  const slug = githubDestination(url)?.slug;
  if (!slug) return undefined;
  const r = gh(["repo", "view", slug, "--json", "visibility", "-q", ".visibility"], cwd);
  return r.ok && r.out ? r.out.toUpperCase() : undefined;
}

/** The chosen private destination; GitHub visibility is still verified at each push. */
export const PRIVATE_REMOTE_KEY = "factloom.privateRemote";

/**
 * The git config key, one value per path, naming people's private copies whose profiles the push
 * guard checks an engine checkout's pushes against (an engine checkout has no profiles of its own).
 */
export const PRIVATE_COPY_KEY = "factloom.privateCopy";

/** The private copies this checkout names (factloom.privateCopy) that exist on this machine. */
export function privateCopies(cwd: string): string[] {
  return git(["config", "--type=path", "--get-all", PRIVATE_COPY_KEY], cwd).out.split("\n").map((s) => s.trim()).filter((p) => p && existsSync(p));
}

/** The git config key marking a checkout for working on the engine itself (`./resumes setup --engine`). */
export const ROLE_KEY = "factloom.role";

/** The push URL of the engine remote in a person's copy, so nothing is ever pushed to it. */
export const DISABLED_PUSH = "no-push--the-engine-takes-changes-through-pull-requests";

/** Names tried, in order, for the engine remote; the first one not already in use is taken. */
const ENGINE_REMOTE_NAMES = ["upstream", "factloom", "factloom-engine"];

/** A name for the engine remote that this checkout does not use yet, or undefined. */
export function freeRemoteName(cwd: string): string | undefined {
  const taken = new Set(remotes(cwd).map((r) => r.name));
  return ENGINE_REMOTE_NAMES.find((n) => !taken.has(n));
}

/**
 * The remote to update from: the one whose fetch URL is the engine, else a new fetch-only one under a
 * free name. A remote that points anywhere else is never changed.
 */
export function ensureUpstreamRemote(cwd: string): { remote: Remote; added?: string } | { error: string } {
  const existing = upstreamRemote(cwd);
  if (existing) return { remote: existing };
  const name = freeRemoteName(cwd);
  if (!name) return { error: `remotes named ${ENGINE_REMOTE_NAMES.join(", ")} already point elsewhere; add the engine yourself: git remote add <name> ${upstreamUrl()}` };
  const added = git(["remote", "add", "-t", "main", name, upstreamUrl()], cwd);
  if (added.ok) git(["remote", "set-url", "--push", name, DISABLED_PUSH], cwd);
  const remote = upstreamRemote(cwd);
  if (!added.ok || !remote) return { error: `could not add the engine as remote ${name}: ${added.err || "unknown error"}` };
  return { remote, added: name };
}

/** Paths under people/ and custom/ that the public engine itself ships (and so may be pushed anywhere). */
export const ENGINE_OWNED_DATA = new Set(["people/.gitkeep", "custom/README.md"]);

/** Paths a commit range touches under people/ or custom/, beyond the files the engine itself ships. Throws when git cannot tell. */
export function dataPathsIn(range: string[], cwd: string): string[] {
  const r = git(["log", "--format=", "--name-only", ...range, "--", "people", "custom"], cwd);
  if (!r.ok) throw new Error(`git could not list the changed files (${r.err.split("\n")[0]})`);
  return [...new Set(r.out.split("\n").map((s) => s.trim()).filter((p) => p && !ENGINE_OWNED_DATA.has(p)))].sort();
}
