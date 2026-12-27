import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Command } from "../lib/command.ts";
import { peek } from "../lib/frontmatter.ts";
import { githubDestination, PRIVATE_REMOTE_KEY, pushGuardReadiness, remotes, repoSlug, ROLE_KEY, sameRepo, upstreamRemote, upstreamUrl, visibility } from "../lib/git.ts";
import { engineRoot } from "../lib/layers.ts";
import { dropWaiting } from "../lib/intake.ts";
import { findByType, listPeople, personDir, personDocs, rel, repoRoot } from "../lib/repo.ts";
import { listVariants, loadVariant } from "../render/spec.ts";
import { loadTheme } from "../render/theme.ts";
import { missingFonts } from "./themes.ts";

/** `fatal` checks make doctor exit non-zero; `note` lines are information, not problems. */
type Check = { name: string; ok: boolean; detail: string; fix?: string; fatal?: boolean; note?: boolean };

/** People with a profile that is not marked `example: true`. */
const realPeople = (root: string): string[] =>
  listPeople(root).filter((p) => personDocs(p, "profile", root).some((f) => peek(f)?.example !== true));

function which(cmd: string): boolean {
  try {
    // The POSIX launcher already requires /bin/sh, but an external which is optional.
    const probe = process.platform === "win32"
      ? spawnSync("where", [cmd], { stdio: "ignore" })
      : spawnSync("/bin/sh", ["-c", 'command -v "$1"', "resumes-doctor", cmd], { stdio: "ignore" });
    return probe.status === 0;
  } catch {
    return false;
  }
}

function nodeAtLeast(major: number, minor: number): boolean {
  const m = /^v?(\d+)\.(\d+)/.exec(process.version);
  if (!m) return false;
  const [maj, min] = [Number(m[1]), Number(m[2])];
  return maj > major || (maj === major && min >= minor);
}

function run(cmd: string, args: string[], cwd?: string): { ok: boolean; stdout: string } {
  try {
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
    return { ok: r.status === 0, stdout: (r.stdout ?? "").trim() };
  } catch {
    return { ok: false, stdout: "" };
  }
}

