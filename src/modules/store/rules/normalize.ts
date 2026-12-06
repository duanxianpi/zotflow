import type {
    IDBZoteroCollection,
    AnyIDBZoteroItem,
} from "modules/store/contracts/db-schema";
import type { ZoteroCollection, AnyZoteroItem } from "common/zotero/api";
import { getField } from "common/zotero/fields";

/**
 * Normalize a raw Zotero collection from the API into our IDB schema.
 *
 * @param raw The raw collection object from Zotero API (containing .data, .key, etc.)
 * @param libraryID The library ID this collection belongs to
 * @returns A normalized IDB collection record
 */
export function normalizeCollection(
    raw: ZoteroCollection,
    libraryID: number,
): IDBZoteroCollection {
    const collection: IDBZoteroCollection = {
        key: raw.key,
        libraryID: libraryID,
        version: raw.version,
        name: raw.data.name,
        parentCollection: raw.data.parentCollection || "",
        trashed: raw.data.deleted ? 1 : 0,
        syncStatus: "synced",
        syncError: "",
        syncedAt: new Date().toISOString(),
        raw: raw,
    };
    return collection;
}

/**
 * The creator fields normalization reads. Every item type declares its own
 * `creators` with a `creatorType` union specific to it; only these three are
 * common to all of them, and only these are used for the search index.
 */
interface ZoteroCreator {
    firstName?: string;
    lastName?: string;
    name?: string;
}

function extractCitationKey(extra?: string) {
    // `\S+` rather than `\w+`: Better BibTeX routinely emits keys containing
    // hyphens and dots (`smith-2020`, `Smith.2020`), and `\w` silently
    // truncated them at the first one. Whitespace still ends the key, so a
    // following line of `extra` is never absorbed into it.
    //
    // The separator is `[ \t]*`, not `\s*`: `\s` matches newlines, so a bare
    // `Citation Key:` with an empty value would reach across the line break
    // and capture the start of the next `extra` line as the key.
    const citationKey = extra?.match(/Citation Key:[ \t]*(\S+)/)?.[1];
    return citationKey;
}

/** Block-level tags that end a line of rendered text. */
const NOTE_LINE_BREAKS = /<\/(?:p|div|li|h[1-6]|blockquote|tr)>|<br\s*\/?>/gi;

/** The entities an HTML serializer is obliged to escape, plus `nbsp`. */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    // Written as an escape so the byte stays visible in review; the
    // whitespace collapse below folds it into a normal space, which is how
    // it renders.
    nbsp: "\u00a0",
};

/**
 * Decodes numeric character references and the handful of named entities a
 * serializer must emit.
 *
 * Anything else (`&copy;`, `&mdash;`) is deliberately left alone: Zotero
 * stores those as literal UTF-8, so carrying the full HTML entity table would
 * be weight for no benefit. Decoding is single-pass by construction, so
 * `&amp;lt;` yields `&lt;` rather than `<`.
 */
