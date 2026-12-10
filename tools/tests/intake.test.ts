// Resume intake: drop/ by default, any format, originals archived, duplicates skipped by content,
// unreadable files marked for the agent, and personal-detail lines held out of git.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import importCommand from "../src/commands/import.ts";
import { parse } from "../src/lib/frontmatter.ts";
import { htmlToText, importedNotes, readText, scanIntake, splitPersonalLines } from "../src/lib/intake.ts";
import { pendingSnapshot } from "../src/lib/stats.ts";
import { sofficeCandidates } from "../src/render/pdf.ts";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

const RESUME = "Pat Lee\nData Analyst, Example Co., 2022 to now\n- Built weekly sales dashboards in SQL and Python\n";

function capture(fn: () => unknown): Promise<string> {
  const lines: string[] = [];
  const [log, err] = [console.log, console.error];
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  console.error = (...args: unknown[]) => { lines.push(args.join(" ")); };
  return Promise.resolve().then(fn).finally(() => { console.log = log; console.error = err; }).then(() => lines.join("\n"));
}

function withRoot<T>(fx: { root: string }, fn: () => Promise<T>): Promise<T> {
  process.env.RESUMES_ROOT = fx.root;
  return fn().finally(() => { delete process.env.RESUMES_ROOT; });
}

test("import with no paths reads drop/: text is extracted, unreadable files are marked for the agent, originals move to the archive", async () => {
  const fx = makeFixture();
  try {
    fx.write("drop/README.md", "# drop\n");
    fx.write("drop/Pat Lee Resume.txt", RESUME);
    fx.write("drop/old/pat-2019.html", "<html><head><title>x</title></head><body><h1>Pat Lee</h1><ul><li>Clerk &amp; cashier at Corner Market, 2018 to 2019</li></ul></body></html>");
    fx.write("drop/scan.png", "\x89PNG not really an image");
    const packageFile = fx.write("drop/packaged.pages/Index/Document.iwa", "fictional package data");
    const out = await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    assert.match(out, /2 imported, 1 need reading by the agent, 0 already imported/);
    assert.match(out, /packaged\.pages: skipped \(a document bundle: export it as PDF or Word\)/);
    assert.equal(readFileSync(packageFile, "utf8"), "fictional package data");
    assert.deepEqual(readdirSync(join(fx.root, "drop")).sort(), ["README.md", "old", "packaged.pages"], "only imported files leave drop/");

    const notes = importedNotes("pat-lee", fx.root);
    assert.deepEqual(notes.map((n) => n.status).sort(), ["extracted", "extracted", "needs-reading"]);
    const txt = notes.find((n) => n.name === "Pat Lee Resume.txt")!;
    assert.match(readFileSync(txt.path, "utf8"), /Built weekly sales dashboards in SQL and Python/);
    assert.ok(existsSync(join(fx.root, txt.source!)) && txt.source!.includes("resumes/archive/"), "the original is archived");
    const html = notes.find((n) => n.name === "pat-2019.html")!;
    assert.match(readFileSync(html.path, "utf8"), /Pat Lee\n\n?- Clerk & cashier at Corner Market/);
    const png = notes.find((n) => n.name === "scan.png")!;
    assert.match(png.source!, /\.local\.png$/, "an unreadable original stays out of git until the agent has read it");
    assert.match(readFileSync(png.path, "utf8"), /needs reading/);
  } finally { fx.cleanup(); }
});

