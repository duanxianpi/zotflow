/** Times as the pages show them. Local times: they hold in every time zone. */
import { describe, expect, test } from "vitest";

import { formatAgo, formatWhen, midSentence } from "ui-kit/time";

const NOW = new Date(2026, 11, 8, 11, 30).getTime();
const at = (...date: [number, number, number, number, number]) =>
    new Date(...date).toISOString();

describe("formatWhen", () => {
    test.each([
        [at(2026, 11, 8, 0, 5), "Today, 00:05"],
        [at(2026, 11, 7, 18, 20), "Yesterday, 18:20"],
        [at(2026, 11, 3, 16, 8), "Dec 3, 16:08"],
        [at(2025, 11, 3, 16, 8), "Dec 3, 2025"],
        ["", ""],
        [undefined, ""],
        ["not a time", ""],
    ])("%s", (time, text) => {
        expect(formatWhen(time, NOW)).toBe(text);
    });
});

describe("formatAgo", () => {
    test.each([
        [-30, "Just now"],
        [20, "Just now"],
        [12 * 60, "12 min ago"],
        [59 * 60, "59 min ago"],
        [90 * 60, "Today, 10:00"],
        [-3600, "Today, 12:30"],
    ])("%i seconds", (seconds, text) => {
        expect(formatAgo(NOW - seconds * 1000, NOW)).toBe(text);
    });

    test("no time", () => {
        expect(formatAgo("", NOW)).toBe("");
        expect(formatAgo("not a time", NOW)).toBe("");
    });
});

test("inside a sentence, the day is not capitalized and a month is", () => {
    expect(midSentence("Yesterday, 18:20")).toBe("yesterday, 18:20");
    expect(midSentence("Just now")).toBe("just now");
    expect(midSentence("Dec 3, 16:08")).toBe("Dec 3, 16:08");
});
