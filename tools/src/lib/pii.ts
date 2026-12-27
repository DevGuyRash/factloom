// Personal-data guard: detectors for secrets and PII-shaped values, plus the allowlist they
// respect. Also holds the shared docx/pdf-to-text pipeline, used by the active-variants check
// (resume text must carry no draft markers) and by callers that only need the extracted text.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import JSZip from "jszip";
import YAML from "yaml";
import { dataLayers } from "./layers.ts";

// The distribution's own pdftotext first, then whatever PATH finds: sandbox wrappers placed earlier on
// PATH (such as firejail's) can be unable to read files in the temp directory.
const PDFTOTEXT_CANDIDATES = ["/usr/bin/pdftotext", "pdftotext"];

async function extractDocxText(content: Buffer): Promise<string | null> {
  try {
    const zip = await JSZip.loadAsync(content);
    if (!zip.file("word/document.xml")) return null;
    const parts: string[] = [];
    for (const name of Object.keys(zip.files)) {
      if (/^word\/(document|header\d*|footer\d*)\.xml$/.test(name)) parts.push(await zip.files[name].async("text"));
    }
    // Only the text runs (<w:t>), with tabs, breaks, and paragraph ends as separators: the numbers in
    // drawing offsets and field codes are not text and would read as long digit runs.
    let text = "";
    for (const m of parts.join("\n").matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:(?:br|cr)\b[^>]*\/>|<\/w:p>/g)) {
      if (m[1] !== undefined) text += m[1];
      else text += m[0].startsWith("<w:tab") ? "\t" : "\n";
    }
    return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e] ?? _);
  } catch {
    return null;
  }
}

export type DocumentTextResult =
  | { status: "ok"; text: string }
  | { status: "unavailable" | "unreadable" | "unsupported" };