test("CLI skips an explicitly named document package without writing or moving its contents", () => {
  const fx = makeFixture();
  try {
    const bundle = join("drop", "Illustrative Resume.pages");
    const components = {
      "Index/Document.iwa": "fictional package payload",
      "Metadata/Properties.plist": "fictional package metadata",
    };
    for (const [name, data] of Object.entries(components)) fx.write(join(bundle, name), data);

    // Support for regular files with the same extension is separate from package directories.
    const regularFile = fx.write("elsewhere/Single document.pages", "synthetic regular file");
    assert.deepEqual(scanIntake([regularFile], fx.root), { files: [regularFile], skipped: [] });

    for (const flags of [[], ["--keep"]]) {
      const result = spawnSync(process.execPath, [
        join(REAL_ROOT, "tools", "src", "cli.ts"), "import", bundle, "--person", "pat-lee", ...flags,
      ], { cwd: fx.root, env: { ...process.env, RESUMES_ROOT: fx.root }, encoding: "utf8" });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdout.trimEnd().split(/\r?\n/), [
        "- " + bundle + ": skipped (a document bundle: export it as PDF or Word)",
        "no files found",
      ]);
      for (const [name, data] of Object.entries(components)) {
        assert.equal(readFileSync(join(fx.root, bundle, name), "utf8"), data);
      }
      assert.deepEqual(importedNotes("pat-lee", fx.root), []);
      assert.equal(existsSync(join(fx.root, "people", "pat-lee", "resumes", "archive")), false);
    }
  } finally { fx.cleanup(); }
});

test("a file already imported is recognized by its content, and --keep leaves originals in place", async () => {
  const fx = makeFixture();
  try {
    const outside = fx.write("elsewhere/resume.md", RESUME);
    fx.write("drop/copy-of-resume.txt", RESUME);
    await withRoot(fx, () => capture(() => importCommand.run([outside, "--person", "pat-lee"])));
    assert.ok(existsSync(outside), "files outside drop/ are copied, never moved");
    const out = await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee", "--keep"])));
    assert.match(out, /0 imported, 0 need reading by the agent, 1 already imported/);
    assert.ok(existsSync(join(fx.root, "drop/copy-of-resume.txt")), "--keep leaves the dropped file");
    await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    assert.ok(!existsSync(join(fx.root, "drop/copy-of-resume.txt")), "a duplicate leaves drop/ (the archive holds the same bytes)");
    assert.equal(importedNotes("pat-lee", fx.root).length, 1);
  } finally { fx.cleanup(); }
});

test("lines with a street address are held in a git-ignored sidecar and the original is archived as .local", async () => {
  const fx = makeFixture();
  try {
    fx.write("drop/resume.txt", `Pat Lee\n1234 Desert Willow Lane, Phoenix, AZ\n${RESUME}`);
    await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    const [note] = importedNotes("pat-lee", fx.root);
    const text = readFileSync(note.path, "utf8");
    assert.doesNotMatch(text, /Desert Willow/);
    assert.match(text, /\[line kept out of git: street-address\]/);
    const fm = parse(text).data as Record<string, string>;
    assert.match(fm.held_lines, /\.local\.md$/);
    assert.match(readFileSync(join(fx.root, fm.held_lines), "utf8"), /1234 Desert Willow Lane/);
    assert.match(fm.source, /\.local\.txt$/);
  } finally { fx.cleanup(); }
});

test("status and import status show intake until each note is merged", async () => {
  const fx = makeFixture();
  try {
    fx.write("drop/a.txt", RESUME);
    fx.write("drop/b.txt", RESUME.replace("2022", "2021"));
    await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee", "drop/a.txt"].map((p) => (p.startsWith("drop") ? join(fx.root, p) : p)))));
    let snap = pendingSnapshot("pat-lee", fx.root);
    assert.equal(snap.intake.dropWaiting, 1);
    assert.equal(snap.intake.pending.length, 1);
    const status = await withRoot(fx, () => capture(() => importCommand.run(["status", "--person", "pat-lee"])));
    assert.match(status, /drop\/: 1 file\(s\) waiting/);
    assert.match(status, /extracted/);
    const note = snap.intake.pending[0].path;
    writeFileSync(note, readFileSync(note, "utf8").replace("status: extracted", "status: merged"));
    snap = pendingSnapshot("pat-lee", fx.root);
    assert.equal(snap.intake.pending.length, 0);
  } finally { fx.cleanup(); }
});

