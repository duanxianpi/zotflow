// Shared helpers for the live sync tests (`npm run live:sync`).
//
// Each test drives the real plugin in the isolated test Obsidian
// (`npm run live:obsidian -- launch`) against the real test group, on
// zotero.org or in desktop Zotero, whichever the plugin is connected to.
//
//   - `reset()` puts both sides in a known state: the fixture set on the
//     server, then the group's local copy cleared and fully synced.
//   - `local.*` edits, syncs and reads on the plugin's side (page.ts).
//   - `remote.*` acts as another Zotero client, straight against the API, on
//     the plugin's own side.
//   - `syncWithPause` holds a request of a sync, so that a test can act while
//     it is under way, then lets it through, drops its answer or fails it.

import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { basename, join } from "node:path";
import { after } from "node:test";

import spec from "../../../scripts/fixture-library.mjs";
import { LOCAL_DIR } from "../../../scripts/obsidian-harness.mjs";
import {
    applyPlan,
    buildDesired,
    describePlan,
    fixtureKey,
    plan,
    planIsEmpty,
} from "../../../scripts/zotero-fixtures-lib.mjs";
import { openSession } from "./session.mjs";

export const key = fixtureKey;
export const fixtures = buildDesired(spec);

const { backend, client, call, close } = await openSession();
after(async () => {
    // Leave nothing of the last test behind: desktop Zotero would sync it.
    try {
        await resetServer();
    } finally {
        await close();
    }
});

/** "web" or "local": what the plugin, and so `remote`, is connected to. */
export { backend };

/* ------------------------------------------------------------------ */
/*  Local operations                                                   */
/* ------------------------------------------------------------------ */

/** Sync the test group; the task, whatever became of it. */
const runSync = () => call("sync");

const syncProblem = (task) =>
    task.status !== "completed"
        ? `${task.status}: ${task.error}`
        : (task.result?.failures ?? []).map((f) => f.message).join("; ");

export const local = {
    /** Sync the test group; fails if the sync did. */
    async sync() {
        const task = await runSync();
        assert.equal(syncProblem(task), "", "the sync failed");
        return task;
    },
    row: (k) => call("row", k),
    rows: () => call("rows"),
    library: () => call("library"),
    pendingDeletes: () => call("pendingDeletes"),
    /** Annotations under an attachment that are not in the trash. */
    annotations: async (attachmentKey) =>
        (await local.rows())
            .filter(
                (r) =>
                    r.itemType === "annotation" &&
                    r.parentItem === attachmentKey &&
                    !r.trashed,
            )
            .map((r) => r.key),
    setTags: (k, tags) => edited(k, call("setTags", k, tags)),
    /** Note text; it is stored as `<p>text</p>`. */
    editNote: (k, text) => edited(k, call("editNote", k, text)),
    createNote: (parentKey, text) => call("createNote", parentKey, text),
    /** Delete notes (they go to the trash) or annotations. */
    delete: (...keys) => call("deleteItems", keys),
    createHighlight: (attachmentKey, newKey, comment) =>
        call("createHighlight", attachmentKey, newKey, comment),
    editAnnotation: (k, fields) => edited(k, call("editAnnotation", k, fields)),
    editAnnotationComment: (k, annotationComment) =>
        local.editAnnotation(k, { annotationComment }),
    conflicts: () => call("conflicts"),
    /** The conflict listed for `k`, if any. */
    conflict: async (k) => (await local.conflicts()).find((c) => c.key === k),
    async resolve(k, action) {
        const { status } = await call("resolve", k, action);
        assert.equal(status, "resolved");
    },
    /** Resolve every conflict one way; returns the count. */
    resolveAll: (action) => call("resolveAll", action),
};

async function edited(k, edit) {
    assert.ok(await edit, `${k} was not edited`);
}

/* ------------------------------------------------------------------ */
/*  The plugin's requests                                              */
/* ------------------------------------------------------------------ */

/** The requests since the last `syncAndWrites`, `syncWithPause` or `record`. */
export const requests = () => call("log");
/** Start a new log of requests. */
export const record = () => call("record");

/** A request's path and query, without the library. */
export const pathOf = (url) => {
    const { pathname, search } = new URL(url);
    return pathname.replace(/^(?:\/api)?(?:\/groups\/\d+(?=\/))?/, "") + search;
};

/** The writes among `requests()`, as `METHOD path → status`. */
export async function writes() {
    return (await requests())
        .filter((r) => r.method !== "GET")
        .map(
            (r) =>
                `${r.method} ${pathOf(r.url).replace(/\?.*/, "")}${r.status ? ` → ${r.status}` : ""}${r.error ? ` (${r.error})` : ""}`,
        );
}

/** Sync; returns what it wrote. */
export async function syncAndWrites() {
    await record();
    await local.sync();
    return writes();
}

