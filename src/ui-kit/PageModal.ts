import { Scope } from "obsidian";

import { ReactModal } from "ui-kit/ReactModal";

import type { App } from "obsidian";

/** Where it is a window; the same query as in surface.css. */
const WINDOW = "(min-width: 1000px) and (min-height: 700px)";

/**
 * A modal for a whole page with levels of its own: a window where there is
 * room around it, else it fills the screen or Obsidian's window. The page
 * draws its own bar. The back gesture, Android's back button and Escape go up
 * a level before they close.
 *
 * Where it fills the screen it slides in and out as any modal does on a
 * phone. Obsidian's `canAnimate` and `isAnimated` are not in its API: without
 * them, only phones would have that.
 */
export abstract class PageModal extends ReactModal {
    // The modal's own Escape comes first in its scope: this one is above it.
    private readonly keys = new Scope(this.scope);
    private closing = false;
    declare isAnimated: boolean;

    constructor(app: App, title: string) {
        super(app, title, "zotflow-page-modal");
        this.modalEl.setAttribute("aria-label", title);
        this.keys.register([], "Escape", () => {
            this.onHistoryBack();
            return false;
        });
    }

    /** Go one level up; false at the top. */
    protected abstract up(): boolean;

    /** Obsidian's `HistoryHandler`. */
    onHistoryBack(): void {
        if (!this.up()) this.close();
    }

    /** Asked when it opens. */
    canAnimate(): boolean {
        return !activeWindow.matchMedia(
            `${WINDOW}, (prefers-reduced-motion: reduce)`,
        ).matches;
    }

    /** Not while it slides out: the next one may open. */
    override get opened(): boolean {
        return super.opened && !this.closing;
    }

    override close(): void {
        this.closing = true;
        // What is below has the keyboard while it slides out.
        this.app.keymap.popScope(this.keys);
        // The size may be another one by now.
        this.isAnimated = this.canAnimate();
        super.close();
    }

    /** Close it, and do not wait until it has slid out. */
    closeNow(): void {
        this.close();
        this.containerEl.detach();
        this.onClose();
    }

    override onOpen(): void {
        this.closing = false;
        this.app.keymap.pushScope(this.keys);
        super.onOpen();
    }
}
