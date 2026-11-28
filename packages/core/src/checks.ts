import { findEvidence } from "./evidence.js";
import {
  type CheckedValue,
  type ExpectedField,
  type ExtractionOutput,
  type FieldType,
  openExtractionOutputSchema,
} from "./types.js";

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
  expected: ExpectedField[],
  output: ExtractionOutput,
  documentText: string,
): CheckedValue[] {
  // Walking `expected` (not the output) gives the order and drops fields nobody asked for.
  return expected.map(({ field, type }) => {
    const gap = (gapReason: string): CheckedValue => ({
      field,
      fieldType: type,
      value: null,
      evidence: null,
      evidenceStart: null,
      evidenceEnd: null,
      gapReason,
    });

    // If the model repeats a field, the first answer wins.
    const answer = output.fields.find((f) => f.field === field);
    if (!answer) return gap("The model did not return this field.");
    if (answer.value === null) {
      return gap(answer.reason?.trim() || "The model gave no reason.");
    }
    const value = answer.value.trim();
    if (!fitsType(value, type)) {
      return gap(
        `The model returned "${answer.value}", which is not a valid ${type}.`,
      );
    }
    const match =
      answer.evidence === null
        ? null
        : findEvidence(answer.evidence, documentText);
    if (!match) return gap("The quote was not found in the document text.");

    return {
      field,
      fieldType: type,
      value,
      evidence: match.text,
      evidenceStart: match.start,
      evidenceEnd: match.end,
      gapReason: null,
    };
  });
}

/** Whether a value is written the way its type is stored. Also used for values typed by a reviewer. */
export function fitsType(value: string, type: FieldType): boolean {
  switch (type) {
    case "string":
      return value.length > 0;
    case "date": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      // Date rolls 2025-02-30 over to March 2, so a round trip back to the same text
      // is what proves the day exists.
      const date = new Date(`${value}T00:00:00Z`);
      return (
        !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value
      );
    }
    // Plain digits only: no "$", "%" or thousands commas, so the stored form is one shape.
    case "money":
    case "percent":
    case "number":
      return /^-?\d+(\.\d+)?$/.test(value);
  }
}

/** "Policy No." -> "policy_no". One spelling per field, so the unique (version, field) key holds. */
export function fieldName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
}

/** The most fields the model may add by itself for one "other" document. */
export const MAX_OPEN_FIELDS = 20;

/**
 * Reads the model's answer for an "other" document, where the model picks the fields.
 * Returns the field list to check against and the answer with tidy field names, or null when
 * the answer does not have the open shape.
 *
 * `asked` are the fields named in the prompt (the last version's fields); they come first and
 * keep their types. After them come the fields the model added, in its order, at most
 * MAX_OPEN_FIELDS, each name once. A field the model added only to say it is missing is
 * dropped: nobody asked for it, so it is not a gap.
 */
export function readOpenAnswer(
  raw: unknown,
  asked: ExpectedField[],
): { expected: ExpectedField[]; output: ExtractionOutput } | null {
  const parsed = openExtractionOutputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const expected = [...asked];
  const fields: ExtractionOutput["fields"] = [];
  for (const { type, ...answer } of parsed.data.fields) {
    const field = fieldName(answer.field);
    if (!field) continue;
    const known = expected.some((e) => e.field === field);
    if (!known) {
      if (answer.value === null) continue;
      if (expected.length >= asked.length + MAX_OPEN_FIELDS) continue;
      expected.push({ field, type });
    }
    fields.push({ ...answer, field });
  }
  return { expected, output: { fields } };
}
