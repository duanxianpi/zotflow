import { SyncData } from "modules/sync/main/sync-data";

import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { SyncActivity } from "modules/sync/main/sync-activity";

/** How many changes a library has in Zotero: known, being asked for, or not to be had. */
export type PullCount = number | "loading" | "error";

/**
 * The libraries and what a sync would do with them: what every part of the
 * Activity Center that speaks of syncing shows. Kept current while it is
 * open, so that Zotero is asked once, not by each part.
 */
export class LibraryOverview {
    /** Local state: the libraries, changes to upload, conflicts. */
    readonly rows: SyncData<LibraryRow[]>;
    private pulls: ReadonlyMap<number, PullCount> = new Map();
    private readonly listeners = new Set<() => void>();
    /** A check started later replaces this one: its answers are dropped. */
    private lastCheck = 0;

    constructor(private readonly sync: SyncActivity) {
        this.rows = new SyncData(sync, {
            what: "the libraries",
            read: (from) => from.sync.libraries(),
            // Zotero is asked only after a sync, a change of mode or on a new
            // connection: nothing else changes what a sync would download.
            onRemote: (libraries) => void this.askZotero(libraries),
        });
    }

    /** The same map until an answer came in. */
    readonly getPulls = (): ReadonlyMap<number, PullCount> => this.pulls;

    readonly subscribePulls = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    /** Keep it current until the returned function is called. */
    follow(): () => void {
        const stop = this.rows.follow();
        return () => {
            stop();
            // Nobody hears now when another connection opens: the next one to
            // open the Activity Center must not see this one's libraries.
            this.lastCheck++;
            this.rows.loader.reset();
            this.setPulls(new Map());
        };
    }

    /** What each library would download: one request each. */
    private async askZotero(libraries: LibraryRow[]): Promise<void> {
        const check = ++this.lastCheck;
        const synced = libraries.filter((l) => l.mode !== "ignored");
        this.setPulls(new Map(synced.map((l) => [l.id, "loading"])));
        await Promise.all(
            synced.map(async (library) => {
                let count: PullCount;
                try {
                    count = await this.sync.sync.countRemoteChanges(library.id);
                } catch (error) {
                    this.sync.log.log(
                        "warn",
                        `Could not check ${library.name} for remote changes`,
                        "Sync",
                        error,
                    );
                    count = "error";
                }
                if (check !== this.lastCheck) return;
                this.setPulls(new Map(this.pulls).set(library.id, count));
            }),
        );
    }

    private setPulls(pulls: ReadonlyMap<number, PullCount>): void {
        this.pulls = pulls;
        for (const listener of [...this.listeners]) listener();
    }
}