/** `doctor`: environment, privacy, and font checks. Unverified hosted destinations for real people's data are fatal. */
const command: Command = {
  name: "doctor",
  summary: "Check the environment, the push guard, privacy of your repository, and fonts your themes need",
  usage: "resumes doctor",
  run() {
    const root = repoRoot();
    const checks: Check[] = [];

    const nodeOk = nodeAtLeast(22, 18);
    checks.push({ name: "node", ok: nodeOk, detail: process.version, fix: "install Node >= 22.18 (https://nodejs.org)" });

    const modulesOk = existsSync(join(engineRoot(), "tools", "node_modules"));
    checks.push({ name: "tools/node_modules", ok: modulesOk, detail: modulesOk ? "present" : "missing", fix: "run `npm install` in tools/" });

    const sofficeOk = existsSync("/usr/bin/soffice") || which("soffice");
    checks.push({ name: "soffice", ok: sofficeOk, detail: sofficeOk ? "found" : "not found", fix: "install LibreOffice for PDF output" });

    const pandocOk = which("pandoc");
    checks.push({ name: "pandoc", ok: pandocOk, detail: pandocOk ? "found" : "not found", fix: "install pandoc" });

    const pdftotextOk = which("pdftotext");
    checks.push({ name: "pdftotext", ok: pdftotextOk, detail: pdftotextOk ? "found" : "not found", fix: "install poppler-utils" });

    const guard = pushGuardReadiness(root);
    const hookLabel = guard.hooksPath === ".githooks" ? guard.hooksPath : JSON.stringify(guard.hooksPath);
    checks.push({
      name: "git hooks path", ok: which("git"),
      detail: hookLabel !== undefined ? `core.hooksPath=${hookLabel}` : "not set (using .git/hooks)",
      fix: "install git",
    });

    const gh = run("gh", ["auth", "status"]);
    checks.push({ name: "gh auth status", ok: gh.ok, detail: gh.ok ? "logged in" : "not logged in (or gh not installed)", fix: "run `gh auth login`, or install the GitHub CLI" });

    const himalayaOk = which("himalaya");
    checks.push({
      name: "himalaya (optional, email)", ok: himalayaOk, detail: himalayaOk ? "found" : "not found",
      fix: "mail can also come through the host's mail connector or plugin, a webmail tab signed in to the agent's browser, or a mail MCP server; for a command-line route, install himalaya: https://github.com/pimalaya/himalaya",
    });

    // Privacy: real people's data belongs only in a private repository.
    const people = realPeople(root);
    const inGit = run("git", ["rev-parse", "--is-inside-work-tree"], root).ok;
    if (inGit) {
      if (run("git", ["config", "--get", ROLE_KEY], root).stdout === "engine") {
        checks.push({ name: "checkout", ok: true, note: true, detail: "for working on factloom itself (docs/repository.md, \"Working on the engine\")" });
      }
      checks.push({ name: "push guard", ok: guard.state === "on", note: guard.state === "unverified", detail: guard.detail, fix: guard.fix });
      const up = upstreamRemote(root);
      checks.push(up
        ? { name: "engine remote", ok: true, note: true, detail: `${up.name} → ${repoSlug(up.fetch)} (updates: ./resumes update)` }
        : { name: "engine remote", ok: false, detail: "none", fix: "run ./resumes setup (adds it for ./resumes update)" });
      const origin = remotes(root).find((r) => r.name === "origin");
      if (people.length && origin) {
        const destination = origin.push || origin.fetch;
        const isEngine = sameRepo(destination, upstreamUrl());
        const hosted = Boolean(githubDestination(destination));
        const vis = isEngine ? "PUBLIC" : hosted ? visibility(destination, root) : undefined;
        const allowed = run("git", ["config", "--get", PRIVATE_REMOTE_KEY], root).stdout;
        const trusted = Boolean(allowed && sameRepo(allowed, destination));
        const privateDestination = !isEngine && (hosted ? vis === "PRIVATE" : trusted);
        const where = `origin push destination (${repoSlug(destination)})`;
        checks.push({
          name: "privacy", ok: privateDestination, fatal: !privateDestination,
          detail: `${where} is ${isEngine ? "the public engine" : vis ? vis.toLowerCase() : hosted ? "not verifiable as private (GitHub CLI unavailable or visibility unknown)" : trusted ? "manually trusted as private (outside GitHub)" : "not verified as private"}; people/ holds ${people.length} real person(s)`,
          fix: isEngine ? "this push destination is the public engine: run ./resumes setup --private-repo <name>" : hosted ? "verify this push destination is PRIVATE on GitHub and that the GitHub CLI can read its visibility before pushing" : "verify this destination is private, then run ./resumes guard allow origin --force",
        });
        checks.push({ name: "private data remote", ok: trusted, detail: trusted ? repoSlug(allowed) : allowed ? `${repoSlug(allowed)} does not match origin's push destination` : "not set", fix: "./resumes guard allow origin (after verifying origin's push destination is private)" });
      }
    }

    // A password file left behind after a session ends.
    for (const p of listPeople(root)) {
      for (const file of findByType(personDir(p, root), "session-credentials")) {
        checks.push({ name: "session credentials", ok: true, note: true, detail: `${rel(file, root)} holds a password for one session`, fix: "./resumes credentials clear once that session is over" });
      }
    }

    // Fonts the themes in use need, so PDFs made here look as designed.
    const fontNotes = new Map<string, string>();
    for (const p of listPeople(root)) {
      for (const v of (() => { try { return listVariants(p, root); } catch { return []; } })()) {
        try {
          const variant = loadVariant(p, v, root);
          for (const m of missingFonts(loadTheme(variant.theme, root, { person: p, overrides: variant.style }))) fontNotes.set(m.font, m.substitute);
        } catch { /* a broken variant is check's to report */ }
      }
    }
    const waiting = dropWaiting(null, root).length;
    if (waiting) checks.push({ name: "drop/", ok: true, note: true, detail: `${waiting} file(s) waiting to be imported`, fix: "./resumes import --person <slug>" });
    if (fontNotes.size) checks.push({ name: "theme fonts", ok: true, note: true, detail: [...fontNotes].map(([f, s]) => `${f} not installed (PDFs use ${s})`).join("; "), fix: "install the fonts for PDFs that match the design" });

    for (const c of checks) console.log(`${c.note ? "[NOTE]   " : c.ok ? "[OK]     " : c.fatal ? "[DANGER] " : "[MISSING]"} ${c.name}: ${c.detail}${(!c.ok || c.note) && c.fix ? ` — fix: ${c.fix}` : ""}`);
    return nodeOk && !checks.some((c) => c.fatal && !c.ok) ? 0 : 1;
  },
};
export default command;
