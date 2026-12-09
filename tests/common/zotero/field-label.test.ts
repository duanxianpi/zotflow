import { expect, test } from "vitest";

import { fieldLabel } from "common/zotero/field-label";

test.each([
    ["title", "Title"],
    ["abstractNote", "Abstract"],
    ["seriesTitle", "Series title"],
    ["DOI", "DOI"],
    ["url", "URL"],
])("%s is %s", (field, label) => {
    expect(fieldLabel(field)).toBe(label);
});
