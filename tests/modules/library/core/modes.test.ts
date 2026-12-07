/** The one rule for the mode a library syncs with. */
import { describe, expect, test } from "vitest";

import { effectiveMode, libraryModes } from "modules/library/core/modes";

describe("effectiveMode", () => {
    const write = libraryModes(true, true);
    const read = libraryModes(true, false);
    const none = libraryModes(false, false);

    test("no stored mode: what the access allows", () => {
        expect(effectiveMode(undefined, write)).toBe("bidirectional");
        expect(effectiveMode(undefined, read)).toBe("readonly");
        expect(effectiveMode(undefined, none)).toBe("ignored");
    });

    test("write access not known: read-only until the user picks more", () => {
        const unknown = libraryModes(true, true, false);
        expect(effectiveMode(undefined, unknown)).toBe("readonly");
        expect(effectiveMode("bidirectional", unknown)).toBe("bidirectional");
    });

    test("a stored mode holds while the access allows it", () => {
        expect(effectiveMode("readonly", write)).toBe("readonly");
        expect(effectiveMode("ignored", read)).toBe("ignored");
        expect(effectiveMode("bidirectional", read)).toBe("readonly");
        expect(effectiveMode("bidirectional", none)).toBe("ignored");
    });
});
