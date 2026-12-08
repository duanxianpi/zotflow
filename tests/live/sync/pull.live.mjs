// Pull: the server's state arriving locally — first sync, remote edits,
// remote deletes and trash, and what a sync with nothing to do sends.

import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

import {
    fact,
    fixtures,
    key,
    local,
    pathOf,
    remote,
    requests,
    reset,
    syncAndWrites,
} from "./lib.mjs";

const F = import.meta.filename;

beforeEach(reset);

describe("first sync", () => {
    test("every fixture object arrives, clean, at the server's version", async () => {
        const rows = new Map((await local.rows()).map((r) => [r.key, r]));
        for (const item of fixtures.items) {
            const row = rows.get(item.key);
            assert.ok(row, `${item.id} missing locally`);
            assert.equal(row.syncStatus, "synced", item.id);
        }
        assert.deepEqual(await local.conflicts(), []);
        const server = await remote.get(key("attention"));
        assert.equal(rows.get(key("attention")).version, server.version);
        fact(F, "fixture items synced", fixtures.items.length);
    });

    test("base-mapped titles come from the type's own field", async () => {
        // case → caseName, statute → nameOfAct: the server sends no `title`.
        const caseRow = await local.row(key("legal-case"));
        const statute = await local.row(key("legal-statute"));
        assert.ok(caseRow.title.length > 0, "case title");
        assert.equal(caseRow.title, caseRow.raw.data.caseName);
        assert.equal(statute.title, statute.raw.data.nameOfAct);
    });

    test("every annotation type arrives under its attachment", async () => {
        const rows = await local.rows();
        const expected = fixtures.items.filter(
            (i) => i.data.itemType === "annotation",
        );
        for (const a of expected) {
            const row = rows.find((r) => r.key === a.key);
            assert.ok(row, `${a.id} missing`);
            assert.equal(row.parentItem, a.data.parentItem);
            assert.equal(row.raw.data.annotationType, a.data.annotationType);
        }
        fact(F, "annotation types", [
            ...new Set(expected.map((a) => a.data.annotationType)),
        ]);
    });

    test("an item in the trash arrives trashed", async () => {
        assert.equal((await local.row(key("trashed-document"))).trashed, 1);
    });

    test("the local library version equals the server's", async () => {
        assert.equal(
            (await local.library()).itemVersion,
            await remote.libraryVersion(),
        );
    });
});

describe("remote changes", () => {
    test("an edit is pulled and the row stays clean", async () => {
        await remote.patch(key("attention"), {
            title: "Attention (edited remotely)",
        });
        const w = await syncAndWrites();

        const row = await local.row(key("attention"));
        assert.equal(row.title, "Attention (edited remotely)");
        assert.equal(row.syncStatus, "synced");
        assert.equal(row.version, (await remote.get(key("attention"))).version);
        assert.deepEqual(w, [], "a pull writes nothing");
    });

    test("deleting a child note removes it locally", async () => {
        await remote.delete(key("attention-note"));
        await local.sync();
        assert.equal(await local.row(key("attention-note")), undefined);
        assert.ok(await local.row(key("attention")), "parent untouched");
    });

    test("deleting an item removes it and its children locally", async () => {
        const children = await remote.children(key("attention"));
        await remote.delete(key("attention"));
        const serverKeptChildren = [];
        for (const c of children)
            if (await remote.get(c)) serverKeptChildren.push(c);
        fact(
            F,
            "server deletes children with their parent",
            serverKeptChildren.length === 0,
        );

        await local.sync();

        assert.equal(await local.row(key("attention")), undefined);
        for (const c of children) {
            if (serverKeptChildren.includes(c)) continue;
            assert.equal(
                await local.row(c),
                undefined,
                `child ${c} left behind`,
            );
        }
        const orphans = (await local.rows()).filter(
            (r) =>
                r.parentItem &&
                !children.includes(r.key) &&
                r.parentItem === key("attention"),
        );
        assert.deepEqual(orphans, []);
    });

    test("an annotation deleted remotely disappears locally", async () => {
        await remote.delete(key("attention-pdf-underline"));
        await local.sync();
        assert.equal(
            await local.row(key("attention-pdf-underline")),
            undefined,
        );
    });

    test("moving an item to the trash marks it trashed", async () => {
        await remote.patch(key("resnet"), { deleted: 1 });
        await local.sync();
        const row = await local.row(key("resnet"));
        assert.equal(row.trashed, 1);
        assert.equal(row.syncStatus, "synced");
    });

    test("restoring it from the trash clears that", async () => {
        await remote.patch(key("trashed-document"), { deleted: 0 });
        await local.sync();
        assert.equal((await local.row(key("trashed-document"))).trashed, 0);
    });
});

describe("a sync with nothing to do", () => {
    test("sends no writes and only a few reads", async () => {
        assert.deepEqual(await syncAndWrites(), []);
        const reads = (await requests()).map((r) => pathOf(r.url));
        fact(F, "requests for an idle sync", reads);
        // Who the account is, its groups, then collections and items.
        assert.ok(reads.length <= 4, reads.join("\n"));
    });
});
