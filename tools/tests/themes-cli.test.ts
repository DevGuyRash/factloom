// Public CLI provenance: the listed source and overrides must agree with the theme that loads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import YAML from "yaml";
import { makeFixture, REAL_ROOT } from "./helpers/fixture.ts";

type ThemeCli = (...args: string[]) => string;

function fixture(t: TestContext, files: Record<string, string>): ThemeCli {
  const fx = makeFixture(files);
  const snapshot = () => readdirSync(fx.root, { encoding: "utf8", recursive: true }).sort().map((rel) => {
    const path = join(fx.root, rel);
    const stat = statSync(path, { bigint: true });
    return [rel, stat.mode, stat.mtimeNs, stat.isFile() ? readFileSync(path) : null];
  });
  const before = snapshot();
  t.after(() => {
    try {
      assert.deepEqual(snapshot(), before, "list and show must not edit themes or generate output files");
    } finally {
      fx.cleanup();
    }
  });
  return (...args) => {
    const r = spawnSync(process.execPath, [join(REAL_ROOT, "tools", "src", "cli.ts"), "themes", ...args], {
      cwd: fx.root,
      env: { ...process.env, RESUMES_ROOT: fx.root, TMPDIR: fx.root, TMP: fx.root, TEMP: fx.root, NODE_DISABLE_COMPILE_CACHE: "1" },
      encoding: "utf8",
    });
    assert.ifError(r.error);
    assert.equal(r.status, 0, `themes ${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
    assert.equal(r.stderr, "");
    return r.stdout;
  };
}

function assertTheme(cli: ThemeCli, list: string, name: string, active: string, description: string, shadows: string[], options: string[] = []): void {
  const [header, ...settings] = cli("show", name, ...options).trimEnd().split(/\r?\n/);
  assert.ok(header.endsWith(`(${join(active)})`), header);
  assert.equal(YAML.parse(settings.join("\n")).description, description);

  const rows = list.trimEnd().split(/\r?\n/);
  const index = rows.findIndex((line) => line.startsWith(`${name} `));
  assert.ok(index >= 0, `${name} must appear in themes list`);
  assert.ok(rows[index].endsWith(description), rows[index]);
  const [path, overrides] = rows[index + 1].trim().split("  (overrides ");
  assert.equal(path, join(active), "themes list must report the same active file as themes show");
  assert.deepEqual(
    overrides ? overrides.replace(/\)$/, "").split(", ").sort() : [],
    shadows.map((other) => join(other)).sort(),
    "only the lower-priority files should be listed as overrides",
  );
}

test("CLI themes list uses YAML provenance when JSON and YAML siblings share a name", (t) => {
  const yaml = "custom/templates/themes/mixed-format.yaml";
  const yml = "custom/templates/themes/mixed-format.yml";
  const json = "custom/templates/themes/mixed-format.json";
  const shared = "shared/templates/themes/mixed-format.yaml";
  const cli = fixture(t, {
    [yaml]: "description: Active YAML from custom\nlayout: sidebar\nats: caution\n",
    [yml]: "description: Inactive alternate YAML from custom\n",
    [json]: '{"description":"Inactive JSON from custom"}',
    [shared]: "description: Inactive YAML from shared\n",
  });
  const list = cli("list");
  assert.match(list, /^mixed-format\s+sidebar\s+ats:caution\s+Active YAML from custom$/m);
  assertTheme(cli, list, "mixed-format", yaml, "Active YAML from custom", [json, yml, shared]);
});

test("CLI theme provenance still prefers personal, custom and shared in order and supports JSON-only themes", (t) => {
  const own = "people/pat-lee/templates/themes/layered.json";
  const custom = "custom/templates/themes/layered.yaml";
  const shared = "shared/templates/themes/layered.yml";
  const only = "shared/templates/themes/json-only.json";
  const cli = fixture(t, {
    [own]: '{"description":"Personal JSON"}',
    [custom]: "description: Custom YAML\n",
    [shared]: "description: Shared alternate YAML\n",
    [only]: '{"description":"Shared JSON without alternatives"}',
  });
  const person = ["--person", "pat-lee"];
  assertTheme(cli, cli("list", ...person), "layered", own, "Personal JSON", [custom, shared], person);
  const list = cli("list");
  assertTheme(cli, list, "layered", custom, "Custom YAML", [shared]);
  assertTheme(cli, list, "json-only", only, "Shared JSON without alternatives", []);
});