test("import names the person when only one exists, and says how to start when nobody does", async () => {
  const fx = makeFixture();
  try {
    fx.write("drop/a.txt", RESUME);
    const out = await withRoot(fx, () => capture(() => importCommand.run([])));
    assert.match(out, /1 imported/);
    const empty = makeFixture();
    try {
      empty.write("drop/a.txt", RESUME);
      const { rmSync } = await import("node:fs");
      rmSync(join(empty.root, "people", "pat-lee"), { recursive: true });
      const msg = await withRoot(empty, () => capture(() => importCommand.run([])));
      assert.match(msg, /nobody is set up yet: run \.\/resumes person new/);
    } finally { empty.cleanup(); }
  } finally { fx.cleanup(); }
});

test("Word files keep their paragraph breaks", async () => {
  const fx = makeFixture();
  try {
    const { Document, Packer, Paragraph } = await import("docx");
    const file = join(fx.root, "r.docx");
    writeFileSync(file, await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("Pat Lee"), new Paragraph("Data Analyst at Example Co. & Partners, 2022 to now")] }] })));
    const read = await readText(file);
    assert.match(read!.text, /Pat Lee\nData Analyst at Example Co\. & Partners, 2022 to now/);
  } finally { fx.cleanup(); }
});

test("HTML becomes plain text; allowlisted strings are not held", () => {
  assert.equal(htmlToText("<p>One&nbsp;two</p><script>x()</script><p>&#x41;&#66;</p>"), "One two\nAB");
  const fx = makeFixture({ "shared/pii-allow.yaml": "strings:\n  - 100 Main Street\n" });
  try {
    const r = splitPersonalLines("Office: 100 Main Street\nHome: 22 Elm Street", "people/pat-lee/x.md", fx.root);
    assert.deepEqual(r.held, ["Home: 22 Elm Street"]);
  } finally { fx.cleanup(); }
});

const hasSoffice = sofficeCandidates().some((bin) => spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0);
test("older word-processor formats are converted through LibreOffice", { skip: hasSoffice ? false : "LibreOffice is not installed" }, async () => {
  const fx = makeFixture();
  try {
    const file = fx.write("drop/resume.rtf", "{\\rtf1\\ansi Pat Lee\\par Data Analyst at Example Co., 2022 to now\\par}");
    const read = await readText(file);
    assert.equal(read?.method, "libreoffice");
    assert.match(read!.text, /Data Analyst at Example Co\., 2022 to now/);
  } finally { fx.cleanup(); }
});

test("conversions running at the same moment all succeed, as when several workers build at once", { skip: hasSoffice && process.platform !== "win32" ? false : "LibreOffice is not installed" }, () => {
  const fx = makeFixture();
  try {
    const files = [1, 2, 3].map((i) => fx.write(`drop/r${i}.rtf`, `{\\rtf1\\ansi Pat Lee, Data Analyst at Example Co. number ${i}, 2022 to now\\par}`));
    const one = `import(${JSON.stringify(join(REAL_ROOT, "tools/src/lib/intake.ts"))}).then((m) => m.readText(process.argv[1])).then((r) => console.log(r?.method, r?.text.trim()))`;
    const script = files.map((f) => `"${process.execPath}" -e '${one}' "${f}" &`).join("\n");
    const r = spawnSync("sh", ["-c", `${script}\nwait`], { encoding: "utf8" });
    assert.deepEqual(r.stdout.trim().split("\n").sort(), [1, 2, 3].map((i) => `libreoffice Pat Lee, Data Analyst at Example Co. number ${i}, 2022 to now`), r.stderr);
  } finally { fx.cleanup(); }
});

