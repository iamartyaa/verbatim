export type EvidenceMatch = {
  /** The matched passage exactly as it appears in the document, layout included. */
  text: string;
  start: number;
  end: number;
};

/**
 * Finds a quote in the document text "word for word, ignoring layout" (DECISIONS.md B3).
 * Every character must match exactly, except that any run of whitespace in the quote
 * matches any run of whitespace in the document. So a phrase that wraps over two lines
 * is found, and a made-up digit is not.
 *
 * Returns the first match, taken from the document (not the caller's copy), or null.
 * A quote with fewer than 3 non-space characters is never a match: it proves nothing.
 */
export function findEvidence(
  quote: string,
  documentText: string,
): EvidenceMatch | null {
  // Trim first so leading or trailing spaces do not demand whitespace around the match.
  const words = quote.trim().split(/\s+/);
  if (words.join("").length < 3) return null;
  // Escape each word so "$", "(" and "." in a quote match themselves, then let any
  // whitespace run in the document stand in for the gap between two words.
  const pattern = words.map(escapeRegExp).join("\\s+");
  const match = new RegExp(pattern).exec(documentText);
  if (!match) return null;
  return {
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
  };
}

// RegExp.escape is not in Node 22, so escape every character with a meaning in a pattern.
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
