import { useEffect, useMemo, useSyncExternalStore } from "react";

import { SyncData } from "modules/sync/main/sync-data";

import type { Loaded } from "common/loader";
import type { LibraryRow } from "modules/sync/protocol/libraries";
import type {
    LibraryOverview,
    PullCount,
} from "modules/sync/main/library-overview";
import type { SyncActivity } from "modules/sync/main/sync-activity";
import type { SyncDataOptions } from "modules/sync/main/sync-data";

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

/** The overview as it is now; following it is the Activity Center's business. */
export function useOverview(overview: LibraryOverview): {
    loaded: Loaded<LibraryRow[]>;
    pulls: ReadonlyMap<number, PullCount>;
} {
    const { loader } = overview.rows;
    return {
        loaded: useSyncExternalStore(loader.subscribe, loader.get),
        pulls: useSyncExternalStore(overview.subscribePulls, overview.getPulls),
    };
}