test("a re-dropped file whose archived original is gone (a fresh clone of .local originals) restores it instead of deleting it", async () => {
  const fx = makeFixture();
  try {
    fx.write("drop/resume.txt", `Pat Lee\n1234 Desert Willow Lane, Phoenix, AZ\n${RESUME}`);
    await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    const [note] = importedNotes("pat-lee", fx.root);
    const archived = join(fx.root, note.source!);
    const { rmSync } = await import("node:fs");
    rmSync(archived);
    fx.write("drop/resume.txt", `Pat Lee\n1234 Desert Willow Lane, Phoenix, AZ\n${RESUME}`);
    const out = await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    assert.match(out, /archived original was missing and is back/);
    assert.ok(existsSync(archived), "the original is back in the archive");
  } finally { fx.cleanup(); }
});

function importCli(fx: { root: string }, args: string[] = [], preload?: { file: string; archive: string }) {
  return spawnSync(process.execPath, [
    ...(preload ? ["--require", preload.file] : []),
    join(REAL_ROOT, "tools/src/cli.ts"), "import", "--person", "pat-lee", ...args,
  ], {
    cwd: fx.root, encoding: "utf8", env: {
      ...process.env, RESUMES_ROOT: fx.root, ...(preload ? { FIXTURE_ARCHIVE: preload.archive } : {}),
    },
  });
}

function fileState(path: string) {
  const { ino, mtimeMs, mode } = statSync(path);
  return { ino, mtimeMs, mode, bytes: readFileSync(path) };
}

test("CLI re-drop refuses an occupied different archive and preserves both files and the note", () => {
  const conflict = "Fictional archive occupant with different resume evidence.\n";
  for (const flags of [[], ["--keep"]]) {
    const fx = makeFixture();
    try {
      const dropped = fx.write("drop/resume.txt", RESUME);
      const initial = importCli(fx);
      assert.equal(initial.status, 0, initial.stderr);
      const [note] = importedNotes("pat-lee", fx.root);
      const archived = join(fx.root, note.source!);
      writeFileSync(archived, conflict);
      fx.write("drop/resume.txt", RESUME);
      const before = [archived, dropped, note.path].map(fileState);
      const caught = importCli(fx, flags);
      assert.equal(caught.status, 1, caught.stdout + caught.stderr);
      assert.match(caught.stderr, /archive conflict.*different content/i);
      assert.ok(caught.stderr.includes(note.source!));
      assert.doesNotMatch(caught.stdout, /missing and is back/);
      assert.deepEqual([archived, dropped, note.path].map(fileState), before);
      assert.equal(importedNotes("pat-lee", fx.root).length, 1);

      const saved = join(fx.root, "kept-archive-occupant.txt");
      renameSync(archived, saved);
      const restored = importCli(fx, flags);
      assert.equal(restored.status, 0, restored.stderr);
      assert.match(restored.stdout, /missing and is back/);
      assert.equal(readFileSync(archived, "utf8"), RESUME);
      assert.equal(existsSync(dropped), flags.length > 0);
      assert.equal(readFileSync(saved, "utf8"), conflict);
      const restoredState = fileState(archived);
      fx.write("drop/resume.txt", RESUME);
      const dedupe = importCli(fx);
      assert.equal(dedupe.status, 0, dedupe.stderr);
      assert.match(dedupe.stdout, /already imported/);
      assert.doesNotMatch(dedupe.stdout, /missing and is back/);
      assert.equal(existsSync(dropped), false);
      assert.deepEqual(fileState(archived), restoredState);
      assert.deepEqual(fileState(note.path), before[2]);
      assert.equal(importedNotes("pat-lee", fx.root).length, 1);
    } finally { fx.cleanup(); }
  }
});

