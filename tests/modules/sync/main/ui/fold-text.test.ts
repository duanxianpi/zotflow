/** Long unchanged text is shown by its ends. */
import { expect, test } from "vitest";

import { foldText } from "modules/sync/main/ui/fold-text";

const between = { first: false, last: false };

test("short text stays whole", () => {
    expect(foldText("word ".repeat(40), between)).toBeUndefined();
});

test("keeps both ends, cut between words", () => {
    const text = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    const ends = foldText(text, between)!;
    expect(text.startsWith(`${ends.head} `)).toBe(true);
    expect(text.endsWith(` ${ends.tail}`)).toBe(true);
    expect(ends.head.length).toBeGreaterThanOrEqual(60);
    expect(ends.head.length + ends.tail.length).toBeLessThan(170);
});

test("text before the first change and after the last one has one end", () => {
    const text = "word ".repeat(80);
    expect(foldText(text, { first: true, last: false })!.head).toBe("");
    expect(foldText(text, { first: false, last: true })!.tail).toBe("");
});

test("text without spaces is cut too, and no character in two", () => {
    expect(foldText("文".repeat(400), between)).toEqual({
        head: "文".repeat(60),
        tail: "文".repeat(60),
    });
    const { head, tail } = foldText(`a${"😀".repeat(300)}`, between)!;
    // Half a character cannot be encoded.
    for (const end of [head, tail])
        expect(() => encodeURIComponent(end)).not.toThrow();
});
