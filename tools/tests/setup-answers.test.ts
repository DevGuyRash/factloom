// The onboarding is shared, and an agent's setup changes only the answers it names. Private ones stay out of Git.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { sessionAnswers } from "../src/lib/workers.ts";
import { REAL_ROOT, verifyFixtureApplication } from "./helpers/fixture.ts";
import { answer, find, lapse, PERSON, set, setups, start, work } from "./helpers/setups.ts";

test("a setup answers only what differs: in place of the shared answer, beside it, or alone", setups((ctx) => {
  const { as, read } = ctx;
  answer(as, "prefs.constraints", "No night shifts");
  answer(as, "comp.minimum", "$60,000");
  set(as, "ap", "--answer", "comp.minimum=$25 an hour", "--answer", "prefs.constraints+=No travel");
  set(as, "ap", "--answer", "prefs.constraints+=No weekends");
  assert.match(find(as, "ap", "comp.minimum"), /answer: \$25 an hour/);
  assert.match(find(as, "ap", "prefs.constraints"), /answer: No night shifts; and for this worker: No travel; No weekends/);
  assert.match(find(as, "extra", "prefs.constraints"), /answer: No night shifts$/);
  assert.match(find(as, null, "comp.minimum", { RESUMES_WORKER: "ap" }), /\$25 an hour/, "however the agent is named");

  // What the person tells everyone reaches it, with its own part kept.
  assert.match(as("ap", ["onboarding", "answer", "prefs.constraints", "No defense work"]).out, /every worker's answer; ap still adds its own to it/);
  assert.match(find(as, "ap", "prefs.constraints"), /answer: No defense work; and for this worker: No travel; No weekends/);
  assert.match(as("ap", ["onboarding", "answer", "comp.minimum", "$70,000"], 2).err, /worker ap has its own answer/);
  set(as, "ap", "--answer", "comp.minimum=", "--answer", "prefs.constraints+=");
  assert.match(find(as, "ap", "comp.minimum"), /answer: \$60,000/);
  assert.doesNotMatch(read("workers/ap.md"), /answers|also/);

  // A question the catalog lacks comes in with the answer of the one that needs it.
  assert.match(as(null, ["worker", "set", "ap", "--answer", "tools.ledger=Yes"], 1).err, /add it in the same command with --ask/);
  assert.match(as(null, ["worker", "set", "ap", "--answer", "tools.one=1", "--answer", "tools.two=2", "--ask", "Both?"], 1).err, /--ask words one new question/);
  as(null, ["worker", "set", "ap", "--resumes", "missing", "--answer", "tools.ledger=Yes, daily", "--ask", "Have you used a ledger system?"], 1);
  assert.ok(!existsSync(join(ctx.fx.root, "custom/onboarding.md")), "a rejected setup adds no shared question");
  set(as, "ap", "--answer", "tools.ledger=Yes, daily", "--ask", "Have you used a ledger system?");
  assert.match(find(as, "ap", "tools.ledger"), /answer: Yes, daily/);
  assert.doesNotMatch(as("extra", ["onboarding", "find", "tools ledger"]).out + read("session.local.md"), /Yes, daily/, "the question is everyone's, the answer is not");
  assert.ok(!existsSync(join(ctx.fx.root, PERSON, "inbox.md")), "nor is it kept for every application");

  // Adding to an answer of its own keeps what stood there, and what it does by default is its own too.
  set(as, "ap", "--answer", "prefs.constraints=No travel", "--answer", "prefs.pace=1 per day");
  set(as, "ap", "--answer", "prefs.constraints+=No weekends");
  assert.match(find(as, "ap", "prefs.constraints"), /answer: No travel; No weekends$/);
  assert.match(as("extra", ["onboarding"]).out, /^ {2}prefs\.pace: /m);
  assert.doesNotMatch(as("ap", ["onboarding"]).out, /^ {2}prefs\.pace: /m);
}));

test("an essential question answered only in a setup is settled for that agent and open for the rest", setups((ctx) => {
  const { fx, as, read } = ctx;
  fx.write(`${PERSON}/answers.md`, read("answers.md").replace(/### comp\.minimum\n(?:- .*\n?)+/, ""));
  rmSync(join(fx.root, PERSON, "session.local.md"));
  as(null, ["onboarding", "start"]);
  set(as, "ap", "--answer", "comp.minimum=$25 an hour");
  const open = (worker: string | null) => /comp\.minimum:/.test(as(worker, ["onboarding"]).out.split("open essential questions")[1].split("other open core")[0]);
  assert.deepEqual([open("ap"), open(null)], [false, true]);
  const send = (worker: string, name: string, expected: number) => as(worker, ["app", "submitting", start(ctx, worker, name), "--no-resume", "none", "--no-letter", "none"], expected);
  send("ap", "acme", 0);
  assert.match(send("extra", "beta", 1).err, /essential onboarding answers are open \(comp\.minimum\)/);
}));

test("private answers and the words about them stay out of Git and out of what the commands print", setups((ctx) => {
  const { fx, as, read } = ctx, SECRET = /73125|home@example\.com/;
  copyFileSync(join(REAL_ROOT, ".gitignore"), join(fx.root, ".gitignore"));
  execFileSync("git", ["init", "-q", "--template="], { cwd: fx.root });
  for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["commit.gpgsign", "false"]]) execFileSync("git", ["config", k, v], { cwd: fx.root });
  const saved = () => execFileSync("git", ["ls-files", "--others", "--cached", "--exclude-standard"], { cwd: fx.root, encoding: "utf8" }).split("\n").filter(Boolean);
  const nothingSaved = (when: string) => { for (const f of saved()) assert.doesNotMatch(readFileSync(join(fx.root, f), "utf8"), SECRET, `${f}, ${when}`); };

  // The words come first here, before anything says that the answer is private.
  set(as, "ap", "--words", "For this one at least 73125");
  let shown = set(as, "ap", "--private", "--answer", "comp.minimum=73125", "--answer", "accounts.email=home@example.com");
  assert.match(shown.out, /Git's history may still hold them/);
  nothingSaved("the words before the answer");
  shown = { out: shown.out + set(as, "ap", "--words", "Make that 73125 exactly", "--browser", "Edge").out, err: "" };
  shown.out += set(as, "ap", "--private", "--answer", "prefs.constraints+=Nothing under 73125").out;
  nothingSaved("the words after the answer");
  assert.ok(saved().some((f) => f.endsWith("workers/ap.md")) && !saved().some((f) => f.includes("ap.local")), saved().join(", "));
  const kept = read("workers/ap.local.md");
  for (const words of ["For this one at least 73125", "Make that 73125 exactly", "Nothing under 73125"]) assert.match(kept, new RegExp(words));
  const dirRun = as("ap", ["app", "new", "--company", "Acme", "--role", "Clerk", "--url", "https://jobs.example/acme"]);
  for (const r of [shown, as(null, ["worker"]), as("ap", ["run", "start"]), dirRun, as("ap", ["onboarding"])]) assert.doesNotMatch(r.out + r.err, SECRET);
  assert.match(shown.out, /private, read it there and write only the ids in records: people\/pat-lee\/workers\/ap\.local\.md \(its own answer to comp\.minimum, its own answer to accounts\.email, the person's words for it, its own answer to prefs\.constraints\)/);
  assert.match(find(as, "ap", "comp.minimum"), /answered \(private; read it from people\/pat-lee\/workers\/ap\.local\.md\)/);
  assert.doesNotMatch(as(null, ["worker"]).out, /ap\.local applies/, "the private file is no agent of its own");

  // The form's answers go in the record, which Git keeps, by id. Whoever records them.
  const dir = dirRun.out.trim();
  verifyFixtureApplication(fx.root, dir);
  const form = join(fx.root, "form.local.txt");
  const hold = (worker: string | null, text: string, expected: number) => { writeFileSync(form, text); return as(worker, ["app", "hold", dir, "--kind", "site", "--reason", "down", "--tried", "reload", "--no-log", "--answers", form], expected).err; };
  for (const text of ["Minimum pay? $73,125 (comp.minimum)", "Email? home@example.com (profile)"]) for (const worker of ["ap", null]) assert.match(hold(worker, text, 1), /private: write \S+ alone in its place/);
  assert.match(as("ap", ["app", "submit", dir, "--answers", form], 1).err, /comp\.minimum alone|accounts\.email alone/, "nor with the submission");
  hold("ap", "Minimum pay? (comp.minimum)\nIs 73125 a number? Yes (person)", 0);
  assert.match(readFileSync(join(fx.root, dir, "record.md"), "utf8"), /Minimum pay\? \(comp\.minimum\)/);
  writeFileSync(join(fx.root, dir, "record.md"), readFileSync(join(fx.root, dir, "record.md"), "utf8").replace("Is 73125 a number", "Is this a number"));
  nothingSaved("the form's answers");
  assert.match(as(null, ["worker", "set", "ap", "--private", "--answer", "prefs.min-fit=60"], 1).err, /a setting that score prints/);

  // Given as private from the start, nothing of it is in Git's history either.
  set(as, "eb", "--private", "--answer", "comp.minimum=88431", "--words", "At least 88431 for this one");
  set(as, "eb", "--words", "Really 88431");
  as(null, ["checkpoint"]);
  const history = execFileSync("git", ["log", "-p", "--all"], { cwd: fx.root, encoding: "utf8" });
  assert.match(history, /workers\/eb\.md/);
  assert.doesNotMatch(history, /88431/);

  // On another computer the setup is there without them: the agent stops rather than use the shared ones.
  const before = readdirSync(join(fx.root, PERSON, "applications"));
  rmSync(join(fx.root, PERSON, "workers/ap.local.md"));
  for (const args of [["run", "start"], ["queue", "next"], ["onboarding", "find", "comp minimum"], ["app", "new", "--company", "Beta", "--role", "Clerk", "--url", "https://jobs.example/beta"]]) {
    assert.match(as("ap", args, 1).err, /keeps private is not on this computer \(comp\.minimum, accounts\.email, words, prefs\.constraints\)/, args.join(" "));
  }
  assert.deepEqual(readdirSync(join(fx.root, PERSON, "applications")), before);
  assert.match(as(null, ["worker"]).out, /ap applies in Edge/);
  as("extra", ["run", "start"]);
  rmSync(join(fx.root, PERSON, "workers/eb.local.md"));
  set(as, "eb", "--private", "--answer", "comp.minimum=88431");
  assert.match(as("eb", ["run", "start"], 1).err, /not on this computer \(words\)/, "what the person said counts as much as an answer");
  set(as, "ap", "--answer", "comp.minimum=73125", "--answer", "accounts.email=home@example.com", "--answer", "prefs.constraints=", "--words", "73125, as I said");
  nothingSaved("given again without saying they are private");
  assert.match(find(as, "ap", "comp.minimum"), /answered \(private/, "still private without saying so again");
  as(null, ["worker", "remove", "ap"]);
  assert.ok(!existsSync(join(fx.root, PERSON, "workers/ap.local.md")));
}));

test("a hold waits on the answer its own agent goes by", setups((ctx) => {
  const { as } = ctx;
  answer(as, "availability.start", "In two weeks");
  set(as, "ap", "--answer", "availability.start=Soon");
  const hold = (worker: string, name: string) => {
    const dir = start(ctx, worker, name);
    as(worker, ["app", "hold", dir, "--kind", "answer", "--waits", "availability.start", "--reason", "needs a date", "--tried", "the form", "--unsettled", "an exact date"]);
  };
  hold("ap", "acme");
  hold("extra", "beta");
  assert.doesNotMatch(work(as, "ap") + work(as, "extra"), /acme|beta/);
  const shared = answer(as, "availability.start", "2030-04-11").out;
  assert.match(shared, /frees 1 held application/);
  assert.match(work(as, "extra"), /beta/);
  assert.doesNotMatch(work(as, "ap"), /acme/, "that date is not this one's");
  assert.match(set(as, "ap", "--answer", "availability.start=2030-03-11").out, /frees 1 held application\(s\) waiting on availability\.start; queue next hands them out: \S*acme/);
  assert.match(work(as, "ap"), /acme/);

  // Passed on by its resume, it goes by the answers of the one that took it, not of another with that resume.
  set(as, "dev", "--resumes", "engineer", "--private", "--answer", "comp.minimum=73125");
  set(as, "other", "--resumes", "engineer", "--answer", "availability.start=Later");
  const dir = start(ctx, "ap", "gamma");
  as("ap", ["score", dir, "--resume", "engineer", "--fit", "must_haves=3/4"]);
  lapse(ctx);
  as("dev", ["queue", "start", dir]);
  answer(as, "availability.start", "Soon again");
  const held = ["app", "hold", dir, "--kind", "answer", "--waits", "availability.start", "--reason", "needs a date", "--tried", "the form", "--unsettled", "an exact date"], form = ctx.fx.write("form.local.txt", "Minimum pay? 73125 (comp.minimum)");
  for (const worker of [null, "dev"]) assert.match(as(worker, [...held, "--no-log", "--answers", form], 1).err, /worker dev keeps its answer to comp\.minimum private/);
  as("dev", held);
  assert.doesNotMatch(set(as, "other", "--answer", "availability.start=2030-01-01").out, /gamma/);
  assert.doesNotMatch(set(as, "ap", "--answer", "availability.start=2030-12-12").out, /gamma/);
  assert.match(set(as, "dev", "--answer", "availability.start=2030-09-10").out, /frees 1 held application\(s\).*gamma/);
  assert.match(work(as, "dev"), /gamma/);
}));

test("a worker's own answers follow the catalog's policies, and a question it does not have is confirmed", setups(({ as, fx }) => {
  const q = "Have you calibrated a lunar lidar?";
  set(as, "blue", "--answer", "experience.lunar-lidar=On two missions", "--ask", q,
    "--answer", "experience.years.optics=4", "--answer", "ai.tools-usage+=Review simulated scans", "--answer", "documents.additional=Sample");
  assert.match(as("blue", ["onboarding", "find", q]).out, /experience\.lunar-lidar \(confirm, .*answer: On two missions/);
  assert.match(as("red", ["onboarding", "find", q]).out, /experience\.lunar-lidar \(confirm, .*no answer yet/);
  const effective = sessionAnswers("pat-lee", fx.root, "blue");
  for (const [id, policy] of [["experience.lunar-lidar", "confirm"], ["experience.years.optics", "auto"], ["ai.tools-usage", "confirm"], ["documents.additional", "ask"]]) assert.equal(effective.get(id)?.policy, policy, id);
  set(as, "blue", "--answer", "experience.lunar=Three missions", "--ask", "Have you worked on the Moon?");
  assert.match(find(as, "blue", "experience.lunar"), /\(confirm, .*Three missions/);
  const catalog = join(fx.root, "custom/onboarding.md");
  const before = readFileSync(catalog, "utf8");
  assert.doesNotMatch(before, /On two missions|experience\.years\.optics/);
  as(null, ["worker", "set", "blue", "--answer", "experience.shuttle=Yes", "--ask", "Shuttle work?", "--answer", "consent.standing-approval=Yes"], 1);
  assert.equal(readFileSync(catalog, "utf8"), before);
  assert.equal(sessionAnswers("pat-lee", fx.root, "blue").get("experience.shuttle"), undefined);
  as(null, ["onboarding", "answer", "experience.lunar-rover", "Three missions", "--ask", "Rover work?"]);
  assert.match(find(as, null, "experience.lunar-rover"), /\(confirm, .*Three missions/);

  // What the person decided for skills their records lack also governs the next new career question.
  for (const [policy, id] of [["ask", "skills.optics"], ["person", "skills.welding"]]) {
    fx.write("custom/onboarding.md", `${before}\n### experience.unlisted-skills\n- Ask: How to handle new skills?\n- Policy: ${policy}\n`);
    set(as, "blue", "--answer", `${id}=Some`, "--ask", `Which ${id}?`);
    assert.match(find(as, "blue", id), new RegExp(`\\(${policy}, .*Some`));
  }
}));

test("answers an agent made up under earlier rules are asked again, and what the person said stays", setups(({ as, fx, read }) => {
  const kept = "### experience.years-total\n- Answer: 9\n- Policy: auto\n- Confirmed: 2026-01-02\n";
  const session = (years: string) => `---\ntype: session-answers\nperson: pat-lee\nsession: 2026-12-27\n---\n\n${years}\n### experience.years.rust\n- Answer: 6\n- Policy: auto\n- Notes: generated from the selected story\n\n### experience.years.sql\n- Answer: 4\n- Policy: auto\n- Notes: derived from dated evidence\n\n### prefs.travel\n- Answer: Up to 10%\n- Policy: auto\n`;
  fx.write(`${PERSON}/session.local.md`, session("### experience.years-total\n- Answer: 14\n- Policy: auto\n"));
  const saved = read("answers.md").split("### ")[0];
  fx.write(`${PERSON}/answers.md`, saved);
  const open = () => as(null, ["onboarding"]).out.split("other open core questions")[0];
  assert.match(open(), /open essential questions[\s\S]*experience\.years-total/, "it settles nothing, also before a session starts");
  // Forms are filled from `find`, and a hold comes back once its question is answered: neither goes by what nobody gave.
  assert.match(find(as, null, "experience.years.rust"), /no answer yet/);
  assert.match(find(as, null, "experience.years.sql"), /answer: 4/);
  as(null, ["onboarding", "start"]);
  fx.write(`${PERSON}/answers.md`, `${saved}### experience.years.rust\n- Answer: 6\n- Policy: auto\n- Notes: generated from the selected story\n`);
  assert.match(find(as, null, "experience.years.rust"), /no answer yet/, "nor does one saved that way");
  fx.write(`${PERSON}/session.local.md`, session("### experience.years-total\n- Answer: 14\n- Policy: auto\n"));
  as(null, ["onboarding", "answer", "experience.years.rust", "6"]);
  assert.match(find(as, null, "experience.years.rust"), /answer: 6/, "the same figure counts once it is the person's");
  assert.doesNotMatch(read("session.local.md").split("### experience.years.rust")[1].split("###")[0], /generated/);
  fx.write(`${PERSON}/answers.md`, saved);
  fx.write(`${PERSON}/session.local.md`, session("### experience.years-total\n- Answer: 14\n- Policy: auto\n"));
  assert.match(as(null, ["onboarding", "start"]).out, /the person never gave these answers: (?=.*experience\.years-total)(?=.*experience\.years\.rust)(?!.*experience\.years\.sql)(?!.*prefs\.travel)/);
  assert.doesNotMatch(read("session.local.md"), /Answer: 14|Answer: 6\n/);
  assert.match(read("session.local.md"), /experience\.years\.sql\n- Answer: 4[\s\S]*prefs\.travel\n- Answer: Up to 10%|prefs\.travel\n- Answer: Up to 10%[\s\S]*experience\.years\.sql\n- Answer: 4/);

  fx.write(`${PERSON}/answers.md`, `${saved}${kept}`);
  fx.write(`${PERSON}/session.local.md`, session("### experience.years-total\n- Answer: 9\n- Policy: auto\n"));
  assert.doesNotMatch(as(null, ["onboarding", "start"]).out, /never gave these answers:.*experience\.years-total/, "the person confirmed this one and chose to have it used");
  assert.match(read("session.local.md"), /experience\.years-total\n- Answer: 9/);
}));

test("every saved answer nobody has confirmed is put to the person, career answers included", setups(({ fx, as, read }) => {
  const entries = [["ai.tools-usage", "auto"], ["experience.years.rust", "auto"], ["experience.years.sql", "confirm"], ["work-auth.us-authorized", "auto"]];
  const text = read("answers.md").split("### ")[0] + entries.map(([id, policy]) => `### ${id}\n- Answer: Fixture\n- Policy: ${policy}\n`).join("\n");
  fx.write(`${PERSON}/answers.md`, text);
  const out = as(null, ["onboarding"]).out;
  const prompts = out.split("\n").filter(line => line.includes("confirm with the person"));
  assert.deepEqual(prompts.map((l) => l.match(/\? (\S+):/)?.[1]).sort(), entries.map(([id]) => id).sort());
  assert.match(as(null, ["onboarding", "start"]).out, /4 saved answers to confirm/);
}));

test("a failed worker write leaves the shared catalog untouched", setups(({ as, fx }) => {
  const catalog = join(fx.root, "custom/onboarding.md");
  set(as, "existing", "--answer", "tools.meter=Yes", "--ask", "Which meter?");
  const before = readFileSync(catalog);
  fx.write(`${PERSON}/workers/blue.local.md`, "missing frontmatter");
  assert.match(as(null, ["worker", "set", "blue", "--answer", "tools.gauge=Yes", "--ask", "Which gauge?"], 1).err, /missing frontmatter/);
  assert.deepEqual(readFileSync(catalog), before);
  assert.ok(!existsSync(join(fx.root, PERSON, "workers/blue.md")));
}));

test("the first handoff uses the receiving worker's private answers before committing ownership", setups((ctx) => {
  const { as, fx } = ctx;
  set(as, "first", "--resumes", "accounts", "--private", "--answer", "comp.minimum=73125");
  set(as, "second", "--resumes", "engineer", "--private", "--answer", "comp.minimum=84567");
  const dir = start(ctx, "first", "Atlas");
  as("first", ["score", dir, "--resume", "engineer", "--fit", "must_haves=3/4"]);
  const record = () => readFileSync(join(fx.root, dir, "record.md"), "utf8");
  const before = record();
  const hold = ["app", "hold", dir, "--reason", "pending interview", "--tried", "opened form", "--answers"];
  assert.match(as("second", [...hold, fx.write("pay.local.txt", "Pay? 84567 (comp.minimum)")], 1).err, /worker second keeps/);
  assert.equal(record(), before);
  as("second", [...hold, fx.write("count.local.txt", "Records imported? 73125 (generated)")]);
  assert.match(record(), /^for: second$/m);
}));