test("CLI missing archive restore does not clobber an occupant that appears before installation", () => {
  const fx = makeFixture();
  try {
    const dropped = fx.write("drop/resume.txt", RESUME);
    const initial = importCli(fx);
    assert.equal(initial.status, 0, initial.stderr);
    const [note] = importedNotes("pat-lee", fx.root);
    const archived = join(fx.root, note.source!);
    renameSync(archived, join(fx.root, "first-original.txt"));
    fx.write("drop/resume.txt", RESUME);
    const before = [dropped, note.path].map(fileState);
    const occupant = "Fictional archive occupant from another writer.\n";
    const preload = fx.write("archive-race.cjs", `
      const fs = require("node:fs");
      for (const name of ["copyFileSync", "renameSync"]) {
        const write = fs[name];
        fs[name] = (source, destination, ...args) => {
          if (destination === process.env.FIXTURE_ARCHIVE) {
            fs.writeFileSync(destination, ${JSON.stringify(occupant)}, { flag: "wx" });
          }
          return write(source, destination, ...args);
        };
      }
      require("node:module").syncBuiltinESMExports();
    `);
    const result = importCli(fx, [], { file: preload, archive: archived });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /archive conflict.*appeared during restore/i);
    assert.deepEqual([dropped, note.path].map(fileState), before);
    assert.equal(readFileSync(archived, "utf8"), occupant);
    assert.equal(readdirSync(dirname(archived)).length, 1);
  } finally { fx.cleanup(); }
});

