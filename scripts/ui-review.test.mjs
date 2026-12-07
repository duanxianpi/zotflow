import assert from "node:assert/strict";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { LOCAL_DIR, REPO_ROOT } from "./obsidian-harness.mjs";
import { bundleUiReview } from "./ui-review.mjs";
import { isUnknown, scanUi } from "./ui-scan.mjs";

const { notices, confirmations, dialogs } = scanUi(join(REPO_ROOT, "src"));

describe("the UI review of src/", () => {
    it("has every dialog: in DIALOGS, or in OPENED_ANY_TIME", () => {
        const listed = readFileSync(
            join(REPO_ROOT, "dev/ui-review/dialogs.ts"),
            "utf8",
        ).match(/"modules\/[^"]+\.tsx?"/g);
        assert.deepEqual(
            listed.map((path) => JSON.parse(path)).sort(),
            dialogs,
        );
    });

    it("can read the text of every notice", () => {
        assert.ok(notices.length > 0);
        // A text the scan cannot follow: give it as a string, a constant or
        // a function that returns one.
        assert.deepEqual(
            notices.filter((notice) => isUnknown(notice.message)),
            [],
        );
    });

    it("can read the texts of every confirmation", () => {
        assert.ok(confirmations.length > 0);
        // Give `confirmDialog` an object literal with its texts.
        assert.deepEqual(
            confirmations.filter((c) =>
                [c.title, c.message, c.action].some(isUnknown),
            ),
            [],
        );
    });

    it("builds", async () => {
        assert.match(await bundleUiReview(), /Why is this a conflict\?/);
    });
});

describe("scanUi", () => {
    // Inside the repository, so that "obsidian" resolves.
    mkdirSync(LOCAL_DIR, { recursive: true });
    const dir = mkdtempSync(join(LOCAL_DIR, "ui-scan-"));
    after(() => rmSync(dir, { recursive: true, force: true }));
    const scan = (code) => {
        writeFileSync(
            join(dir, "a.ts"),
            `type NoticeType = "info" | "success" | "warning" | "error";
            declare const n: { notify(type: NoticeType, message: string, link?: { text: string; href: string }): void };
            ${code}
            export {};`,
        );
        return scanUi(dir);
    };
    const texts = (code) =>
        scan(code).notices.map((notice) => `${notice.type}: ${notice.message}`);

    it("follows conditions, constants, labels and functions", () => {
        assert.deepEqual(
            texts(`
                declare const count: number, kind: "a" | "b", error: unknown;
                const DONE = "Done.";
                const LABELS = { a: "first", b: "second" };
                function failure(what: string) {
                    if (count > 1) return \`\${what} failed \${count} times.\`;
                    return what + " failed.";
                }
                n.notify("success", DONE);
                n.notify(count > 0 ? "info" : "error", "Ready.");
                n.notify("info", \`The \${LABELS[kind]} one.\`);
                n.notify("error", failure("Saving"));
                n.notify("error", \`No: \${String(error)}\`);`),
            [
                "success: Done.",
                "info: Ready.",
                "error: Ready.",
                "info: The first one.",
                "info: The second one.",
                "error: Saving failed {count} times.",
                "error: Saving failed.",
                "error: No: {error}",
            ],
        );
    });

    it("takes a parameter's values from the calls", () => {
        assert.deepEqual(
            texts(`
                function run(what: string) { n.notify("error", \`\${what} failed\`); }
                run("Opening");
                run("Closing");`),
            ["error: Opening failed", "error: Closing failed"],
        );
    });

    it("finds notices made as objects, once", () => {
        assert.deepEqual(
            texts(`
                interface Made { type: NoticeType; message: string }
                const made: Made[] = [{ type: "warning", message: "Careful." }];
                const other = { type: "warning", message: "No notice." };
                for (const m of made) n.notify(m.type, m.message);`),
            ["warning: Careful."],
        );
    });

    it("keeps links, and every place of a notice", () => {
        const { notices } = scan(`
            const PAGE = { text: "Keys", href: "https://example.com" };
            n.notify("info", "See:", PAGE);
            n.notify("info", "See:", PAGE);`);
        assert.equal(notices.length, 1);
        assert.deepEqual(notices[0].link, {
            text: "Keys",
            href: "https://example.com",
        });
        assert.equal(notices[0].places.length, 2);
    });

    it("shows a text it cannot follow as unknown", () => {
        const { notices } = scan(`
            declare const from: { somewhere: string };
            n.notify("info", from.somewhere);`);
        assert.deepEqual(
            notices.map((notice) => isUnknown(notice.message)),
            [true],
        );
    });

    it("finds confirmations where they are asked for", () => {
        mkdirSync(join(dir, "ui-kit"));
        writeFileSync(
            join(dir, "ui-kit/confirm.ts"),
            `import { ConfirmationModal } from "obsidian";
            export function confirmDialog(app: any, options: { title: string; message: string; action: string; destructive?: boolean }) {
                new ConfirmationModal(app).open();
            }`,
        );
        const { confirmations, dialogs } = scan(`
            import { confirmDialog } from "ui-kit/confirm";
            declare const app: any, name: string, rest: any;
            confirmDialog(app, { title: "Delete?", message: name ? \`\${name} goes.\` : "It goes.", action: "Delete", destructive: true });
            confirmDialog(app, rest);`);
        assert.deepEqual(
            confirmations.map(({ places: _, ...texts }) => texts),
            [
                {
                    title: "Delete?",
                    message: "{name} goes.",
                    action: "Delete",
                    destructive: true,
                },
                {
                    title: "{title}",
                    message: "{message}",
                    action: "{action}",
                    destructive: false,
                },
            ],
        );
        assert.deepEqual(dialogs, []);
    });

    it("finds dialogs of any kind, and no abstract class", () => {
        const of = (code) =>
            scan(
                `import { ConfirmationModal, Modal, SuggestModal } from "obsidian"; ${code}`,
            ).dialogs;
        assert.deepEqual(of("export class A extends Modal {}"), ["a.ts"]);
        assert.deepEqual(
            of("export const ask = (app: any) => new ConfirmationModal(app);"),
            ["a.ts"],
        );
        const base =
            "export abstract class Base extends SuggestModal<string> {}";
        assert.deepEqual(of(base), []);
        assert.deepEqual(of(`${base} export class B extends Base {}`), [
            "a.ts",
        ]);
    });
});
