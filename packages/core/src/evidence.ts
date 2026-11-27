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
  _quote: string,
  _documentText: string,
): EvidenceMatch | null {
  throw new Error("not implemented");
}