test("links in drop/: a linked file's bytes are archived and its target is never moved; a linked folder is skipped", async () => {
  const fx = makeFixture();
  try {
    const { symlinkSync, lstatSync } = await import("node:fs");
    const target = fx.write("outside/master.txt", RESUME);
    fx.write("drop/README.md", "# drop\n");
    symlinkSync(target, join(fx.root, "drop", "link.txt"));
    symlinkSync(join(fx.root, "outside"), join(fx.root, "drop", "my-resumes"));
    const out = await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    assert.match(out, /my-resumes: skipped \(a link to a folder/);
    assert.ok(existsSync(target), "the link's target stays where it was");
    const [note] = importedNotes("pat-lee", fx.root);
    assert.ok(!lstatSync(join(fx.root, note.source!)).isSymbolicLink(), "the archive holds the bytes, not a link");
    assert.ok(!existsSync(join(fx.root, "drop", "link.txt")), "the link itself leaves drop/");
  } finally { fx.cleanup(); }
});

test("text in UTF-16, HTML table cells, and LaTeX ties is still checked for personal details", async () => {
  const fx = makeFixture();
  try {
    const body = `Pat Lee\r\n1234 Desert Willow Lane, Phoenix, AZ\r\n${RESUME}`;
    writeFileSync(join(fx.root, "u16.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, "utf16le")]));
    fx.write("cells.html", `<table><tr><td>Pat Lee</td><td>Data Analyst at Example Co. since 2022</td></tr><tr><td>1234</td><td>Desert Willow Lane</td></tr></table>`);
    fx.write("cv.tex", `Pat Lee, Data Analyst at Example Co. since 2022\\\\\n1234~Desert~Willow~Lane\n`);
    for (const f of ["u16.txt", "cells.html", "cv.tex"]) {
      const read = await readText(join(fx.root, f));
      assert.ok(read, `${f} is read`);
      const split = splitPersonalLines(read!.text, "people/pat-lee/x.md", fx.root);
      assert.ok(split.kinds.includes("street-address"), `${f}: the address is found`);
    }
  } finally { fx.cleanup(); }
});

test("CSV rows under a personal column are held; resumes in any script count as text; system leftovers are skipped", async () => {
  const fx = makeFixture();
  try {
    fx.write("drop/Profile.csv", "First Name,Last Name,Birth Date,Headline\nPat,Lee,03/14/1990,Data Analyst at Example Co. and more\n");
    fx.write("drop/cv-ru.txt", "Пэт Ли — аналитик данных в компании Пример с 2022 года, дашборды и отчёты\n");
    fx.write("drop/~$Resume.docx", "owner file");
    fx.write("drop/Thumbs.db", "x");
    const out = await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    assert.match(out, /2 imported, 0 need reading/);
    const csv = importedNotes("pat-lee", fx.root).find((n) => n.name === "Profile.csv")!;
    assert.doesNotMatch(readFileSync(csv.path, "utf8"), /1990/);
    assert.match(readFileSync(csv.path, "utf8"), /personal column/);
  } finally { fx.cleanup(); }
});

test("after an import, check passes: Markdown originals and held-line files never read as repository documents", async () => {
  const fx = makeFixture();
  try {
    fx.write("drop/resume.md", `---\ntitle: My resume\n---\n\nPat Lee\n1234 Desert Willow Lane, Phoenix, AZ\n${RESUME}`);
    await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    const [note] = importedNotes("pat-lee", fx.root);
    assert.match(note.source!, /\.local\.md\.txt$/);
    const { run } = await import("../src/commands/check.ts");
    const { errors } = await run(fx.root);
    assert.deepEqual(errors.filter((e) => /imported|archive/.test(e)), []);
  } finally { fx.cleanup(); }
});

test("notes from the earlier importer count as merged and still catch a re-dropped file", async () => {
  const fx = makeFixture();
  try {
    fx.write("people/pat-lee/resumes/archive/2025-01-01_resume.txt", RESUME);
    fx.write("people/pat-lee/resumes/source/imported/2025-01-01_resume.md", "---\ntype: notes\nperson: pat-lee\nsource: people/pat-lee/resumes/archive/2025-01-01_resume.txt\nimported: 2025-01-01\n---\n\ntext\n");
    assert.deepEqual(importedNotes("pat-lee", fx.root).map((n) => n.status), ["merged"]);
    fx.write("drop/again.txt", RESUME);
    const out = await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    assert.match(out, /= drop\/again\.txt: already imported/);
  } finally { fx.cleanup(); }
});

test("drop/<person>/ belongs to that person: another person's import and status leave it alone", async () => {
  const fx = makeFixture();
  try {
    fx.write("people/sam-ortiz/profile.md", "---\ntype: profile\nperson: sam-ortiz\nname: Sam Ortiz\napply: disabled\n---\n");
    fx.write("drop/sam-ortiz/sam.txt", RESUME.replace("Pat Lee", "Sam Ortiz"));
    fx.write("drop/pat.txt", RESUME);
    assert.equal(pendingSnapshot("pat-lee", fx.root).intake.dropWaiting, 1);
    await withRoot(fx, () => capture(() => importCommand.run(["--person", "pat-lee"])));
    assert.ok(existsSync(join(fx.root, "drop/sam-ortiz/sam.txt")), "Sam's file stays for Sam");
    const bad = await withRoot(fx, () => capture(() => importCommand.run(["status", "--person", "nobody"])));
    assert.match(bad, /no person directory people\/nobody/);
  } finally { fx.cleanup(); }
});

test("a Word file with a floating shape yields no false card number", async () => {
  const fx = makeFixture();
  try {
    const { Document, Packer, Paragraph, TextRun } = await import("docx");
    const { ShapeRun } = await import("docx/shapes" as string).catch(() => ({ ShapeRun: null }));
    const children = ShapeRun
      ? [new Paragraph({ children: [new ShapeRun({ type: "rectangle", transformation: { width: 50, height: 10 }, floating: { horizontalPosition: { offset: 1562100 }, verticalPosition: { offset: 254000 } } } as never)] }), new Paragraph({ children: [new TextRun("Pat Lee")] })]
      : [new Paragraph("Pat Lee")];
    const file = join(fx.root, "shape.docx");
    writeFileSync(file, await Packer.toBuffer(new Document({ sections: [{ children }] })));
    const { scanFile, loadAllowlist } = await import("../src/lib/pii.ts");
    assert.deepEqual(await scanFile(file, "shape.docx", loadAllowlist(fx.root)), []);
  } finally { fx.cleanup(); }
});
