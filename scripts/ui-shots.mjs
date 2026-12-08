// Screenshots of every Activity Center page on phones, tablets and desktop,
// from the plugin as it runs in the test vault (`npm run live:ui -- shots`).
// The pages come from the Activity Center itself, so a new page needs
// nothing here. Obsidian's own mobile emulation, in Chromium: iOS, the soft
// keyboard and safe areas still need a real device.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { LOCAL_DIR, pluginId } from "./obsidian-harness.mjs";
import { UI_REVIEW_ID } from "./ui-review.mjs";

/** `then`: the size it changes to while a page is open (rotation, split view). */
export const DEVICES = {
    phone: {
        size: [390, 844],
        mobile: true,
        dark: true,
        then: "phone-landscape",
    },
    "phone-small": { size: [360, 640], mobile: true },
    "phone-landscape": { size: [844, 390], mobile: true },
    split: { size: [507, 1180], mobile: true },
    tablet: { size: [820, 1180], mobile: true, then: "split" },
    "tablet-landscape": { size: [1180, 820], mobile: true },
    desktop: { size: [1440, 900], mobile: false, dark: true },
};

/** What these shots know of the Activity Center's markup. */
const UI = {
    modal: ".mod-zotflow-ac",
    tab: ".mod-zotflow-ac .zotflow-ac-tab",
    loading: ".mod-zotflow-ac .zotflow-spin",
    conflict: ".mod-zotflow-ac .zotflow-conflict-item",
};

const OUT = join(LOCAL_DIR, "ui-shots");

/** Touch targets on phones and tablets: Obsidian's --touch-size-s. */
const TOUCH = 40;

export async function takeShots(h, names) {
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    const { page, context, disconnect } = await h.playwright();
    const cdp = await context.newCDPSession(page);
    const shots = [];

    const resize = ([width, height]) =>
        cdp.send("Emulation.setDeviceMetricsOverride", {
            width,
            height,
            screenWidth: width,
            screenHeight: height,
            deviceScaleFactor: 2,
            mobile: false,
        });
    const reload = async (mobile) => {
        // What `app.emulateMobile` sets before it reloads.
        await page.evaluate((on) => {
            if (on) localStorage.setItem("EmulateMobile", "1");
            else localStorage.removeItem("EmulateMobile");
        }, mobile);
        await page.reload();
        await page.waitForFunction(
            (ids) =>
                window.app?.workspace?.layoutReady &&
                ids.every((id) => window.app.plugins.plugins[id]?._loaded),
            [pluginId(), UI_REVIEW_ID],
            { timeout: 60_000 },
        );
    };
    const run = async (command) => {
        // The plugin adds its commands when its worker has started.
        await page.waitForFunction(
            (id) => window.app.commands.executeCommandById(id),
            command,
            { timeout: 60_000, polling: 250 },
        );
        await page.waitForSelector(UI.modal);
    };
    const settled = async () => {
        await page
            .waitForFunction(
                (loading) => !document.querySelector(loading),
                UI.loading,
                { timeout: 20_000 },
            )
            // Still loading is worth a picture too.
            .catch(() => {});
        // A phone's modal slides in.
        await sleep(800);
    };
    const close = async () => {
        while ((await page.locator(".modal-container").count()) > 0) {
            await page.keyboard.press("Escape");
            await sleep(400);
        }
    };
    const shoot = async (title, device, note = "") => {
        const file = `${String(shots.length + 1).padStart(2, "0")}-${slug(title)}-${device}${note && `-${slug(note)}`}.png`;
        await page.screenshot({ path: join(OUT, file) });
        shots.push({
            title,
            device,
            note,
            file,
            findings: await page.evaluate(check, {
                modal: UI.modal,
                touch: DEVICES[device].mobile ? TOUCH : 0,
            }),
        });
    };
    const dark = (on) =>
        page.evaluate((on) => {
            document.body.classList.toggle("theme-dark", on);
            document.body.classList.toggle("theme-light", !on);
        }, on);

    const before = await page.evaluate(() => ({
        mobile: localStorage.getItem("EmulateMobile") !== null,
        dark: document.body.classList.contains("theme-dark"),
    }));
    try {
        for (const name of names) {
            const device = DEVICES[name];
            console.log(name);
            await resize(device.size);
            await reload(device.mobile);
            await dark(false);

            const shootBoth = async (title) => {
                await shoot(title, name);
                if (!device.dark) return;
                await dark(true);
                // Colours fade from one theme to the other.
                await sleep(400);
                await shoot(title, name, "dark");
                await dark(false);
                await sleep(400);
            };

            await run(`${pluginId()}:open-activity-center`);
            const tabs = page.locator(UI.tab);
            for (let i = 0; i < (await tabs.count()); i++) {
                await tabs.nth(i).click();
                await settled();
                await shootBoth((await tabs.nth(i).textContent()).trim());
            }
            await close();

            await run(`${UI_REVIEW_ID}:conflicts-page`);
            await settled();
            await shootBoth("Made-up conflicts");
            await page.locator(UI.conflict).first().click();
            await settled();
            await shootBoth("One conflict");
            if (device.then) {
                await resize(DEVICES[device.then].size);
                await settled();
                await shoot("One conflict", name, `resized to ${device.then}`);
            }
            await close();
        }
    } finally {
        await cdp.send("Emulation.clearDeviceMetricsOverride");
        await reload(before.mobile);
        await dark(before.dark);
        await disconnect();
    }

    const index = join(OUT, "index.html");
    writeFileSync(index, html(shots));
    return {
        index,
        count: shots.length,
        findings: summary(shots),
    };
}

