/**
 * Error Code Enum
 */
export enum ZotFlowErrorCode {
    NETWORK_ERROR = "NETWORK_ERROR",
    AUTH_INVALID = "AUTH_INVALID",
    CONFIG_MISSING = "CONFIG_MISSING",
    API_LIMIT = "API_LIMIT",
    RESOURCE_MISSING = "RESOURCE_MISSING",
    INVALID_ITEM = "INVALID_ITEM",
    ATTACHMENT_TOO_LARGE = "ATTACHMENT_TOO_LARGE",
    DB_WRITE_FAILED = "DB_WRITE_FAILED",
    DB_OPEN_FAILED = "DB_OPEN_FAILED",
    FILE_WRITE_FAILED = "FILE_WRITE_FAILED",
    FILE_OPEN_FAILED = "FILE_OPEN_FAILED",
    PARSE_ERROR = "PARSE_ERROR",
    TIMEOUT = "TIMEOUT",
    UNKNOWN = "UNKNOWN",
    TEMPLATE_RENDER_ERROR = "TEMPLATE_RENDER_ERROR",
    /** A call, result or event belongs to a Zotero connection that has since been replaced. */
    STALE_CONNECTION = "STALE_CONNECTION",
    /** The worker runtime was called before it started or after it stopped. */
    RUNTIME_NOT_READY = "RUNTIME_NOT_READY",
    /** A connection facade was called while no Zotero connection is open. */
    NOT_CONNECTED = "NOT_CONNECTED",
    /** Desktop Zotero answered from another database than the connection's (`Zotero-Server-ID`). */
    SERVER_MISMATCH = "SERVER_MISMATCH",
    /** A library's version on the server is lower than the one last synced. */
    SERVER_BEHIND = "SERVER_BEHIND",
}

/**
 * Best-effort human-readable text for a value caught by `catch`.
 *
 * A `catch` binding is `unknown`, and `throw` accepts anything — so reaching
 * straight for `.message` is only correct for the values that happen to be
 * `Error`s. For anything else this falls back to `String()`, which at least
 * prints the value instead of the word "undefined".
 */
export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Structured detail attached to an error. Every call site passes an object
 * literal — `{ api_key }`, `{ cause, path }` — and `wrap` spreads it, so this
 * is deliberately an object type rather than `unknown`.
 */
export type ErrorData = Record<string, unknown>;

/**
 * Error Object Interface
 */
export interface IZotFlowError {
    code: ZotFlowErrorCode;
    context: string;
    message: string;
    data?: ErrorData;
}

/**
 * ZotFlow Custom Error Class
 */
export class ZotFlowError extends Error implements IZotFlowError {
    public code: ZotFlowErrorCode;
    public context: string;
    public data?: ErrorData;

    constructor(
        code: ZotFlowErrorCode,
        context: string,
        message: string,
        data?: ErrorData,
    ) {
        super(message);
        this.name = "ZotFlowError";
        this.code = code;
        this.context = context;
        this.data = data;
    }

    /**
     * Static helper method: Determine if an arbitrary error object is a ZotFlowError
     */
    static isZotFlowError(error: unknown): error is IZotFlowError {
        if (typeof error !== "object" || error === null || !("code" in error)) {
            return false;
        }
        // Widened rather than asserted to `ZotFlowErrorCode`: the whole point
        // of the check is that we do not yet know the property is one.
        const codes: unknown[] = Object.values(ZotFlowErrorCode);
        return codes.includes(error.code);
    }

    /**
     * Wrap an arbitrary error into a ZotFlowError
     */
    static wrap(
        error: unknown,
        code: ZotFlowErrorCode,
        context: string,
        message: string,
        data?: ErrorData,
    ): ZotFlowError {
        if (error instanceof ZotFlowError) {
            return error;
        }

        const fullMessage = `${message}: ${errorMessage(error)}`;

        return new ZotFlowError(code, context, fullMessage, {
            cause: error,
            ...data,
        });
    }
}

/**
 * A ZotFlowError as it crosses a thread boundary. Comlink's default handler
 * keeps only `message`, `name` and `stack`, so without this the receiving
 * side could not tell one failure from another by `code`.
 */
export interface SerializedZotFlowError {
    code: ZotFlowErrorCode;
    context: string;
    message: string;
    data?: ErrorData;
    stack?: string;
}

/** Plain-data copy of a ZotFlowError; `data` is reduced to cloneable values. */
export function serializeZotFlowError(
    error: IZotFlowError & { stack?: string },
): SerializedZotFlowError {
    return {
        code: error.code,
        context: error.context,
        message: error.message,
        data:
            error.data === undefined
                ? undefined
                : (toCloneable(error.data, 0) as ErrorData),
        stack: error.stack,
    };
}

/** Rebuild a ZotFlowError on the receiving side, keeping the sender's stack. */
export function deserializeZotFlowError(
    serialized: SerializedZotFlowError,
): ZotFlowError {
    const error = new ZotFlowError(
        serialized.code,
        serialized.context,
        serialized.message,
        serialized.data,
    );
    if (serialized.stack !== undefined) error.stack = serialized.stack;
    return error;
}

const MAX_CLONE_DEPTH = 4;

/**
 * `details` of a log line as they can cross to the other thread: as they
 * are if a structured clone takes them, else with what it refuses as text.
 * Never throws.
 */
export function cloneableDetails(
    details: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
    if (details === undefined) return undefined;
    try {
        return structuredClone(details);
    } catch {
        // Something in it cannot be cloned.
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(details)) {
        try {
            out[key] = toCloneable(details[key], 0);
        } catch {
            // A getter or proxy that throws; the rest still goes.
        }
    }
    return out;
}

/**
 * `data` is free-form (`{ cause: error, path }`), and a structured clone
 * throws on functions, class instances with private state and cycles. Keep
 * what reads well in a log: primitives, arrays and plain objects to a few
 * levels; errors as their name and message; anything else as text.
 */
function toCloneable(value: unknown, depth: number): unknown {
    if (
        value === null ||
        value === undefined ||
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
    ) {
        return value;
    }
    if (value instanceof Error) {
        return ZotFlowError.isZotFlowError(value)
            ? serializeZotFlowError(value)
            : { name: value.name, message: value.message };
    }
    if (depth >= MAX_CLONE_DEPTH) return describeOpaque(value);
    if (Array.isArray(value)) {
        return value.map((entry) => toCloneable(entry, depth + 1));
    }
    if (Object.getPrototypeOf(value) === Object.prototype) {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            out[key] = toCloneable(entry, depth + 1);
        }
        return out;
    }
    return describeOpaque(value);
}

/** A short label for a value that is not copied as data. */
function describeOpaque(value: unknown): string {
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "symbol") return value.toString();
    if (typeof value === "function") return `[function ${value.name}]`;
    if (typeof value === "object" && value !== null) {
        const name = (value as { constructor?: { name?: unknown } }).constructor
            ?.name;
        return `[${typeof name === "string" ? name : "object"}]`;
    }
    return typeof value;
}
