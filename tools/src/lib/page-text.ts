// The text of a job posting as a page gives it: plain text as it is, or the page's own HTML (`curl <link>` piped in),
// so that a posting is saved whole without an agent reading it out or summing it up. What a reader sees on the page is
// always kept, since the scam screening works from this text; the page's own site menus are not.
import { readFileSync } from "node:fs";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", hellip: "…" };
const decode = (text: string) => text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, dec, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? whole;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
});

const isHtml = (text: string) => /^\s*<(?:!doctype|html|\?xml)\b/i.test(text) || /<\/(?:p|div|li|ul|span|h[1-6])>/i.test(text);

function stripTags(html: string): string {
  return decode(html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|head|template|nav|footer|select)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\b[^>]*>|<\/(?:p|div|ul|ol|h[1-6]|section|tr|dt|dd)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " "))
    .replace(/[ \t\u00a0]+/g, " ").replace(/ ([,.;:!?)])/g, "$1").replace(/^ /gm, "");
}

/** What the JobPosting data that job boards put in their pages for search engines says of each job. */
function jobPostings(html: string): string[] {
  const found = new Set<string>();
  for (const [, json] of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let data: unknown;
    try { data = JSON.parse(json); } catch { continue; }
    const queue: unknown[] = [data];
    for (let n = 0; queue.length && n < 1000; n++) {
      const item = queue.shift();
      if (Array.isArray(item)) queue.push(...item);
      else if (item && typeof item === "object") {
        const node = item as Record<string, unknown>;
        if ([node["@type"]].flat().includes("JobPosting")) {
          const told = ["description", "responsibilities", "qualifications", "skills", "experienceRequirements"].map((k) => node[k]).filter((v): v is string => typeof v === "string");
          if (told.length) found.add(told.join("\n\n"));
        }
        if (node["@graph"]) queue.push(node["@graph"]);
      }
    }
  }
  return [...found];
}

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A posting's text from a file, or from standard input with `-`. */
export function pageText(file: string): string {
  const raw = readFileSync(file === "-" ? 0 : file, "utf8");
  let text = raw;
  if (isHtml(raw)) {
    text = stripTags(raw);
    // A page built by scripts shows nothing here, and its data still has the description. With several, none is known to be this job's.
    const [description, another] = jobPostings(raw);
    if (description !== undefined && another === undefined) {
      // Some boards escape the description's own HTML once more.
      const told = stripTags(isHtml(description) ? description : decode(description));
      if (!letters(text).includes(letters(told).slice(0, 200))) text = `${told}\n\n${text}`;
    }
  }
  return text.replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}