/** Each finding once, with the devices it was made on. */
function summary(shots) {
    const devices = new Map();
    for (const { device, findings } of shots) {
        for (const finding of findings) {
            const what = finding.replace(/ \(\d+×\d+\)$/, "");
            devices.set(what, (devices.get(what) ?? new Set()).add(device));
        }
    }
    return [...devices].map(([what, on]) => `${what}: ${[...on].join(", ")}`);
}

const slug = (text) =>
    text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

/** Runs in the page: what is wrong with the open modal, in words. */
function check({ modal: selector, touch }) {
    const modal = document.querySelector(selector);
    const frame = modal.getBoundingClientRect();
    const findings = new Set();
    const label = (el) =>
        `"${(el.textContent.trim() || el.getAttribute("aria-label") || el.className).slice(0, 40)}"`;
    // Cut off on purpose, with an ellipsis.
    const shortened = (el) =>
        el !== modal &&
        (getComputedStyle(el).textOverflow === "ellipsis" ||
            shortened(el.parentElement));
    for (const el of modal.querySelectorAll("*")) {
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        const style = getComputedStyle(el);
        if (
            /auto|scroll/.test(style.overflowX) &&
            el.scrollWidth > el.clientWidth + 1
        ) {
            findings.add(`${el.className || el.tagName} scrolls sideways`);
        }
        const text = [...el.childNodes].some(
            (node) => node.nodeType === 3 && node.textContent.trim(),
        );
        if (
            text &&
            !shortened(el) &&
            (box.left < frame.left - 1 || box.right > frame.right + 1)
        ) {
            findings.add(`${label(el)} goes past the edge`);
        }
        // Obsidian's own controls, and one inside a larger target, are fine.
        const target =
            el.matches("button, a, select, [role=button]") ||
            (style.cursor === "pointer" &&
                getComputedStyle(el.parentElement).cursor !== "pointer");
        if (
            touch > 0 &&
            target &&
            !el.closest(".modal-close-button, .modal-header-button") &&
            (box.height < touch - 0.5 || box.width < touch - 0.5)
        ) {
            findings.add(
                `${label(el)} is small to touch (${Math.round(box.width)}×${Math.round(box.height)})`,
            );
        }
    }
    return [...findings];
}

const escape = (text) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** One row per page, every device side by side at the same scale. */
function html(shots) {
    const titles = [...new Set(shots.map((shot) => shot.title))];
    const figure = ({ device, note, file, findings }) => {
        const size =
            DEVICES[/^resized to (.+)$/.exec(note)?.[1] ?? device].size;
        return `<figure style="width:${size[0] / 2}px">
<a href="${file}"><img src="${file}" width="${size[0] / 2}" height="${size[1] / 2}" alt=""></a>
<figcaption>${device}${note && `, ${note}`}</figcaption>
${findings.length > 0 ? `<details><summary>${findings.length} findings</summary><ul>${findings.map((f) => `<li>${escape(f)}</li>`).join("")}</ul></details>` : ""}
</figure>`;
    };
    return `<!doctype html>
<meta charset="utf-8">
<title>ZotFlow screenshots</title>
<style>
body { font: 14px system-ui; margin: 24px; background: #f3f3f3; color: #222; }
section { display: flex; gap: 24px; align-items: flex-start; overflow-x: auto; padding-bottom: 16px; }
figure { margin: 0; flex: none; }
img { display: block; border: 1px solid #ccc; border-radius: 6px; }
figcaption { margin-top: 6px; }
details { color: #a33; }
ul { padding-left: 18px; overflow-wrap: anywhere; }
</style>
<h1>Activity Center</h1>
<p>${new Date().toLocaleString("en-US")}. Half size; click for the full picture.</p>
${titles
    .map(
        (title) =>
            `<h2>${escape(title)}</h2>\n<section>\n${shots
                .filter((shot) => shot.title === title)
                .map(figure)
                .join("\n")}\n</section>`,
    )
    .join("\n")}
`;
}
