import assert from "node:assert/strict";
import test from "node:test";
import command from "../src/commands/status.ts";
import { makeFixture } from "./helpers/fixture.ts";

function withFixture(files: Record<string, string>, fn: (fx: ReturnType<typeof makeFixture>) => Promise<void> | void) {
  return async () => {
    const fx = makeFixture(files);
    const prev = process.env.RESUMES_ROOT;
    process.env.RESUMES_ROOT = fx.root;
    try {
      await fn(fx);
    } finally {
      if (prev === undefined) delete process.env.RESUMES_ROOT;
      else process.env.RESUMES_ROOT = prev;
      fx.cleanup();
    }
  };
}

async function captureLog(fn: () => Promise<number> | number): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    const code = await fn();
    return { code, lines };
  } finally {
    console.log = orig;
  }
}

test(
  "status reports held applications with their reasons",
  withFixture(
    {
      "people/pat-lee/applications/2026-01-01_a_role/record.md":
        '---\ntype: application\nperson: pat-lee\ncompany: "A"\nrole: "Role"\nstatus: blocked\nupdated: "2026-01-01"\n---\n\nWaiting on a CAPTCHA.\n',
    },
    async () => {
      const { code, lines } = await captureLog(() => command.run(["--person", "pat-lee"]));
      assert.equal(code, 0);
      assert.ok(lines.some((l) => l.includes("Waiting on a CAPTCHA")));
      assert.ok(lines.some((l) => l.includes("held: 1")));
    },
  ),
);

test(
  "status shows CAPTCHA retry conditions and says which other holds can be worked again",
  withFixture(
    {
      "people/pat-lee/applications/2026-01-01_a_role/record.md":
        "---\ntype: application\nperson: pat-lee\ncompany: A\nrole: Role\nstatus: blocked\nhold_kind: captcha\nretry_when: Employer opens its permitted route\nupdated: 2026-01-01\n---\n\nInteractive challenge.\n",
      "people/pat-lee/applications/2026-01-01_b_role/record.md":
        "---\ntype: application\nperson: pat-lee\ncompany: B\nrole: Role\nstatus: blocked\nhold_kind: captcha\nupdated: 2026-01-01\n---\n\nChallenge on an older posting.\n",
      "people/pat-lee/applications/2026-01-01_c_role/record.md":
        "---\ntype: application\nperson: pat-lee\ncompany: C\nrole: Role\nstatus: blocked\nhold_kind: upload\nupdated: 2026-01-01\n---\n\nUpload failed.\n",
    },
    async () => {
      const { code, lines } = await captureLog(() => command.run(["--person", "pat-lee"]));
      assert.equal(code, 0);
      assert.match(lines.find((line) => line.startsWith("  captcha ")) ?? "", /^  captcha \(2\): the skill's CAPTCHA rule:$/);
      assert.match(lines.find((line) => line.includes("(A — Role)")) ?? "", /\[retry when: Employer opens its permitted route\]/);
      assert.match(lines.find((line) => line.includes("(B — Role)")) ?? "", /: Challenge on an older posting\.$/);
      assert.match(lines.find((line) => line.startsWith("  upload ")) ?? "", /^  upload \(1\):$/);
      assert.match(lines.find((line) => line.includes("(C — Role)")) ?? "", /\[ready\]$/);
      assert.ok(lines.some((line) => line.startsWith("  to work again now: 1")));
    },
  ),
);

test(
  "status lists guides never researched or researched longer ago than guide_research_days",
  withFixture(
    {
      "people/pat-lee/resumes/active/fresh/guide.md": `---\ntype: resume-guide\nperson: pat-lee\nstatus: ready\nuse_for: [a]\nresearched: "${new Date(Date.now() - 10 * 86400000).toLocaleDateString("en-CA")}"\n---\n`,
      "people/pat-lee/resumes/active/old/guide.md": '---\ntype: resume-guide\nperson: pat-lee\nstatus: ready\nuse_for: [a]\nresearched: "2020-01-01"\n---\n',
      "people/pat-lee/resumes/active/never/guide.md": "---\ntype: resume-guide\nperson: pat-lee\nstatus: ready\nuse_for: [a]\n---\n",
    },
    async () => {
      const { lines } = await captureLog(() => command.run(["--person", "pat-lee"]));
      const text = lines.join("\n");
      assert.match(text, /guides needing research: 2/);
      assert.match(text, /old\/guide\.md \(researched 2020-01-01\)/);
      assert.match(text, /never\/guide\.md \(never researched\)/);
      assert.doesNotMatch(text, /fresh\/guide\.md/);
    },
  ),
);
