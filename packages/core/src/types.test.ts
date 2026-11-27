import { expect, test } from "vitest";
import { reviewRequestSchema } from "./types.js";

// The API sends the first message to the reviewer unchanged, so each one must read as plain words.
const firstMessage = (body: unknown) =>
  reviewRequestSchema.safeParse(body).error?.issues[0]?.message;

test("a bad review body is explained in plain words", () => {
  expect(firstMessage({})).toBe('The action must be "approve" or "correct"');
  expect(firstMessage({ action: "delete" })).toBe(
    'The action must be "approve" or "correct"',
  );
  expect(firstMessage({ action: "correct" })).toBe(
    "A correction needs a value",
  );
  expect(firstMessage({ action: "correct", value: "  " })).toBe(
    "A correction needs a value",
  );
  expect(firstMessage({ action: "correct", value: "1", note: 7 })).toBe(
    "The note must be text",
  );
});

test("a good review body passes and is trimmed", () => {
  expect(reviewRequestSchema.parse({ action: "approve" })).toEqual({
    action: "approve",
  });
  expect(
    reviewRequestSchema.parse({ action: "correct", value: " 5230.29 " }),
  ).toEqual({ action: "correct", value: "5230.29" });
});
