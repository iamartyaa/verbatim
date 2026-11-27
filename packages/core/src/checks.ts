import type { CheckedValue, ExpectedField, ExtractionOutput } from "./types.js";

/**
 * Turns the LLM's answer into one CheckedValue per expected field, in the order of `expected`.
 * Fields the LLM returned that were not asked for are dropped. docs/spec.md section 7.
 *
 * A value becomes a gap (value null, evidence null, offsets null, gapReason set) at the first
 * of these that applies, with exactly these reasons:
 *  1. the field is missing from the output  -> "The model did not return this field."
 *  2. value is null                         -> the model's own reason, or "The model gave no reason." when that is empty
 *  3. the value does not fit its type       -> `The model returned "<value>", which is not a valid <type>.`
 *  4. the quote is missing or not found     -> "The quote was not found in the document text."
 *
 * Value formats: date is YYYY-MM-DD and a real calendar date; money, percent and number are
 * plain digits with an optional minus and an optional dot part ("5230.29", "4.2", "24");
 * string is anything non-empty after trimming.
 *
 * For a value that passes, evidence is the matched text FROM THE DOCUMENT with its offsets
 * (see findEvidence), not the model's copy, and the value is stored trimmed.
 */
export function checkExtraction(
  _expected: ExpectedField[],
  _output: ExtractionOutput,
  _documentText: string,
): CheckedValue[] {
  throw new Error("not implemented");
}
