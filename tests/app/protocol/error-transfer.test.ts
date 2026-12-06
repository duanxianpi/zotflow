import * as Comlink from "comlink";
import { afterEach, describe, expect, it } from "vitest";

import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { installErrorTransfer } from "app/protocol/error-transfer";

const ports: MessagePort[] = [];
afterEach(() => {
    for (const port of ports.splice(0)) port.close();
});

/** Expose `api` on one end of a real MessageChannel, wrap the other. */
function connect<T>(api: T): Comlink.Remote<T> {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    Comlink.expose(api, port1);
    return Comlink.wrap<T>(port2);
}

async function failureOf(call: () => Promise<unknown>): Promise<unknown> {
    return call().then(
        () => {
            throw new Error("expected a rejection");
        },
        (e: unknown) => e,
    );
}

describe("installErrorTransfer over a real MessageChannel", () => {
    it("delivers a ZotFlowError as a ZotFlowError", async () => {
        installErrorTransfer();
        installErrorTransfer(); // a second install changes nothing
        const remote = connect({
            fail(): void {
                throw new ZotFlowError(
                    ZotFlowErrorCode.STALE_CONNECTION,
                    "Runtime",
                    "stale",
                    { serving: 3 },
                );
            },
        });

        const error = await failureOf(() => remote.fail());

        expect(error).toBeInstanceOf(ZotFlowError);
        expect(error).toMatchObject({
            code: ZotFlowErrorCode.STALE_CONNECTION,
            context: "Runtime",
            message: "stale",
            data: { serving: 3 },
        });
    });

    it("leaves other errors as Comlink sends them", async () => {
        installErrorTransfer();
        const remote = connect({
            fail(): void {
                throw new RangeError("plain");
            },
        });

        const error = await failureOf(() => remote.fail());

        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(ZotFlowError);
        expect((error as Error).message).toBe("plain");
    });

    it("falls back to a plain Error when the extra field is not ours", () => {
        installErrorTransfer();
        const handler = Comlink.transferHandlers.get("throw");
        const wire = (zotflow: unknown) => ({
            isError: true,
            value: { name: "Error", message: "odd", zotflow },
        });
        const thrown = (w: unknown) => {
            try {
                handler?.deserialize(w);
            } catch (e) {
                return e;
            }
            throw new Error("expected deserialize to throw");
        };

        expect(
            thrown(wire({ code: "NOPE", context: "x", message: "y" })),
        ).not.toBeInstanceOf(ZotFlowError);
        expect(thrown(wire({ code: "TIMEOUT" }))).not.toBeInstanceOf(
            ZotFlowError,
        );
        expect(
            thrown(wire({ code: "TIMEOUT", context: "Net", message: "late" })),
        ).toMatchObject({ code: ZotFlowErrorCode.TIMEOUT, context: "Net" });
    });
});
