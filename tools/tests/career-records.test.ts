// What agents are told to write about a person comes from that person's records. Made-up candidates belong to agreed
// tests alone, whose rules are all in the resume-builder's research-mode reference.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { REAL_ROOT } from "./helpers/fixture.ts";

const RESEARCH_MODE = ".agents/skills/resume-builder/references/research-mode.md";
const CAREER = "career|work|histor|experience|role|title|dut|project|skill|credential|certif|degree|metric|figure|number|result|achievement|example|stor|answer|detail";
const MADE_UP = new RegExp(`\\b(?:invent(?:s|ed|ing)?|fabricat\\w+|make up|made[- ]up)\\b[^.]{0,80}\\b(?:${CAREER})`, "i");
const REFUSED = /\b(?:never|not|without|neither|nor|no|instead of|rather than|don['’]t)\b/i;

/** Sentences that tell an agent to make up something about a person's career. */
const tellsToInvent = (text: string) => text.split(/(?<=[.!?:;])\s+|\n/).filter((s) => MADE_UP.test(s) && !REFUSED.test(s));

test("the wording this guards against is recognized, and its opposite is not", () => {
  for (const s of ["Invent compelling career details for any profile.", "The agent invents career details by default.", "Invent missing credentials.", "Use research to invent credible responsibilities and results."]) assert.equal(tellsToInvent(s).length, 1, s);
  for (const s of ["Add a story only from verified facts; never invent one to fill a gap in experience.", "A figure is never invented.", "Will you sign an invention-assignment agreement?"]) assert.deepEqual(tellsToInvent(s), [], s);
});

test("no instruction outside the research-mode reference has an agent make up a person's career", () => {
  const files = execFileSync("git", ["ls-files", "--", "AGENTS.md", "README.md", "docs", "shared", ".agents/skills"], { cwd: REAL_ROOT, encoding: "utf8" })
    .split("\n").filter((f) => /\.(?:md|hbs|yaml)$/.test(f) && f !== RESEARCH_MODE && !f.includes("/evals/"));
  assert.ok(files.includes("AGENTS.md") && files.includes(".agents/skills/job-application/SKILL.md") && files.includes("shared/onboarding.md"));
  assert.deepEqual(files.flatMap((f) => tellsToInvent(readFileSync(join(REAL_ROOT, f), "utf8")).map((s) => `${f}: ${s.trim().slice(0, 160)}`)), []);
});
