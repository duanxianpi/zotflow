/**
 * Global test setup: runs once per test file, before any suite.
 *
 * Installs an in-memory IndexedDB, so the store opens for real: tests
 * exercise the actual Dexie schema, compound indexes and version upgrades
 * rather than a hand-written stand-in.
 *
 * Takes the network away: see `refuseNetwork`.
 */
import "fake-indexeddb/auto";

/**
 * The fetch a test has unless it installs its own (the fake Zotero server).
 * Unit tests ask no real server. One that did, with its made-up API key,
 * would count as a failed login: after six in five minutes zotero.org
 * answers every key from this address with 429, desktop Zotero's too.
 *
 * The request fails, and so does the run, even when nothing looks at the
 * answer: most likely something a test started outlived it.
 */
globalThis.fetch = function refuseNetwork(input) {
    const url = input instanceof Request ? input.url : String(input);
    const error = new Error(
        `A unit test asked the network for ${url}. Use the fake server, and wait for what the test started.`,
    );
    queueMicrotask(() => {
        throw error;
    });
    return Promise.reject(error);
};

/**
 * Workaround for a fake-indexeddb deviation from the IndexedDB spec.
 *
 * "Convert a value to a key" detects cycles with a `seen` set. Per spec that
 * set is *copied* down each recursion level, so it only ever holds an entry's
 * ancestors — meaning a key array may legally contain the same array object
 * twice (`[x, x]`). fake-indexeddb mutates one shared set instead, so a
 * repeated reference looks like a cycle and throws DataError.
 *
 * This bites us because Dexie's virtual-index support pads key ranges with
 * `Dexie.maxKey` — a single shared `[[]]` object — once per missing key part.
 * Any query against a 2+-part prefix of a longer compound index (e.g.
 * `db.items.where({ libraryID, parentItem })` against
 * `[libraryID+parentItem+itemType+trashed]`) therefore fails here while
 * working correctly in a browser.
 *
 * Deep-cloning array keys at the IDBKeyRange/cursor boundary makes repeated
 * references distinct objects, which both engines then accept. Remove this
 * once fake-indexeddb scopes `seen` per the spec.
 */
function cloneArrayKeys<T>(key: T): T {
    return (Array.isArray(key) ? key.map(cloneArrayKeys) : key) as T;
}

for (const method of ["only", "lowerBound", "upperBound", "bound"] as const) {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- reapplied via .apply below
    const original = IDBKeyRange[method] as (...args: unknown[]) => IDBKeyRange;
    (IDBKeyRange as unknown as Record<string, unknown>)[method] = function (
        ...args: unknown[]
    ) {
        // Booleans (`lowerOpen`/`upperOpen`) pass through untouched.
        return original.apply(IDBKeyRange, args.map(cloneArrayKeys));
    };
}

// eslint-disable-next-line @typescript-eslint/unbound-method -- reapplied via .call below
const originalContinue = IDBCursor.prototype.continue;
IDBCursor.prototype.continue = function (key?: IDBValidKey) {
    return originalContinue.call(this, cloneArrayKeys(key));
};

/**
 * Worker code assumes a browser-ish global. Node exposes `navigator` but
 * without `onLine`, which `SyncEngine.startSync` reads as its offline guard;
 * left undefined, every sync throws NETWORK_ERROR. Default to online; a test
 * wanting the offline path overrides it.
 */
if (!("onLine" in globalThis.navigator)) {
    Object.defineProperty(globalThis.navigator, "onLine", {
        value: true,
        configurable: true,
        writable: true,
    });
}