function extractPdfText(source: string | Buffer): DocumentTextResult {
  let failed = false;
  for (const bin of PDFTOTEXT_CANDIDATES) {
    try {
      // Do not surface extractor diagnostics, which can include private file data.
      const text = typeof source === "string"
        ? execFileSync(bin, [source, "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
        : execFileSync(bin, ["-", "-"], { input: source, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] });
      return { status: "ok", text };
    } catch (error) {
      // A later candidate can still read it. If none does, remember any failure other than a missing executable.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed = true;
    }
  }
  return { status: failed ? "unreadable" : "unavailable" };
}

/** A successful read can still yield empty text, e.g. for an image-only PDF. */
export async function extractDocumentTextResult(path: string): Promise<DocumentTextResult> {
  const lower = path.toLowerCase();
  if (lower.endsWith(".docx")) {
    try {
      const text = await extractDocxText(readFileSync(path));
      return text === null ? { status: "unreadable" } : { status: "ok", text };
    } catch { return { status: "unreadable" }; }
  }
  if (lower.endsWith(".pdf")) return extractPdfText(path);
  return { status: "unsupported" };
}

/** Convenience wrapper for callers that only need readable text or a fallback. */
export async function extractDocumentText(path: string): Promise<string | null> {
  const result = await extractDocumentTextResult(path);
  return result.status === "ok" ? result.text : null;
}

/** Decode already captured bytes. The name is used only to select the format, never reopened. */
export async function extractDocumentTextFromBytes(name: string, content: Buffer): Promise<string | null> {
  const lower = name.toLowerCase();
  if (lower.endsWith(".docx")) return extractDocxText(content);
  if (lower.endsWith(".pdf")) {
    const result = extractPdfText(content);
    return result.status === "ok" ? result.text : null;
  }
  return null;
}

export type Finding = { file: string; line: number; kind: string; snippet: string };
/** `home`: street addresses kept in the people's private files, which no rule about employers' addresses ever lets through. */
export type Allowlist = { paths: string[]; strings: string[]; home?: string[] };

/** Merge allowlist YAML from one source of truth (the working tree or the Git index). */
export function parseAllowlists(contents: Iterable<string>): Allowlist {
  const out: Allowlist = { paths: [], strings: [] };
  for (const content of contents) {
    try {
      const data = (YAML.parse(content) ?? {}) as Record<string, unknown>;
      if (Array.isArray(data.paths)) out.paths.push(...data.paths.map(String));
      if (Array.isArray(data.strings)) out.strings.push(...data.strings.map(String));
    } catch {
      // An unreadable allowlist allows nothing extra.
    }
  }
  return out;
}

/** Allowlist entries from shared/pii-allow.yaml and custom/pii-allow.yaml: path globs and/or exact matched strings. */
export function loadAllowlist(root: string): Allowlist {
  return { ...parseAllowlists(dataLayers("pii-allow.yaml", root).flatMap((path) => {
    try { return [readFileSync(path, "utf8")]; } catch { return []; }
  })), home: homeAddresses(root) };
}

/** Street addresses in the people's git-ignored files (`private.local.md`, the session's answers). */
export function homeAddresses(root: string): string[] {
  const people = join(root, "people");
  if (!existsSync(people)) return [];
  return readdirSync(people, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => {
    const dir = join(people, e.name);
    return readdirSync(dir).filter((f) => /\.local\.md$/.test(f)).flatMap((f) => [...readFileSync(join(dir, f), "utf8").matchAll(ADDRESS)].map((m) => plainAddress(m[0])));
  });
}

const plainAddress = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The employer's public addresses an application record names as such (`app details`), in the form they are compared in. */
function employerAddresses(relPath: string, text: string): string[] {
  if (!/^people\/[^/]+\/applications\/[^/]+\/record\.md$/.test(relPath.replace(/\\/g, "/"))) return [];
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  try {
    const data = (block ? YAML.parse(block) : null) as Record<string, { address?: unknown } | undefined> | null;
    return [data?.address_of_record?.address, data?.alternate_location?.address].filter((a): a is string => typeof a === "string").map(plainAddress);
  } catch {
    return [];
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Minimal glob: `**` crosses path segments, `*` stays within one. */
export function globMatch(pattern: string, value: string): boolean {
  const re = new RegExp(`^${pattern.split("**").map((seg) => seg.split("*").map(escapeRe).join("[^/]*")).join(".*")}$`);
  return re.test(value);
}

export function isAllowed(relPath: string, matched: string, allow: Allowlist): boolean {
  if (allow.strings.includes(matched)) return true;
  return allow.paths.some((p) => globMatch(p, relPath));
}

/** Never print a full matched secret: keep only its first/last character. */
export function mask(s: string): string {
  if (s.length <= 4) return "*".repeat(s.length);
  return `${s.slice(0, 1)}${"*".repeat(s.length - 2)}${s.slice(-1)}`;
}

const SSN = /\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
const BIRTH_DATE = /\b(?:dob|date of birth|birth ?date|born)\b[^0-9\n]{0,20}(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})/gi;
const CARD_CANDIDATE = /\b(?:\d[ -]?){13,19}\b/g;
const API_KEY = /\b(?:sk-[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
// A pre-signed storage link (an uploaded resume's preview, a download) grants access to whoever holds it.
const SIGNED_URL = /[?&](?:X-Amz-Signature|X-Amz-Security-Token|X-Goog-Signature|sig(?=[^&\s]*%[0-9A-Fa-f]{2}))=[^&\s"')<>]{16,}/g;
const STREET_SUFFIX = "(?:Street|St|Avenue|Ave|Boulevard|Blvd|Drive|Dr|Lane|Ln|Road|Rd|Court|Ct|Circle|Cir|Place|Pl|Way|Terrace|Ter|Trail|Trl|Parkway|Pkwy|Highway|Hwy|Square|Sq)";
// Single spacing and a letter in every street-name word: docx layout numbers separated by long runs
// of spaces ("316470    363040    St.") are not addresses.
const ADDRESS = new RegExp(`\\b\\d{1,6}[ \\t]{1,2}(?:(?=[A-Za-z0-9.']*[A-Za-z])[A-Za-z0-9.']+[ \\t]{1,2}){1,4}${STREET_SUFFIX}\\b\\.?`, "gi");

function luhn(raw: string): boolean {
  const d = raw.replace(/[ -]/g, "");
  if (!/^\d{13,19}$/.test(d)) return false;
  let sum = 0;
  let alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0 && d.length >= 13;
}

/** The long numbers in a text's web links: a job site's posting id is as long as a card number, and one in ten passes its checksum. */
export const linkedNumbers = (text: string): Set<string> => new Set([...text.matchAll(/https?:\/\/[^\s"'<>)]+/g)].flatMap(([url]) => url.match(/\d{13,19}/g) ?? []));

/** Runs every detector over one line; callers mask before printing. `linked`: ids the whole text's links name, which the line may repeat. */
export function scanLine(line: string, linked = linkedNumbers(line)): { kind: string; match: string }[] {
  const hits: { kind: string; match: string }[] = [];
  for (const m of line.matchAll(SSN)) hits.push({ kind: "ssn", match: m[0] });
  for (const m of line.matchAll(BIRTH_DATE)) hits.push({ kind: "birth-date", match: m[0] });
  for (const m of line.matchAll(CARD_CANDIDATE)) if (luhn(m[0]) && !linked.has(m[0].replace(/[ -]/g, ""))) hits.push({ kind: "card-number", match: m[0] });
  for (const m of line.matchAll(API_KEY)) hits.push({ kind: "api-key", match: m[0] });
  for (const m of line.matchAll(SIGNED_URL)) hits.push({ kind: "signed-url", match: m[0] });
  for (const m of line.matchAll(ADDRESS)) hits.push({ kind: "street-address", match: m[0] });
  return hits;
}

/** Extensions `resumes pii` reads as plain text (docx is handled separately, via extraction). */
export const SCAN_TEXT_EXTENSIONS = [".md", ".txt", ".yaml", ".yml", ".json", ".jsonl", ".ts", ".csv"];

function walkAll(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** Every file under people/, custom/, and shared/ that `resumes pii` knows how to read. */
export function listScannableFiles(root: string): string[] {
  const all = [...walkAll(join(root, "people")), ...walkAll(join(root, "custom")), ...walkAll(join(root, "shared"))];
  return all.filter((f) => {
    const lower = f.toLowerCase();
    return lower.endsWith(".docx") || SCAN_TEXT_EXTENSIONS.some((e) => lower.endsWith(e));
  });
}

const IMAGE = /\.(?:png|jpe?g|webp|gif|heic|bmp|tiff?)$/i;

/** Scan supplied bytes, so indexed content never needs a working-tree copy or a temporary file. */
export async function scanContent(content: Buffer, relPath: string, allow: Allowlist): Promise<Finding[]> {
  const lower = relPath.toLowerCase();
  // No text scan reads a picture, and a picture of a filled form shows the address, phone, and answers. In an
  // application, only the submission proof (`app submit --proof` saves it as confirmation.*) is committed.
  if (IMAGE.test(lower)) {
    const inApplication = /^people\/[^/]+\/applications\//.test(relPath.replace(/\\/g, "/"));
    if (!inApplication || basename(relPath).startsWith("confirmation.") || isAllowed(relPath, "", allow)) return [];
    return [{ file: relPath, line: 0, kind: "screenshot", snippet: "a picture can show private details no scan reads: rename it *.local.* (git ignores those) or delete it" }];
  }
  let text: string | null = null;
  if (lower.endsWith(".docx")) {
    text = await extractDocxText(content);
    if (text === null) return [{ file: relPath, line: 0, kind: "unreadable-document", snippet: "could not read DOCX text; repair or remove this document before committing" }];
  } else if (SCAN_TEXT_EXTENSIONS.some((e) => lower.endsWith(e))) text = content.toString("utf8");
  if (text == null) return [];
  const out: Finding[] = [];
  const employer = employerAddresses(relPath, text);
  // A saved posting is the employer's own public page.
  const posting = /^people\/[^/]+\/applications\/[^/]+\/posting\.md$/.test(relPath.replace(/\\/g, "/"));
  const isEmployers = (match: string) => {
    const plain = plainAddress(match);
    return (posting || employer.some((a) => a.includes(plain))) && !(allow.home ?? []).some((h) => h.includes(plain) || plain.includes(h));
  };
  const lines = text.split(/\r?\n/), linked = linkedNumbers(text);
  for (let i = 0; i < lines.length; i++) {
    for (const hit of scanLine(lines[i], linked)) {
      if (isAllowed(relPath, hit.match, allow) || (hit.kind === "street-address" && isEmployers(hit.match))) continue;
      out.push({ file: relPath, line: i + 1, kind: hit.kind, snippet: mask(hit.match) });
    }
  }
  return out;
}

/** Scans one working-tree file (by absolute `path`, reported as `relPath`). */
export async function scanFile(path: string, relPath: string, allow: Allowlist): Promise<Finding[]> {
  if (IMAGE.test(path)) return scanContent(Buffer.alloc(0), relPath, allow);
  const lower = path.toLowerCase();
  if (!lower.endsWith(".docx") && !SCAN_TEXT_EXTENSIONS.some((extension) => lower.endsWith(extension))) return [];
  let content: Buffer;
  try { content = readFileSync(path); } catch { return []; }
  return scanContent(content, relPath, allow);
}
