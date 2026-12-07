import { useEffect, useMemo, useSyncExternalStore } from "react";

import { Loader } from "common/loader";

import type { Loaded } from "common/loader";
import type { SyncActivity, SyncUpdate } from "modules/sync/main/sync-activity";

export interface SyncDataOptions<T> {
    /** What is read, as in "Failed to load the conflicts". */
    what: string;
    read: (sync: SyncActivity) => Promise<T>;
    /** Called with the data, newly read, when Zotero may have more to download. */
    onRemote?: (data: T) => void;
}

/** Sync data a page shows, read again when it may have changed. */
export class SyncData<T> {
    readonly loader: Loader<T>;

    constructor(
        private readonly sync: SyncActivity,
        private readonly options: SyncDataOptions<T>,
    ) {
        this.loader = new Loader(
            () => options.read(sync),
            (error) =>
                sync.log.log(
                    "error",
                    `Failed to load ${options.what}`,
                    "Sync",
                    error,
                ),
        );
    }

    async refresh(update: SyncUpdate = { remote: false }): Promise<void> {
        if (update.connection) this.loader.reset();
        await this.loader.load();
        const { data } = this.loader.get();
        if (update.remote && data !== undefined) this.options.onRemote?.(data);
    }

    /** Read it now and on every update, until the returned function is called. */
    follow(): () => void {
        void this.refresh({ remote: true });
        const subscription = this.sync.onUpdate(
            (update) => void this.refresh(update),
        );
        return () => subscription.dispose();
    }
}

/** `SyncData` while the component is there. Give it `options` that stay the same. */
export function useSyncData<T>(
    sync: SyncActivity,
    options: SyncDataOptions<T>,
): { loaded: Loaded<T>; refresh: SyncData<T>["refresh"] } {
    const data = useMemo(() => new SyncData(sync, options), [sync, options]);
    useEffect(() => data.follow(), [data]);
    return {
        loaded: useSyncExternalStore(data.loader.subscribe, data.loader.get),
        refresh: useMemo(() => data.refresh.bind(data), [data]),
    };
}
