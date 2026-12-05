import * as Comlink from "comlink";

import {
    ZotFlowError,
    ZotFlowErrorCode,
    deserializeZotFlowError,
    serializeZotFlowError,
} from "shared/error";

import type { SerializedZotFlowError } from "shared/error";

/** The wire shape of Comlink's built-in "throw" handler. */
interface ThrownWire {
    isError: boolean;
    value: unknown;
}

const INSTALLED = Symbol("zotflow.errorTransfer");

/**
 * Make a ZotFlowError thrown on one side of a Comlink channel arrive as a
 * ZotFlowError, `code` and `context` intact, on the other.
 *
 * Wraps Comlink's own "throw" handler rather than replacing it: its
 * `canHandle` recognises thrown values by a private marker. The wire stays
 * readable by an unpatched peer: the extra field rides inside the error
 * value Comlink already sends, and the default handler just copies it onto a
 * plain Error. Install on both sides; installing twice is harmless.
 */
export function installErrorTransfer(): void {
    const original = Comlink.transferHandlers.get("throw");
    if (original === undefined || INSTALLED in original) return;

    const handler = {
        [INSTALLED]: true,
        canHandle: (value: unknown): value is unknown =>
            original.canHandle(value),
        serialize(thrown: unknown): ReturnType<typeof original.serialize> {
            const [wire, transfer] = original.serialize(thrown);
            const error = (thrown as { value?: unknown }).value;
            if (
                error instanceof Error &&
                ZotFlowError.isZotFlowError(error) &&
                isThrownWire(wire) &&
                wire.isError
            ) {
                const value = wire.value as Record<string, unknown>;
                value.zotflow = serializeZotFlowError(error);
            }
            return [wire, transfer];
        },
        deserialize(wire: unknown): unknown {
            if (isThrownWire(wire) && wire.isError) {
                const zotflow = (wire.value as { zotflow?: unknown })
                    .zotflow;
                if (isSerializedZotFlowError(zotflow)) {
                    throw deserializeZotFlowError(zotflow);
                }
            }
            return original.deserialize(wire);
        },
    };
    Comlink.transferHandlers.set("throw", handler);
}

function isThrownWire(wire: unknown): wire is ThrownWire {
    return typeof wire === "object" && wire !== null && "isError" in wire;
}

const CODES: ReadonlySet<unknown> = new Set(Object.values(ZotFlowErrorCode));

/**
 * The peer is our own code, but a peer from another build (a plugin update
 * racing a worker still running) may send another shape: anything that is
 * not one falls back to Comlink's plain Error.
 */
function isSerializedZotFlowError(
    value: unknown,
): value is SerializedZotFlowError {
    if (typeof value !== "object" || value === null) return false;
    const v = value as Record<string, unknown>;
    return (
        CODES.has(v.code) &&
        typeof v.context === "string" &&
        typeof v.message === "string"
    );
}
