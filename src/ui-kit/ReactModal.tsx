import { Modal } from "obsidian";
import React from "react";
import { createRoot } from "react-dom/client";

import type { App } from "obsidian";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

/**
 * A ZotFlow modal with React content: the shared look, and the React root,
 * which lives while the modal is open. To only ask yes or no, use
 * `confirmDialog`.
 */
export abstract class ReactModal extends Modal {
    private root: Root | null = null;

    /** `cls`: the modal's own class, for its size and styles. */
    constructor(app: App, title: string, cls?: string) {
        super(app);
        this.modalEl.addClass("zotflow-modal");
        if (cls !== undefined) this.modalEl.addClass(cls);
        this.setTitle(title);
    }

    /** What the modal shows; read when it opens and on every `render`. */
    protected abstract content(): ReactNode;

    get opened(): boolean {
        return this.root !== null;
    }

    /** Draw again, after something `content` uses changed. */
    protected render(): void {
        this.root?.render(
            <React.StrictMode>{this.content()}</React.StrictMode>,
        );
    }

    override onOpen(): void {
        this.contentEl.empty();
        this.root = createRoot(this.contentEl);
        this.render();
    }

    override onClose(): void {
        this.root?.unmount();
        this.root = null;
        this.contentEl.empty();
    }
}
