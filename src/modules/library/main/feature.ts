import { LIBRARY_SETTINGS, syncModes } from "modules/library/main/settings";
import { LibrarySettingsSection } from "modules/library/main/ui/settings-section";
import { Disposer } from "common/lifecycle";

import type { Feature } from "app/main/context";
import type { LibrarySyncMode } from "modules/library/core/modes";

/**
 * The account's libraries on the main thread: their sync modes, pushed to
 * the worker now and on every change, and their section of the settings.
 */
export const libraryFeature: Feature = {
    id: "library",
    register(ctx) {
        const disposer = new Disposer((error) =>
            ctx.log.log("error", "Disposing failed", "Library", error),
        );
        const push = (modes: Record<string, LibrarySyncMode>) => {
            ctx.worker.syncModes
                .set(modes)
                .catch((error) =>
                    ctx.log.log(
                        "error",
                        "Failed to pass the sync modes to the worker",
                        "Library",
                        error,
                    ),
                );
        };
        push(syncModes(ctx.settings.get(LIBRARY_SETTINGS)));
        disposer.add(ctx.settings.watch(LIBRARY_SETTINGS, syncModes, push));

        const section = new LibrarySettingsSection({
            libraries: ctx.worker.libraries,
            settings: ctx.settings,
            log: ctx.log,
            notify: ctx.notify,
            redraw: () => ctx.settingsPages.refresh(),
        });
        disposer.add(ctx.settingsPages.registerSection(section));
        const load = () => void section.load();
        disposer.add(ctx.events.on("library.changed", load));
        disposer.add(
            ctx.events.on(
                "app.connectionChanged",
                () => void section.load({ connection: true }),
            ),
        );
        load();
        return disposer;
    },
};
