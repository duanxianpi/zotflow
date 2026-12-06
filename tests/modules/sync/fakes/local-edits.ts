/**
 * Local edits as the editing services make them, for the sync suites.
 *
 * The note, tag and annotation services move in later stages (6, 7); until
 * then the sync tests make the same store changes those services make,
 * through the store's own write side (`mutateItem`, `createLocalItems`,
 * `deleteLocalItems`), which is what sync sees of an edit. The HTML a note
 * gets is plain (`<p>text</p>`): the editor's Markdown conversion has no
 * bearing on sync.
 */
import { toZoteroDate } from "modules/store/rules/normalize";
import {
    createLocalItems,
    deleteLocalItems,
    mutateItem,
    newLocalItem,
} from "modules/store/worker";

import type { AnyIDBZoteroItem } from "modules/store/contracts/db-schema";
import type { ZotFlowDB } from "modules/store/worker";
import type { ZoteroItemData } from "common/zotero/item-data";

const KEY_CHARS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

/** A random Zotero key, from `Math.random` as the note service draws it. */
export function randomKey(): string {
    let key = "";
    for (let i = 0; i < 8; i++) {
        key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
    }
    return key;
}

function newRow(
    libraryID: number,
    parent: AnyIDBZoteroItem,
    key: string,
    data: Record<string, unknown>,
): AnyIDBZoteroItem {
    const now = toZoteroDate(new Date().toISOString());
    return newLocalItem(
        {
            key,
            version: 0,
            library: parent.raw.library,
            links: {},
            meta: { numChildren: 0 },
            data: {
                key,
                version: 0,
                relations: {},
                dateAdded: now,
                dateModified: now,
                tags: [],
                deleted: false,
                ...data,
            } as unknown as ZoteroItemData,
        },
        libraryID,
        "push",
    ) as AnyIDBZoteroItem;
}

/** Edit a note's text (the note editor's save). */
export async function editNote(
    store: ZotFlowDB,
    libraryID: number,
    key: string,
    text: string,
): Promise<boolean> {
    const row = await mutateItem(store, libraryID, key, "note", (d) => {
        d.note = `<p>${text}</p>`;
    });
    return row !== undefined;
}

/** Create a child note under `parentKey`; returns its key. */
export async function createChildNote(
    store: ZotFlowDB,
    libraryID: number,
    parentKey: string,
    text = "",
): Promise<string> {
    const parent = await store.items.get([libraryID, parentKey]);
    if (!parent) throw new Error(`No item ${parentKey}`);
    const key = randomKey();
    await createLocalItems(store, libraryID, [
        newRow(libraryID, parent, key, {
            itemType: "note",
            parentItem: parentKey,
            note: text ? `<p>${text}</p>` : "",
        }),
    ]);
    return key;
}

/** Delete notes or annotations as the services do (notes to the trash). */
export function deleteItems(
    store: ZotFlowDB,
    libraryID: number,
    keys: string[],
): ReturnType<typeof deleteLocalItems> {
    return deleteLocalItems(store, libraryID, keys);
}

/** Edit an annotation's comment. */
export async function editAnnotationComment(
    store: ZotFlowDB,
    libraryID: number,
    key: string,
    comment: string,
): Promise<boolean> {
    const row = await mutateItem(store, libraryID, key, "annotation", (d) => {
        d.annotationComment = comment;
    });
    return row !== undefined;
}

/** Replace an item's tags. */
export async function setTags(
    store: ZotFlowDB,
    libraryID: number,
    key: string,
    tags: { tag: string; type?: number }[],
): Promise<boolean> {
    const row = await mutateItem(store, libraryID, key, (d) => {
        d.tags = tags;
    });
    return row !== undefined;
}

/** A new highlight on an attachment, as the reader saves one. */
export async function createHighlight(
    store: ZotFlowDB,
    libraryID: number,
    attachmentKey: string,
    key: string,
    text = "new",
): Promise<void> {
    const attachment = await store.items.get([libraryID, attachmentKey]);
    if (!attachment) throw new Error(`No attachment ${attachmentKey}`);
    const row = newRow(libraryID, attachment, key, {
        itemType: "annotation",
        parentItem: attachmentKey,
        annotationType: "highlight",
        annotationAuthorName: "",
        annotationText: text,
        annotationComment: "",
        annotationColor: "#ffd400",
        annotationPageLabel: "1",
        annotationSortIndex: "00000|000300|00200",
        annotationPosition: JSON.stringify({
            pageIndex: 0,
            rects: [[10, 30, 100, 40]],
        }),
    });
    (row as { annotationImageVersion?: number }).annotationImageVersion = 1;
    await createLocalItems(store, libraryID, [row]);
}
