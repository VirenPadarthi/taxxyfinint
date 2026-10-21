import { describe, expect, it } from "vitest";
import { LIMITS, isFileTooLarge, isOverLimit } from "./limits";

describe("usage limits", () => {
  it("allows 10 documents per day, blocks the 11th", () => {
    expect(isOverLimit(9, LIMITS.documentsPerDay)).toBe(false);
    expect(isOverLimit(10, LIMITS.documentsPerDay)).toBe(true);
  });
  it("blocks assistant after 60 messages per day", () => {
    expect(isOverLimit(59, LIMITS.assistantMessagesPerDay)).toBe(false);
    expect(isOverLimit(60, LIMITS.assistantMessagesPerDay)).toBe(true);
  });
  it("caps files at 15 MB", () => {
    expect(isFileTooLarge(15 * 1024 * 1024)).toBe(false);
    expect(isFileTooLarge(15 * 1024 * 1024 + 1)).toBe(true);
  });
});
