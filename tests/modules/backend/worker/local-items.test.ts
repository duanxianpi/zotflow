/** The empty fields the Local API leaves out, filled in as the Web sends them. */
import { describe, expect, test } from "vitest";

import { fillOmittedFields } from "modules/backend/worker/local-items";

describe("fillOmittedFields", () => {
    test("a regular item gets its type's fields, creators, tags, collections, relations", () => {
        const data = fillOmittedFields({
            key: "K",
            itemType: "book",
            title: "T",
        });

        expect(data).toMatchObject({
            title: "T",
            abstractNote: "",
            publisher: "",
            creators: [],
            tags: [],
            collections: [],
            relations: {},
        });
    });

    test("present values are kept", () => {
        const tags = [{ tag: "a" }];
        const data = fillOmittedFields({
            itemType: "book",
            title: "T",
            tags,
            extra: "x",
        });

        expect(data.tags).toBe(tags);
        expect(data.extra).toBe("x");
    });

    test("a child item gets no collections", () => {
        const data = fillOmittedFields({
            itemType: "note",
            parentItem: "P",
        });

        expect(data).not.toHaveProperty("collections");
        expect(data).toMatchObject({ note: "", tags: [], relations: {} });
        expect(data).not.toHaveProperty("creators");
    });

    test("an attachment gets its note and content fields", () => {
        expect(
            fillOmittedFields({ itemType: "attachment", parentItem: "P" }),
        ).toMatchObject({
            title: "",
            url: "",
            accessDate: "",
            note: "",
            contentType: "",
            charset: "",
        });
    });

    test("annotationText only for highlights and underlines", () => {
        const highlight = fillOmittedFields({
            itemType: "annotation",
            parentItem: "A",
            annotationType: "highlight",
        });
        const ink = fillOmittedFields({
            itemType: "annotation",
            parentItem: "A",
            annotationType: "ink",
        });

        expect(highlight).toMatchObject({
            annotationText: "",
            annotationComment: "",
            annotationPageLabel: "",
        });
        expect(ink).not.toHaveProperty("annotationText");
        expect(ink).not.toHaveProperty("collections");
        expect(ink.annotationComment).toBe("");
    });

    test("does not change its argument", () => {
        const raw = { itemType: "book" };
        fillOmittedFields(raw);
        expect(raw).toEqual({ itemType: "book" });
    });
});
