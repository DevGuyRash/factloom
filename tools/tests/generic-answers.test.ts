// One answer per general question, found again whatever a form calls it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { loadAnswers } from "../src/lib/catalog.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

function fixture(fn: (fx: ReturnType<typeof makeFixture>, cli: (args: string[], expected?: number) => { out: string; err: string }) => void) {
  return () => {
    const fx = makeFixture();
    const cli = (args: string[], expected = 0) => {
      const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools/src/cli.ts"), ...args, "--person", "pat-lee"], { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
      assert.equal(r.status, expected, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return { out: r.stdout, err: r.stderr };
    };
    try { fn(fx, cli); } finally { fx.cleanup(); }
  };
}

const score = (out: string, id: string) => Number(out.match(new RegExp(`^${id.replace(/\./g, "\\.")} \\([a-z]+, match ([\\d.]+)\\)`, "m"))?.[1] ?? 0);

test("an exact form label beats the same words asking for the opposite availability", fixture((fx, cli) => {
  const weekdays = "Can you work weekdays but not weekends?", weekends = "Can you work weekends but not weekdays?";
  const catalog = "---\ntype: onboarding-catalog\n---\n\n## Schedules\n\n";
  fx.write("shared/onboarding.md", catalog +
    `### schedule.weekdays-only\n- Ask: Weekday-only shifts\n- Seen as: "${weekdays}", "Available weekdays but not weekends for this role.", "Availability for the weekday rota"\n- Policy: confirm\n\n` +
    `### schedule.weekends-only\n- Ask: Weekend-only shifts\n- Seen as: "${weekends}", "Available weekends but not weekdays for this role?"\n- Policy: confirm\n`);
  const restate = (seen = "") => fx.write("custom/onboarding.md", catalog +
    `### schedule.weekdays-only\n- Ask: Weekday coverage preference\n- Policy: ask\n${seen ? `- Seen as: "${seen}"\n` : ""}`);
  const find = (q: string) => cli(["onboarding", "find", q]).out;
  const first = (q: string) => find(q).split("\n")[0];
  restate("Can you cover weekday mornings?");
  cli(["onboarding", "answer", "schedule.weekdays-only", "Yes"]);
  cli(["onboarding", "answer", "schedule.weekends-only", "No"]);
  assert.match(first("Can you cover weekday mornings?"), /^schedule\.weekdays-only .*answer: Yes$/);
  assert.ok(score(find("Availability for the weekday rota"), "schedule.weekdays-only") < 1, "explicit wording replaces the old aliases");

  restate();
  assert.equal(score(find("Availability for the weekday rota"), "schedule.weekdays-only"), 1, "restating the question and policy without aliases inherits them");
  assert.match(first("Weekday coverage"), /^schedule\.weekdays-only \(ask, .*answer: Yes$/, "ordinary non-exact matches still work");
  assert.match(first(weekdays), /^schedule\.weekdays-only \(ask, .*answer: Yes$/);
  for (const label of [weekends, "CAN YOU WORK WEEKENDS  BUT NOT WEEKDAYS", "Available weekends but not weekdays for this role."]) {
    assert.match(first(label), /^schedule\.weekends-only \(confirm, .*answer: No$/, label);
  }
}));

test("legacy fallback does not adopt ordinary preferences or scan unrelated private files", fixture((fx, cli) => {
  const writePrivate = (file: string, body: string) => fx.write(`people/pat-lee/${file}`, `---\ntype: private\nperson: pat-lee\n---\n\n${body}\n`);
  writePrivate("private.local.md", "# Private details");
  writePrivate("address.local.md", [
    "### contact.address\n- Answer: Fictional legacy address\n- Policy: confirm\n- Confirmed: 2026-10-01",
    "### availability.start\n- Answer: Fictional note about a possible start date\n- Policy: auto\n- Confirmed: 2026-10-01",
  ].join("\n\n"));
  writePrivate("notes.local.md", "### documents.references\n- Answer: Fictional reference note\n- Policy: confirm\n- Confirmed: 2026-10-01");

  cli(["onboarding", "start", "--fresh"]);
  const session = loadAnswers(join(fx.root, "people", "pat-lee", "session.local.md"));
  assert.equal(session.has("availability.start"), false, "an ordinary preference in the alternate is not a kept private answer");
  assert.equal(session.has("documents.references"), false, "an unrelated private document is not an additional fallback");
}));

test("a wording a form used is kept with its answer, and a later wording close to it finds the same answer first", fixture((fx, cli) => {
  cli(["onboarding", "start"]);
  const asked = "Is any coworker at this firm a friend of yours?";
  const before = score(cli(["onboarding", "find", asked]).out, "company.relatives");
  cli(["onboarding", "answer", "company.relatives", "No", "--seen", "Is anyone at this firm a friend or coworker of yours?"]);
  const found = cli(["onboarding", "find", asked]).out;
  assert.match(found.split("\n")[0], /^company\.relatives \(confirm, match [\d.]+\): answer: No$/);
  assert.ok(score(found, "company.relatives") > before, "the recorded wording raises the match");
  cli(["onboarding", "answer", "company.relatives", "No", "--seen", "Do you know anyone employed here?", "--save"]);
  assert.deepEqual(loadAnswers(join(fx.root, "people/pat-lee/answers.md")).get("company.relatives")?.phrasings, ["Is anyone at this firm a friend or coworker of yours?", "Do you know anyone employed here?"]);
  cli(["onboarding", "start"]);
  assert.equal(loadAnswers(join(fx.root, "people/pat-lee/session.local.md")).get("company.relatives")?.phrasings?.length, 2, "a new session keeps the wordings");
}));

test("a question the catalog lacks becomes an entry for any employer, for the person's review, and later forms find it", fixture((fx, cli) => {
  assert.match(cli(["onboarding", "answer", "crypto.ownership", "No"], 2).err, /not in the catalog[\s\S]*--ask/);
  cli(["onboarding", "answer", "crypto.ownership", "No", "--ask", "Do you own cryptocurrency?", "--seen", "Do you currently hold any crypto assets?"]);
  cli(["onboarding", "answer", "crypto.ownership", "No", "--ask", "Do you own cryptocurrency?"]);
  const custom = readFileSync(join(fx.root, "custom/onboarding.md"), "utf8");
  assert.equal(custom.match(/^### crypto\.ownership$/gm)?.length, 1, "added once");
  assert.match(custom, /## Added during runs\n\n### crypto\.ownership\n- Ask: Do you own cryptocurrency\?\n- Seen as: "Do you currently hold any crypto assets\?"\n- Shape: the value forms take\n- Policy: confirm\n- Added: \d{4}-\d{2}-\d{2}, during a run; for the person's review\n/);
  assert.match(readFileSync(join(fx.root, "people/pat-lee/inbox.md"), "utf8"), /"Do you currently hold any crypto assets\?"\n- Answer used: No\n[\s\S]*Suggested id: crypto\.ownership/);
  assert.match(cli(["onboarding", "find", "Do you hold digital assets like crypto?"]).out.split("\n")[0], /^crypto\.ownership .*answer: No$/);
}));

test("creating the preferred file keeps answers to custom private questions from the historical alternate", fixture((fx, cli) => {
  const id = "documents.fixture-size";
  const concreteSkill = "experience.years.example";
  const size = "Fictional retained size label";
  const notes = "Fictional retained size note\nSecond line of fictional instructions";
  const skillNotes = "Fictional example years note";
  fx.write("custom/onboarding.md", [
    "---\ntype: onboarding-catalog\n---\n",
    `### ${id}\n- Ask: Which fictional size label should the document use?\n- Policy: confirm\n- Stored: local`,
    "### experience.years.<skill>\n- Ask: How many years of fictional experience should this answer record?\n- Policy: auto\n- Stored: local",
  ].join("\n\n"));
  fx.write("people/pat-lee/answers.md", "---\ntype: answers\nperson: pat-lee\n---\n\n### availability.start\n- Answer: Fictional ordinary preference\n- Policy: auto\n- Confirmed: 2026-10-01\n");
  const writePrivate = (file: string, body: string) => fx.write(`people/pat-lee/${file}`, `---\ntype: private\nperson: pat-lee\n---\n\n${body}\n`);
  const legacy = writePrivate("address.local.md", [
    "### contact.address\n- Answer: Fictional legacy address\n- Policy: confirm\n- Confirmed: 2026-10-01",
    `### ${id}\n- Answer: ${size}\n- Policy: confirm\n- Confirmed: 2026-10-01\n- Notes: ${notes}`,
    `### ${concreteSkill}\n- Answer: 4\n- Policy: auto\n- Confirmed: 2026-10-01\n- Notes: ${skillNotes}`,
  ].join("\n\n"));
  writePrivate("notes.local.md", "### documents.references\n- Answer: Fictional unrelated note\n- Policy: confirm\n- Confirmed: 2026-10-01");
  const before = readFileSync(legacy);
  const sessionPath = join(fx.root, "people", "pat-lee", "session.local.md");

  cli(["onboarding", "start", "--fresh"]);
  assert.equal(loadAnswers(sessionPath).get(id)?.answer, size, "the historical file supplied this answer before the preferred file existed");

  cli(["onboarding", "answer", "contact.address", "Fictional preferred address", "--save"]);
  const preferred = loadAnswers(join(fx.root, "people", "pat-lee", "private.local.md"));
  assert.equal(preferred.get("contact.address")?.answer, "Fictional preferred address");
  assert.ok(!preferred.has(id) && !preferred.has(concreteSkill), "saving an unrelated answer must not automatically move old data");
  assert.ok(before.equals(readFileSync(legacy)));

  cli(["onboarding", "start", "--fresh"]);
  const session = loadAnswers(sessionPath);
  assert.equal(session.get("contact.address")?.answer, "Fictional preferred address", "the explicit preferred answer wins");
  assert.equal(session.get(id)?.answer, size, "the saved custom local answer must not disappear when the preferred file is first created");
  assert.equal(session.get(id)?.notes, notes);
  assert.equal(session.get(concreteSkill)?.answer, "4", "concrete skill answers inherit the local template's classification");
  assert.equal(session.get(concreteSkill)?.notes, skillNotes);
  assert.equal(session.get("availability.start")?.answer, "Fictional ordinary preference");
  assert.equal(session.has("documents.references"), false);
}));

test("a refused answer leaves nothing behind", fixture((fx, cli) => {
  const files = ["custom/onboarding.md", "people/pat-lee/inbox.md", "people/pat-lee/session.local.md"];
  assert.match(cli(["onboarding", "answer", "crypto.ownership", "x".repeat(201), "--ask", "Do you own cryptocurrency?"], 2).err, /the value a form takes \(201 characters/);
  assert.deepEqual(files.filter((f) => existsSync(join(fx.root, f))), []);
}));

test("the first private save refuses to drop an active legacy opt-out", fixture((fx, cli) => {
  fx.write("custom/onboarding.md", "---\ntype: onboarding-catalog\n---\n\n### mail.verification (core)\n- Ask: Who should read fictional verification messages?\n- Default: the agent\n- Policy: confirm\n- Stored: local\n");
  const legacy = fx.write("people/pat-lee/address.local.md", "---\ntype: private\nperson: pat-lee\n---\n\n### mail.verification\n- Answer: the person\n- Grants: no\n- Policy: confirm\n- Confirmed: 2026-10-01\n");
  const dir = join(fx.root, "people", "pat-lee"), session = join(dir, "session.local.md");

  cli(["onboarding", "start", "--fresh"]);
  const current = loadAnswers(session).get("mail.verification");
  assert.equal(current?.answer, "the person", "fresh onboarding preserves the opt-out instead of the catalog default");
  assert.equal(current?.grants, false);
  const before = readFileSync(session), legacyBefore = readFileSync(legacy);

  const blocked = cli(["onboarding", "answer", "documents.references", "Fictional reference placeholder", "--save"], 1);
  assert.match(blocked.err, /cannot create .*private\.local\.md .*mail\.verification/);
  assert.match(blocked.err, /Review the historical private file.*before retrying/);
  assert.equal(existsSync(join(dir, "private.local.md")), false);
  assert.ok(before.equals(readFileSync(session)), "the blocked save must not rewrite the session");
  assert.ok(legacyBefore.equals(readFileSync(legacy)), "the blocked save must not edit the old private file");
}));

test("the first private save refuses to drop an active ordinary preference from a mixed legacy file", fixture((fx, cli) => {
  const legacy = fx.write("people/pat-lee/address.local.md", [
    "---\ntype: private\nperson: pat-lee\n---",
    "### contact.address\n- Answer: Fictional legacy address\n- Policy: confirm\n- Confirmed: 2026-10-01",
    "### prefs.min-fit\n- Answer: 90\n- Policy: auto\n- Confirmed: 2026-10-01",
    "",
  ].join("\n\n"));
  const dir = join(fx.root, "people", "pat-lee"), session = join(dir, "session.local.md");

  cli(["onboarding", "start", "--fresh"]);
  const active = loadAnswers(session);
  assert.equal(active.get("contact.address")?.answer, "Fictional legacy address");
  assert.equal(active.get("prefs.min-fit")?.answer, "90", "the preference was already in use");
  const before = readFileSync(session), legacyBefore = readFileSync(legacy);

  const blocked = cli(["onboarding", "answer", "documents.references", "Fictional reference placeholder", "--save"], 1);
  assert.match(blocked.err, /cannot create .*private\.local\.md .*prefs\.min-fit/);
  assert.equal(existsSync(join(dir, "private.local.md")), false);
  assert.ok(before.equals(readFileSync(session)));
  assert.ok(legacyBefore.equals(readFileSync(legacy)));
}));

test("an answer is the value a form takes: an explanation is refused unless it is a free-text field's wording", fixture((fx, cli) => {
  const long = "No relatives, friends, or acquaintances currently or formerly employed by the employer or its named affiliates; this answer covers every relationship question of this kind on any application form, whether it names relatives, friends, or acquaintances.";
  assert.ok(long.length > 200);
  assert.match(cli(["onboarding", "answer", "company.relatives", long], 2).err, /the value a form takes .*--notes/);
  cli(["onboarding", "answer", "company.relatives", "No", "--notes", long]);
  cli(["onboarding", "answer", "comp.strategy", long, "--free-text"]);
  const session = loadAnswers(join(fx.root, "people/pat-lee/session.local.md"));
  assert.equal(session.get("company.relatives")?.answer, "No");
  assert.equal(session.get("comp.strategy")?.answer, long);
}));

test("a private answer goes to the private answers file even when another private file sorts before it", fixture((fx, cli) => {
  fx.write("custom/onboarding.md", "---\ntype: onboarding-catalog\n---\n\n### eeo.gender (essential)\n- Ask: How do you want to answer gender?\n- Policy: auto\n- Stored: local\n");
  const kept = "people/pat-lee/private.local.md";
  const address = fx.write("people/pat-lee/address.local.md", "---\ntype: private\nperson: pat-lee\n---\n\n# Application address\n\nKept apart.\n");
  fx.write(kept, "---\ntype: private\nperson: pat-lee\n---\n\n### eeo.gender\n- Answer: Prefer not to answer\n- Policy: auto\n- Confirmed: 2026-10-01\n");
  const before = readFileSync(address, "utf8");
  assert.match(cli(["onboarding", "find", "What is your gender?"]).out.split("\n")[0], /^eeo\.gender .*read it from people\/pat-lee\/private\.local\.md\)$/, "an answer kept there is seen");
  cli(["onboarding", "answer", "eeo.gender", "Woman", "--save"]);
  assert.equal(loadAnswers(join(fx.root, kept)).get("eeo.gender")?.answer, "Woman", "replaced where it was, not added elsewhere");
  assert.equal(readFileSync(address, "utf8"), before);
}));

const privateFile = (body: string) => `---\ntype: private\nperson: pat-lee\n---\n\n${body}\n`;
const preferredAnswers = join("people", "pat-lee", "private.local.md");
const legacyAddress = join("people", "pat-lee", "address.local.md");
const ordinaryAnswers = join("people", "pat-lee", "answers.md");
const ordinaryFile = "---\ntype: answers\nperson: pat-lee\n---\n\n### company.relatives\n- Answer: No\n- Policy: confirm\n- Confirmed: 2026-10-01\n";

test("the first private answer creates the preferred file without editing a legacy address file", fixture((fx, cli) => {
  const address = fx.write(legacyAddress, privateFile("# Application address\n\nFictional legacy address placeholder."));
  const ordinary = fx.write(ordinaryAnswers, ordinaryFile);
  const before = readFileSync(address);

  cli(["onboarding", "answer", "documents.references", "Fictional reference placeholder", "--notes", "Fictional private note", "--save"]);

  const keptPath = join(fx.root, preferredAnswers);
  assert.ok(existsSync(keptPath), "--save should create private.local.md");
  const answer = loadAnswers(keptPath).get("documents.references");
  assert.equal(answer?.answer, "Fictional reference placeholder");
  assert.equal(answer?.notes, "Fictional private note");
  assert.ok(before.equals(readFileSync(address)), "the address file must stay byte-for-byte intact");
  assert.equal(readFileSync(ordinary, "utf8"), ordinaryFile);
}));

test("private answers are read by id, with the preferred entry winning without hiding legacy-only answers", fixture((fx, cli) => {
  fx.write(ordinaryAnswers, ordinaryFile);
  fx.write(legacyAddress, privateFile([
    "### contact.address\n- Answer: fictional-private-old-address\n- Policy: confirm\n- Confirmed: 2026-10-01",
    "### documents.references\n- Answer: fictional-private-reference\n- Policy: confirm\n- Confirmed: 2026-10-01\n- Notes: fictional-private-reference-note",
  ].join("\n\n")));
  fx.write(preferredAnswers, privateFile("### contact.address\n- Answer: fictional-private-new-address\n- Policy: confirm\n- Confirmed: 2026-10-02\n- Notes: fictional-private-address-note"));

  const foundAddress = cli(["onboarding", "find", "Street address"]);
  const foundReferences = cli(["onboarding", "find", "Professional references"]);
  const status = cli(["onboarding", "status"]);
  for (const { out, err } of [foundAddress, foundReferences, status]) {
    assert.doesNotMatch(out + err, /fictional-private-/, "read-only commands must not print private answer values or notes");
  }

  cli(["onboarding", "start", "--fresh"]);
  const session = loadAnswers(join(fx.root, "people", "pat-lee", "session.local.md"));
  assert.equal(session.get("company.relatives")?.answer, "No");
  assert.equal(session.get("contact.address")?.answer, "fictional-private-new-address");
  assert.equal(session.get("documents.references")?.answer, "fictional-private-reference", "a new session still sees entries saved only in the legacy file");
  assert.equal(session.get("documents.references")?.notes, "fictional-private-reference-note");

  const addressLine = foundAddress.out.split("\n").find((line) => line.startsWith("contact.address "));
  const referencesLine = foundReferences.out.split("\n").find((line) => line.startsWith("documents.references "));
  assert.ok(addressLine?.includes(`read it from ${preferredAnswers}`), addressLine);
  assert.ok(referencesLine?.includes(`read it from ${legacyAddress}`), referencesLine);

  const statusLines = status.out.split("\n");
  assert.ok(statusLines.some((line) => line.includes(preferredAnswers) && line.includes("contact.address") && !line.includes("documents.references")), "status attributes the address only to the preferred file");
  assert.ok(statusLines.some((line) => line.includes(legacyAddress) && line.includes("documents.references") && !line.includes("contact.address")), "status attributes only the legacy entry to the address file");
}));

test("saving an existing legacy private answer keeps its metadata without editing the legacy file", fixture((fx, cli) => {
  const legacy = fx.write(legacyAddress, privateFile([
    "### documents.references",
    "- Answer: Fictional reference placeholder",
    "- Policy: confirm",
    "- Confirmed: 2026-10-01",
    "- Notes: Fictional note from the original answer",
    "- Source: Fictional legacy source",
    '- Phrasings: "Provide a referee?"',
  ].join("\n")));
  const keptPath = fx.write(preferredAnswers, privateFile("# Private details (kept out of git)"));
  const before = readFileSync(legacy);

  cli(["onboarding", "answer", "documents.references", "Fictional reference placeholder", "--seen", "Who can vouch for your work?", "--save"]);

  const answer = loadAnswers(keptPath).get("documents.references");
  assert.equal(answer?.answer, "Fictional reference placeholder");
  assert.equal(answer?.notes, "Fictional note from the original answer");
  assert.equal(answer?.source, "Fictional legacy source");
  assert.deepEqual(answer?.phrasings, ["Provide a referee?", "Who can vouch for your work?"]);
  assert.ok(before.equals(readFileSync(legacy)), "an explicit save in the preferred file is not a migration");
}));

test("each self-identification question a form asks finds its own entry first, also when the person's catalog restates the entry without wordings", fixture((fx, cli) => {
  const asked: [string, string][] = [
    ["Are you Hispanic or Latino?", "eeo.race-ethnicity"], ["What is your race?", "eeo.race-ethnicity"], ["What is your gender?", "eeo.gender"],
    ["Are you a protected veteran?", "eeo.veteran"], ["Do you have a disability?", "eeo.disability"], ["What is your sexual orientation?", "eeo.sexual-orientation"],
    ["What is your religion?", "eeo.other-demographics"], ["Are you a parent or caregiver?", "eeo.other-demographics"], ["What is your age range?", "eeo.other-demographics"],
    ["Are you at least 18 years old?", "eligibility.age-18"],
  ];
  const first = () => asked.map(([q]) => cli(["onboarding", "find", q]).out.split(" ")[0]);
  assert.deepEqual(first(), asked.map(([, id]) => id));
  fx.write("custom/onboarding.md", `---\ntype: onboarding-catalog\n---\n${[...new Set(asked.map(([, id]) => id))].filter((id) => id.startsWith("eeo.")).map((id) => `\n### ${id} (essential)\n- Ask: How should this be answered?\n- Policy: auto\n- Stored: local\n`).join("")}`);
  assert.deepEqual(first(), asked.map(([, id]) => id));
}));
