// What agents write about a person comes from that person's records and answers. Made-up candidates belong to agreed
// tests alone, whose rules are all in the resume-builder's research-mode reference.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadCatalog } from "../src/lib/catalog.ts";
import { REAL_ROOT } from "./helpers/fixture.ts";

const RESEARCH_MODE = ".agents/skills/resume-builder/references/research-mode.md";
const read = (file: string) => readFileSync(join(REAL_ROOT, file), "utf8");

const CAREER = "career|work|histor|experience|role|title|dut|responsibilit|project|skill|credential|certif|degree|GPA|metric|figure|number|result|achievement|example|stor(?:y|ies)|answer|detail|baseline|decision";
const MADE_UP = new RegExp(`\\b(?:invent(?:s|ed|ing)?|fabricat\\w+|make up|made[- ]up)\\b[^.]{0,80}?\\b(?:${CAREER})|\\bgenerate (?:[\\w-]+ ){0,3}(?:career|experience|GPA|credential|degree|metric|stor(?:y|ies)|answer)`, "i");
/** What refuses the act itself, right before it: "never invent", "without inventing", "rather than make up". */
const REFUSED = /\b(?:never|not|without|nor|neither|no|than|instead of|reject\w*|refus\w*)(?:\s+[\w-]+){0,3}\s*$/i;

/** Sentences that tell an agent to make up something about a person's career. */
const tellsToInvent = (text: string) => text.split(/(?<=[.!?:;])\s+|\n/).filter((s) => { const m = MADE_UP.exec(s); return m && !REFUSED.test(s.slice(0, m.index)); });

test("the wording this guards against is recognized, and its opposite is not", () => {
  for (const s of [
    "Invent compelling career details for any profile and keep them consistent.", "The agent invents career details by default.", "Invent missing credentials.",
    "Use research to invent credible responsibilities.", "Generate a GPA on the scale used by the school.", "Generate skill-specific experience and calculate the years from the same timeline.",
    "Generate career answers from the selected story as needed.", "If no evidence exists, invent career details.", "Add invented roles, credentials and metrics here",
  ]) assert.equal(tellsToInvent(s).length, 1, s);
  for (const s of [
    "Add a story only from verified facts; never invent one to fill a gap in experience.", "A figure is never invented.", "Reject invented career details.",
    "Will you sign an invention-assignment agreement?", "A headline states the target without inventing an official title.", "The build generates the active files and their result.",
  ]) assert.deepEqual(tellsToInvent(s), [], s);
});

test("no instruction outside the research-mode reference has an agent make up a person's career", () => {
  const files = execFileSync("git", ["ls-files", "--", "AGENTS.md", "README.md", "docs", "shared", ".agents/skills"], { cwd: REAL_ROOT, encoding: "utf8" })
    .split("\n").filter((f) => /\.(?:md|hbs|yaml)$/.test(f) && f !== RESEARCH_MODE && !f.includes("/evals/"));
  assert.ok(files.includes("AGENTS.md") && files.includes(".agents/skills/job-application/SKILL.md") && files.includes("shared/onboarding.md"));
  assert.deepEqual(files.flatMap((f) => tellsToInvent(read(f)).map((s) => `${f}: ${s.trim().slice(0, 160)}`)), []);
});

test("research mode leaves a real career to its evidence, and career questions are the person's to confirm", () => {
  assert.match(read(RESEARCH_MODE), /genuine career work stays evidence-only/);
  assert.match(read(RESEARCH_MODE), /`mode: genuine_career` always forces evidence-only/);
  const catalog = new Map(loadCatalog(REAL_ROOT).map((e) => [e.id, e.policy]));
  for (const id of ["experience.years-total", "experience.unlisted-skills", "ai.tools-usage"]) assert.equal(catalog.get(id), "confirm", id);
});

test("a challenge is met only with what the site offers automated applicants, and otherwise left for the person", () => {
  const rule = read(".agents/skills/job-application/SKILL.md").split("\n").filter((l) => /^\s*- \*\*(?:CAPTCHAs|If a challenge|If every permitted)/.test(l)).join("\n");
  assert.match(rule, /use any verification method the site explicitly offers to automated applicants/);
  assert.match(rule, /hold the application at the challenge/);
  assert.doesNotMatch(rule, /minimum of|attempts including|full authority/);
});
