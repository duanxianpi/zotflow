import { test, expect, vi } from "vitest";

import { SettingsPages } from "modules/settings/main/pages";

const page = (id: string, order: number) => ({
    id,
    order,
    build: () => ({ type: "page" as const, name: id }),
});

test("pages are built in order, then by id, and leave when disposed", () => {
    const pages = new SettingsPages();
    const changed = vi.fn();
    pages.onChange(changed);
    pages.register(page("sync", 20));
    const cache = pages.register(page("cache", 30));
    pages.register(page("general", 10));
    pages.register(page("another", 20));
    expect(pages.build().map((p) => p.name)).toEqual([
        "general",
        "another",
        "sync",
        "cache",
    ]);
    cache.dispose();
    cache.dispose();
    expect(pages.build().map((p) => p.name)).toEqual([
        "general",
        "another",
        "sync",
    ]);
    expect(changed).toHaveBeenCalledTimes(5);
});

test("an id registered twice throws", () => {
    const pages = new SettingsPages();
    pages.register(page("sync", 1));
    expect(() => pages.register(page("sync", 2))).toThrow(/already registered/);
});

test("refresh asks for a redraw without changing the pages", () => {
    const pages = new SettingsPages();
    pages.register(page("sync", 1));
    const changed = vi.fn();
    pages.onChange(changed);
    pages.refresh();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(pages.build().map((p) => p.name)).toEqual(["sync"]);
});
