/**
 * `common/zotero/fields`: base-field resolution against the generated
 * schema map, mirroring Zotero's `getField(field, false, true)`.
 */
import { describe, test, expect } from "vitest";

import { getField } from "common/zotero/fields";

describe("getField", () => {
    test.each([
        ["case", "caseName", "title"],
        ["statute", "nameOfAct", "title"],
        ["email", "subject", "title"],
        ["bookSection", "bookTitle", "publicationTitle"],
        ["conferencePaper", "proceedingsTitle", "publicationTitle"],
        ["webpage", "websiteTitle", "publicationTitle"],
        ["thesis", "university", "publisher"],
        ["report", "institution", "publisher"],
        ["patent", "issueDate", "date"],
        ["case", "dateDecided", "date"],
        ["case", "court", "authority"],
        ["case", "docketNumber", "number"],
    ])("a %s's %s stands in for %s", (itemType, specific, base) => {
        expect(getField({ itemType, [specific]: "value" }, base)).toBe("value");
    });

    test("a field the type holds directly is read as-is", () => {
        expect(
            getField({ itemType: "journalArticle", title: "Direct" }, "title"),
        ).toBe("Direct");
    });

    test("the type-specific name still resolves to itself", () => {
        expect(
            getField({ itemType: "case", caseName: "Roe" }, "caseName"),
        ).toBe("Roe");
    });

    test("a direct value wins over the mapped one", () => {
        expect(
            getField({ itemType: "case", title: "T", caseName: "C" }, "title"),
        ).toBe("T");
    });

    test("empty strings fall through to the mapped field", () => {
        expect(
            getField({ itemType: "case", title: "", caseName: "C" }, "title"),
        ).toBe("C");
    });

    test("an unmapped type or missing field yields undefined", () => {
        expect(
            getField({ itemType: "journalArticle" }, "title"),
        ).toBeUndefined();
        expect(getField({ itemType: "unknownType" }, "title")).toBeUndefined();
        expect(
            getField({ itemType: "case", caseName: "" }, "title"),
        ).toBeUndefined();
    });

    test("non-string values are ignored", () => {
        expect(
            getField({ itemType: "journalArticle", title: 42 }, "title"),
        ).toBeUndefined();
    });
});
