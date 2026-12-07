/** The answer of the shared confirmation dialog. */
import { beforeEach, describe, expect, test, vi } from "vitest";

import { confirmDialog } from "ui-kit/confirm";

import type { App } from "obsidian";

/** Obsidian's dialog, as far as `confirmDialog` uses it. */
const fake = vi.hoisted(() => ({
    click: () => {},
    close: () => {},
    calls: [] as string[],
}));

vi.mock("obsidian", () => ({
    ConfirmationModal: class {
        setTitle = () => this;
        setContent = () => this;
        addClass = () => this;
        addCancelButton = () => this;
        open = () => {};
        setCloseCallback(close: () => void) {
            fake.close = close;
            return this;
        }
        addButton(build: (button: unknown) => void) {
            const button = {
                setButtonText: () => button,
                setCta: () => {
                    fake.calls.push("cta");
                    return button;
                },
                setDestructive: () => {
                    fake.calls.push("destructive");
                    return button;
                },
                onClick: (click: () => void) => {
                    fake.click = click;
                    return button;
                },
            };
            build(button);
            return this;
        }
    },
}));

const OPTIONS = { title: "Go?", message: "It goes.", action: "Go" };

describe("confirmDialog", () => {
    beforeEach(() => {
        fake.calls = [];
    });

    test("the action is a yes, though the dialog closes after it", async () => {
        const answer = confirmDialog({} as App, OPTIONS);
        fake.click();
        fake.close();
        expect(await answer).toBe(true);
    });

    test("closing without a choice is a no", async () => {
        const answer = confirmDialog({} as App, OPTIONS);
        fake.close();
        expect(await answer).toBe(false);
    });

    test("the action stands out, in red when it is destructive", () => {
        void confirmDialog({} as App, OPTIONS);
        expect(fake.calls).toEqual(["cta"]);
        fake.calls = [];
        void confirmDialog({} as App, { ...OPTIONS, destructive: true });
        expect(fake.calls).toEqual(["cta", "destructive"]);
    });
});