function decodeEntities(text: string): string {
    return text.replace(
        /&(#[0-9]+|#x[0-9a-f]+|[a-z]+);/gi,
        (whole, body: string) => {
            if (!body.startsWith("#")) {
                return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
            }
            const codePoint =
                body[1] === "x" || body[1] === "X"
                    ? Number.parseInt(body.slice(2), 16)
                    : Number.parseInt(body.slice(1), 10);
            // NaN fails this comparison too, so a malformed reference is kept
            // verbatim rather than becoming a replacement character.
            return codePoint > 0 && codePoint <= 0x10ffff
                ? String.fromCodePoint(codePoint)
                : whole;
        },
    );
}

/**
 * Derives a short display title from a Zotero note's HTML body.
 *
 * Note bodies rarely contain literal newlines — their line structure lives in
 * block tags — so those are turned into newlines before the remaining inline
 * tags are stripped. Without that step "the first line" was the whole note
 * with its paragraphs run together.
 */
function noteTitle(note: string, key: string): string {
    const firstLine =
        note
            .replace(NOTE_LINE_BREAKS, "\n")
            .replace(/<[^>]+>/g, " ")
            .split("\n")[0] ?? "";

    // Entities are decoded only after the tags are gone, so a decoded `&lt;`
    // can never be re-read as markup, and only after the line split, so a
    // numeric newline reference collapses to a space the way it would render
    // rather than truncating the title.
    //
    // Stripped tags leave runs of spaces behind; collapse them, and trim
    // before truncating so that leading markup cannot eat the 50-character
    // budget and leave the real title outside it. The second trim covers a
    // cut that lands mid-space.
    const collapsed = decodeEntities(firstLine).replace(/\s+/g, " ").trim();
    return collapsed.slice(0, 50).trim() || `Note ${key}`;
}

/**
 * The display title Zotero shows for an item: an attachment's filename, a
 * note's first line, and otherwise the base-mapped `title` field — so a
 * case uses `caseName`, a statute `nameOfAct` and an email `subject`.
 */
export function itemTitle(data: AnyZoteroItem["data"]): string {
    switch (data.itemType) {
        case "attachment":
            return data.filename || data.title || "";
        case "note":
            return noteTitle(data.note ?? "", data.key);
        case "annotation":
            return "";
        default:
            return getField(data, "title") ?? "";
    }
}

/** The item columns that are pure functions of `raw.data`. */
export type ItemIndexFields = Pick<
    AnyIDBZoteroItem,
    | "title"
    | "searchCreators"
    | "searchTags"
    | "citationKey"
    | "trashed"
    | "parentItem"
    | "collections"
>;

/**
 * Derives the indexed columns an item stores alongside its raw payload.
 *
 * Shared by sync (`normalizeItem`) and local edits (`applyLocalEdit`), so a
 * note edited in ZotFlow gets the same title it would get from a pull, and a
 * tag change is visible to tag search immediately.
 */
export function deriveIndexFields(
    data: AnyZoteroItem["data"],
): ItemIndexFields {
    // Flatten creators for search
    const searchCreators: string[] = [];
    let creators: ZoteroCreator[] = [];

    if (
        data.itemType === "attachment" ||
        data.itemType === "note" ||
        data.itemType === "annotation"
    ) {
        creators = [];
    } else {
        creators = data.creators || [];
    }

    creators.forEach((c) => {
        if (c.name) {
            searchCreators.push(c.name);
        } else if (c.firstName || c.lastName) {
            searchCreators.push(
                `${c.firstName || ""} ${c.lastName || ""}`.trim(),
            );
        }
    });

    // Flatten tags for search
    const searchTags: string[] = [];
    if (data.tags && Array.isArray(data.tags)) {
        data.tags.forEach((t) => {
            if (t.tag) searchTags.push(t.tag);
        });
    }

    return {
        title: itemTitle(data),
        searchCreators,
        searchTags,
        citationKey:
            ("citationKey" in data ? data.citationKey : undefined) ||
            extractCitationKey("extra" in data ? data.extra : undefined),
        trashed: data.deleted ? 1 : 0,
        parentItem: data.parentItem || "",
        collections: data.collections ?? [],
    };
}

/**
 * Normalize a raw Zotero item from the API into our IDB schema.
 *
 * @param raw The raw item object from Zotero API (containing .data, .key, etc.)
 * @param libraryID The library ID this item belongs to
 * @returns A normalized IDB item record
 */
export function normalizeItem(
    raw: AnyZoteroItem,
    libraryID: number,
): AnyIDBZoteroItem {
    const item: AnyIDBZoteroItem = {
        key: raw.data.key,
        libraryID: libraryID,
        itemType: raw.data.itemType,
        ...deriveIndexFields(raw.data),
        dateAdded: raw.data.dateAdded,
        dateModified: raw.data.dateModified,
        version: raw.data.version,
        synced: 1,
        syncStatus: "synced",
        syncedAt: new Date().toISOString(),
        raw: raw,
    } as AnyIDBZoteroItem;

    // Only regular items are citable — child types carry no useful CSL data.
    if (
        raw.csljson &&
        raw.data.itemType !== "attachment" &&
        raw.data.itemType !== "note" &&
        raw.data.itemType !== "annotation"
    ) {
        item.csljson = raw.csljson;
    }

    return item;
}

/**
 * Converts a `Date` or ISO string to Zotero's truncated ISO format
 * (`YYYY-MM-DDTHH:MM:SSZ`). Omitting the argument means "now".
 *
 * Only an omitted argument means now. Previously any falsy input did, so an
 * empty string quietly became the current timestamp and got written to the
 * server as if it were a real date — while `"garbage"` threw a bare
 * `RangeError` from `toISOString`. Both unparseable cases now fail the same
 * way, with a message naming the input.
 *
 * @throws {RangeError} if `dateInput` is given but cannot be parsed.
 */
export function toZoteroDate(dateInput?: string | Date): string {
    const date = dateInput === undefined ? new Date() : new Date(dateInput);
    if (Number.isNaN(date.getTime())) {
        throw new RangeError(
            `toZoteroDate: unparseable date ${JSON.stringify(dateInput)}`,
        );
    }
    return date.toISOString().split(".")[0] + "Z";
}
