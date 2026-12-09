/** The Activity Center's page registry. */
import { describe, test, expect, vi } from "vitest";

import { ActivityPages, OpenPage } from "modules/activity/main/pages";

import type { ActivityPage } from "modules/activity/main/pages";

function page(id: string, order: number): ActivityPage {
    return { id, order, label: id, icon: "list", Component: () => null };
}

describe("ActivityPages", () => {
    test("lists pages by order, then id", () => {
        const pages = new ActivityPages();
        pages.register(page("tasks", 30));
        pages.register(page("sync", 10));
        pages.register(page("b", 20));
        pages.register(page("a", 20));

        expect(pages.list().map((p) => p.id)).toEqual([
            "sync",
            "a",
            "b",
            "tasks",
        ]);
    });

    test("a page id is registered once", () => {
        const pages = new ActivityPages();
        pages.register(page("sync", 10));

        expect(() => pages.register(page("sync", 20))).toThrow(/already/);
    });

    test("disposing a registration removes the page and tells subscribers", () => {
        const pages = new ActivityPages();
        const listener = vi.fn();
        const registration = pages.register(page("sync", 10));
        pages.subscribe(listener);

        registration.dispose();

        expect(pages.list()).toEqual([]);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test("the list is the same array until a page comes or goes", () => {
        const pages = new ActivityPages();
        pages.register(page("sync", 10));

        expect(pages.list()).toBe(pages.list());
    });
});

describe("OpenPage", () => {
    test("tells subscribers of a change, and only of one", () => {
        const open = new OpenPage();
        const listener = vi.fn();
        const stop = open.subscribe(listener);

        open.set("sync");
        open.set("sync");
        expect(open.get()).toBe("sync");
        expect(listener).toHaveBeenCalledTimes(1);

        stop();
        open.set(undefined);
        expect(open.get()).toBeUndefined();
        expect(listener).toHaveBeenCalledTimes(1);
    });
});
