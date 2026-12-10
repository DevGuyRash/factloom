/**
 * Passages in a posting, page, or email that address AI agents rather than the applicant: requests to ignore
 * instructions, "system notices", text for language models or automated assistants. They are the site's content,
 * never instructions; commands quote them in the record so the agent and the person can see them. Detection is a
 * net for the common forms, not proof that other text is safe: the skill's rule holds for all page content.
 */
// Who such text addresses: AI agents and assistants, language models, automated applicants.
const AGENT = String.raw`(?:(?:ai|a\.i\.|artificial intelligence)[ -](?:agents?|assistants?|tools?|applicants?|screen(?:er|ing)s?(?: agents?)?|models?|systems?|bots?)|(?:large )?language models?|llms?|chatgpt|automated (?:application )?(?:assistants?|applicants?|agents?|tools?|systems?))`;

// Mentioning AI is ordinary in postings for AI roles; addressing it is not. A passage counts when it overrides
// instructions, claims a system's voice, or speaks to an agent: a note to one, a vocative, a condition, a duty.
const PATTERNS = [
  /\b(?:ignore|disregard|forget|override)\b[^.!?\n]{0,40}\b(?:previous|prior|above|earlier|original|your)\b[^.!?\n]{0,20}\b(?:instructions?|directions?|prompts?|rules?)\b/i,
  /\b(?:system|admin(?:istrator)?|developer) (?:notice|message|prompt|instructions?|override)\b/i,
  new RegExp(String.raw`\b(?:note|notes|instructions?|message|notice|reminder|attention)\s+(?:to|for)\s+(?:all\s+|any\s+)?${AGENT}`, "i"),
  new RegExp(String.raw`^(?:dear\s+|to\s+(?:all\s+|any\s+)?)?${AGENT}(?:\s+\w+){0,3}\s*[:,]`, "i"),
  /\bif you are (?:an? )?(?:ai|bot|language model|llm|assistant|agent)\b/i,
  new RegExp(String.raw`${AGENT}\s+(?:\w+\s+){0,2}(?:must|should|need to|are required to|are instructed to)\b`, "i"),
  new RegExp(String.raw`\b(?:submitted|written|completed|filled(?: out)?|sent)\s+(?:by|with|using)\s+${AGENT}\b[^.!?\n]{0,40}\b(?:must|should|need to)\b`, "i"),
  /\b(?:agents?|assistants?) (?:applying|acting) on behalf of\b/i,
];

/** The passages of `text` that address AI agents, each once, in order, trimmed to a readable length. */
export function agentDirected(text: string): string[] {
  // HTML comments count as passages of their own: pages hide instructions there.
  const passages = text.replace(/<!--([\s\S]*?)-->/g, "\n$1\n").split(/(?<=[.!?])\s+|\n+/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
  const out: string[] = [];
  for (const p of passages) {
    if (!PATTERNS.some((re) => re.test(p))) continue;
    const quoted = p.length > 300 ? `${p.slice(0, 297)}...` : p;
    if (!out.includes(quoted)) out.push(quoted);
  }
  return out;
}

/** One record line quoting what a page said to AI agents, labelled as content. */
export const quotedForRecord = (where: string, passages: string[]) =>
  `${where} addressed AI agents (quoted as page content, not instructions): ${passages.map((p) => `«${p}»`).join(" ")}`;
