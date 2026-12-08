// The one pull test that needs source notes (stage 7); the others are in
// tests/live/sync.

import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

import { fact, inObsidian, key, LIBRARY_ID, local, remote, reset } from "./lib.mjs";

const F = import.meta.filename;

beforeEach(reset);

describe("a child changed by another client", () => {
    /** The source note's text, once it exists and carries `item-tree`. */
    const noteText = (k) =>
        inObsidian(async (t, h, lib, k) => {
            const path = await t.bridge.libraryNote.ensureNote(lib, k, {});
            for (let i = 0; i < 100; i++) {
                const text = await window.app.vault.adapter.read(path).catch(() => "");
                if (/item-tree:/.test(text)) return text;
                await new Promise((r) => window.setTimeout(r, 200));
            }
            return window.app.vault.adapter.read(path);
        }, LIBRARY_ID, k);
    const treeOf = (text) => /item-tree:\s*"?(\w+)/.exec(text)?.[1];

    test("leaves the parent's version, changes its item-tree, and a skip-up-to-date update re-renders the note", async () => {
        const parent = key("attention");
        const before = await local.row(parent);
        const noteBefore = treeOf(await noteText(parent));
        assert.ok(noteBefore, "the note carries item-tree");

        await remote.patch(key("attention-pdf-highlight-transformer"), { annotationComment: "changed by another client" });
        await local.sync();

        const after = await local.row(parent);
        fact(F, "parent version after a child annotation edit", { before: before.version, after: after.version });
        assert.equal(after.version, before.version, "Zotero leaves the parent's version alone");

        // Not forced: only the fingerprint says the note is stale.
        const noteAfter = treeOf(await noteText(parent));
        assert.ok(noteAfter);
        assert.notEqual(noteAfter, noteBefore, "re-rendered by a skip-up-to-date update");
    });
});
