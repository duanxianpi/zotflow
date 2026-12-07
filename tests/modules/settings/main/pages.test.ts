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

test("sections follow the page's own settings, in order, wherever they come from", () => {
    const pages = new SettingsPages();
    const changed = vi.fn();
    pages.onChange(changed);
    const group = (heading: string) => ({
        type: "group" as const,
        heading,
        items: [],
    });
    const section = (id: string, on: string, order: number) => ({
        id,
        page: on,
        order,
        build: () => [group(id)],
    });
    // Before its page is there, too.
    const webdav = pages.registerSection(section("webdav", "zotero", 20));
    pages.registerSection(section("library", "zotero", 10));
    pages.registerSection(section("lost", "nowhere", 1));
    pages.register({
        id: "zotero",
        order: 1,
        build: () => ({
            type: "page",
            name: "Zotero",
            items: [group("own")],
        }),
    });
    pages.register(page("other", 2));
    const headings = () =>
        pages
            .build()
            .map((p) => [
                p.name,
                (p.items ?? []).map((i) => (i as { heading: string }).heading),
            ]);

    expect(headings()).toEqual([
        ["Zotero", ["own", "library", "webdav"]],
        ["other", []],
    ]);
    expect(changed).toHaveBeenCalledTimes(5);

    webdav.dispose();
    expect(headings()[0]).toEqual(["Zotero", ["own", "library"]]);
    expect(changed).toHaveBeenCalledTimes(6);
    expect(() => pages.registerSection(section("library", "other", 1))).toThrow(
        /already registered/,
    );
});
