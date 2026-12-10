import { readFileSync, writeFileSync } from "node:fs";
import YAML from "yaml";

export type Doc<T = Record<string, unknown>> = { data: T; body: string };

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/** Splits Markdown into its YAML frontmatter and body; `data` is null when there is no frontmatter. */
export function parse(text: string): { data: Record<string, unknown> | null; body: string } {
  const m = text.match(FENCE);
  if (!m) return { data: null, body: text };
  const data = YAML.parse(m[1]) ?? {};
  if (typeof data !== "object" || Array.isArray(data)) throw new Error("frontmatter is not a mapping");
  return { data: data as Record<string, unknown>, body: m[2] };
}

export function stringify(data: Record<string, unknown>, body = ""): string {
  const yaml = YAML.stringify(data, { lineWidth: 0 }).trimEnd();
  return `---\n${yaml}\n---\n${body.startsWith("\n") || body === "" ? body : `\n${body}`}`;
}

export function readDoc<T = Record<string, unknown>>(path: string): Doc<T> {
  const { data, body } = parse(readFileSync(path, "utf8"));
  if (!data) throw new Error(`${path}: missing frontmatter`);
  return { data: data as T, body };
}

/** What each file's frontmatter held when last peeked at, kept with the text it was parsed from. */
const peeked = new Map<string, { text: string; data: Record<string, unknown> | null }>();

/**
 * Reads only the frontmatter; null when the file has none or it does not parse. Commands look documents up by type
 * over and over, so a file whose text has not changed is not parsed again. Each caller gets its own copy.
 */
export const peek = (path: string): Record<string, unknown> | null => structuredClone(known(path));

/** The frontmatter `type` of a file, or undefined. */
export const typeOf = (path: string): unknown => known(path)?.type;

function known(path: string): Record<string, unknown> | null {
  try {
    const text = readFileSync(path, "utf8");
    const last = peeked.get(path);
    if (last?.text === text) return last.data;
    let data: Record<string, unknown> | null = null;
    try {
      data = parse(text).data;
    } catch { /* does not parse: null, as for a file without frontmatter */ }
    peeked.set(path, { text, data });
    return data;
  } catch {
    return null;
  }
}

export function writeDoc(path: string, data: Record<string, unknown>, body = ""): void {
  writeFileSync(path, stringify(data, body));
}