/**
 * Sync with the first request that matches `{ method, url }` (`url`: a
 * regular expression's source) held; `during()` runs meanwhile. Then, by
 * `action`: "pass" lets the request through, "lost" drops its answer,
 * "bad-gateway" answers 502 in place of the server, "not-sent" never sends
 * it. The sync must succeed after "pass" and fail after the others.
 */
export async function syncWithPause(match, action, during = async () => {}) {
    await call("record", match);
    const run = runSync();
    // Looked at below; the held request may fail the test first.
    run.catch(() => {});
    await call("held", 60_000);
    await during();
    await call("release", action);
    const task = await run;
    if (action === "pass") {
        assert.equal(syncProblem(task), "", "the sync failed");
    } else {
        assert.notEqual(syncProblem(task), "", "the sync did not notice");
    }
    return task;
}

/* ------------------------------------------------------------------ */
/*  Another Zotero client                                              */
/* ------------------------------------------------------------------ */

/** A request on the test group; every status resolves. */
export const api = (method, path, { headers = {}, body } = {}) =>
    client.send(method, `${client.prefix}${path}`, {
        headers: {
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
    });

export const versionOf = (res) =>
    Number(res.headers.get("Last-Modified-Version"));
const unlessChangedSince = (version) => ({
    "If-Unmodified-Since-Version": String(version),
});

async function expectStatus(res, status, what) {
    if (res.status === status) return;
    throw new Error(`${what} → ${res.status} ${await res.text()}`);
}

export const remote = {
    /** `{ key, version, data }`, or null if the server has no such item. */
    async get(k) {
        const res = await api("GET", `/items/${k}`);
        if (res.status === 404) return null;
        await expectStatus(res, 200, `GET ${k}`);
        const { key: itemKey, version, data } = await res.json();
        return { key: itemKey, version, data };
    },
    async libraryVersion() {
        return versionOf(await api("GET", "/items?limit=1&format=versions"));
    },
    /** Change some fields of an item. */
    async patch(k, fields) {
        const item = await remote.get(k);
        if (!item) throw new Error(`patch: ${k} is not on the server`);
        const res = await api("PATCH", `/items/${k}`, {
            headers: unlessChangedSince(item.version),
            body: fields,
        });
        await expectStatus(res, 204, `PATCH ${k}`);
    },
    /** Delete an item, and with it its children. */
    async delete(k) {
        const item = await remote.get(k);
        if (!item) throw new Error(`delete: ${k} is not on the server`);
        const res = await api("DELETE", `/items/${k}`, {
            headers: unlessChangedSince(item.version),
        });
        await expectStatus(res, 204, `DELETE ${k}`);
    },
    /** A collection inside the fixture set's, so that the reset deletes it. */
    async createCollection(name) {
        const res = await api("POST", "/collections", {
            body: [{ name, parentCollection: fixtures.rootKey }],
        });
        const made = (await res.json()).successful?.["0"];
        if (!made) throw new Error(`Collection ${name} → ${res.status}`);
        return made.key;
    },
    async deleteCollection(k) {
        const { version } = await (
            await api("GET", `/collections/${k}`)
        ).json();
        const res = await api("DELETE", `/collections/${k}`, {
            headers: unlessChangedSince(version),
        });
        await expectStatus(res, 204, `DELETE collection ${k}`);
    },
    /** A raw multi-object write, whatever the answer. */
    async post(objects, headers = {}) {
        const res = await api("POST", "/items", { headers, body: objects });
        return {
            status: res.status,
            version: versionOf(res),
            body: await res.json().catch(() => null),
        };
    },
    async children(k) {
        const res = await api("GET", `/items/${k}/children?includeTrashed=1`);
        await expectStatus(res, 200, `children of ${k}`);
        return (await res.json()).map((c) => c.key);
    },
};

/* ------------------------------------------------------------------ */
/*  Reset                                                              */
/* ------------------------------------------------------------------ */

/** The server back to the fixture set. Touches only what the set owns. */
export async function resetServer() {
    const changes = plan(fixtures, await client.snapshot());
    if (planIsEmpty(changes)) return;
    await applyPlan(client, changes);
    const left = plan(fixtures, await client.snapshot());
    if (!planIsEmpty(left)) {
        throw new Error(
            `The fixture set did not reset:\n${describePlan(left).join("\n")}`,
        );
    }
}

/** The server back to the fixture set, the group cleared and fully synced. */
export async function reset() {
    await call("stop");
    await call("settle");
    await resetServer();
    await call("clear");
    await local.sync();
    const conflicts = await local.conflicts();
    assert.deepEqual(conflicts, [], "the reset left conflicts");
    await record();
}

/* ------------------------------------------------------------------ */
/*  Facts for the report                                               */
/* ------------------------------------------------------------------ */

/** Record what the real server did (docs/live-sync-report.md). */
export function fact(file, name, value) {
    appendFileSync(
        join(LOCAL_DIR, "live-sync", `facts-${backend}.jsonl`),
        `${JSON.stringify({ file: basename(file), name, value })}\n`,
    );
}
