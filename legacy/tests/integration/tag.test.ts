import { beforeEach, describe, expect, test } from "vitest";
import { TagService } from "worker/services/tag";
import { DEFAULT_SETTINGS } from "settings/types";
import { db, resetDb, seedItem } from "../fakes/db";
import { createFakeParentHost } from "../fakes/parent-host";

const LIB = 1;
const OLD = "2020-01-01T00:00:00Z";

describe("TagService.setItemTags", () => {
    beforeEach(() => resetDb());

    test("stamps dateModified like every other local edit", async () => {
        await seedItem({ libraryID: LIB, key: "ITEMKEY1", dateModified: OLD });
        const tags = new TagService(DEFAULT_SETTINGS, createFakeParentHost());

        await tags.setItemTags(LIB, "ITEMKEY1", [{ tag: "t" }]);

        expect((await db.items.get([LIB, "ITEMKEY1"]))!.dateModified).not.toBe(OLD);
    });
});
