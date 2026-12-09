import { ItemView, Plugin, setIcon } from "obsidian";
import { confirmations, notices } from "virtual:ui-scan";

import { ObsidianNotifier } from "app/main/notifier";
import { confirmDialog } from "ui-kit/confirm";

import { activityExample } from "./activity-example";
import { DIALOGS } from "./dialogs";

import type { App } from "obsidian";
import type { NoticeType } from "app/main/context";

const VIEW_TYPE = "zotflow-ui-review";

const ICONS: Record<NoticeType, string> = {
    info: "info",
    success: "check-circle",
    warning: "alert-triangle",
    error: "alert-octagon",
};

/** "sync" for a place in modules/sync/, "app" for the rest of src/. */
function moduleOf(place: string): string {
    return /^modules\/([^/]+)\//.exec(place)?.[1] ?? "app";
}

/** `message` with its {placeholders} set apart. */
function appendMessage(el: HTMLElement, message: string): void {
    for (const part of message.split(/(\{[^{}]*\})/)) {
        if (part.startsWith("{")) el.createEl("code", { text: part });
        else el.appendText(part);
    }
}

/**
 * Every dialog and notice of ZotFlow in one tab, each shown for real with a
 * click. Nothing here reaches Zotero, the worker or the database.
 */
class ReviewView extends ItemView {
    private readonly notifier = new ObsidianNotifier();

    override getViewType(): string {
        return VIEW_TYPE;
    }

    override getDisplayText(): string {
        return "ZotFlow UI review";
    }

    override getIcon(): string {
        return "eye";
    }

    override async onOpen(): Promise<void> {
        const el = this.contentEl;
        el.empty();
        el.addClass("zotflow-ui-review");
        el.createEl("h2", { text: "Activity Center" });
        el.createDiv({ cls: "review-cases" })
            .createEl("button", { text: "With made-up data" })
            .addEventListener("click", () => openExample(this.app));
        this.dialogs(el);
        this.confirmations(el);
        this.notices(el);
    }

    private dialogs(el: HTMLElement): void {
        el.createEl("h2", { text: "Dialogs" });
        for (const dialog of DIALOGS) {
            el.createEl("h3", { text: dialog.name });
            el.createDiv({ cls: "review-place", text: dialog.file });
            const cases = el.createDiv({ cls: "review-cases" });
            for (const [name, open] of Object.entries(dialog.cases)) {
                cases
                    .createEl("button", { text: name })
                    .addEventListener("click", () => open(this.app));
            }
        }
    }

    private confirmations(el: HTMLElement): void {
        el.createEl("h2", { text: `Confirmations (${confirmations.length})` });
        for (const { places, ...options } of confirmations) {
            const row = el.createDiv({ cls: "review-notice" });
            const text = row.createDiv({ cls: "review-text" });
            text.createEl("strong", { text: options.title });
            appendMessage(text.createDiv(), options.message);
            text.createDiv({
                cls: "review-place",
                text: `${options.action}${options.destructive ? " (destructive)" : ""}, ${places.join(", ")}`,
            });
            row.createEl("button", { text: "Show" }).addEventListener(
                "click",
                () => void confirmDialog(this.app, options),
            );
        }
    }

    private notices(el: HTMLElement): void {
        el.createEl("h2", { text: `Notices (${notices.length})` });
        const byModule = new Map<string, typeof notices>();
        for (const notice of notices) {
            const name = moduleOf(notice.places[0] ?? "");
            byModule.set(name, [...(byModule.get(name) ?? []), notice]);
        }
        for (const [name, list] of byModule) {
            el.createEl("h3", { text: name });
            for (const { type, message, link, places } of list) {
                const row = el.createDiv({ cls: "review-notice" });
                setIcon(
                    row.createSpan({
                        cls: `zotflow-notice-icon zotflow-notice-icon-${type}`,
                        attr: { "aria-label": type },
                    }),
                    ICONS[type],
                );
                const text = row.createDiv({ cls: "review-text" });
                appendMessage(text, message);
                if (link) {
                    text.createSpan({
                        cls: "review-link",
                        text: ` ${link.text}`,
                        attr: { "aria-label": link.href },
                    });
                }
                text.createDiv({
                    cls: "review-place",
                    text: places.join(", "),
                });
                row.createEl("button", { text: "Show" }).addEventListener(
                    "click",
                    () => this.notifier.notify(type, message, link),
                );
            }
        }
    }
}

let example: ReturnType<typeof activityExample> | undefined;

/** One for all openings: it remembers where the user was. */
function openExample(app: App): void {
    example ??= activityExample(app);
    example.open();
}

export default class UiReviewPlugin extends Plugin {
    override onload(): void {
        this.registerView(VIEW_TYPE, (leaf) => new ReviewView(leaf));
        this.addCommand({
            id: "open",
            name: "Open",
            callback: () => void this.open(),
        });
        // For the screenshots (scripts/ui-shots.mjs).
        this.addCommand({
            id: "activity-example",
            name: "Open the Activity Center with made-up data",
            callback: () => openExample(this.app),
        });
        this.app.workspace.onLayoutReady(() => void this.open());
    }

    private async open(): Promise<void> {
        const { workspace } = this.app;
        const leaf =
            workspace.getLeavesOfType(VIEW_TYPE)[0] ?? workspace.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true });
        await workspace.revealLeaf(leaf);
    }
}
