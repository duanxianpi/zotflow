/**
 * HTTP Digest authentication (RFC 7616, MD5 and MD5-sess with qop=auth),
 * the parts that are plain string work: reading a server's challenge and
 * quoting values for the answer. The hashing is in webdav/worker.
 */

export type DigestAlgorithm = "MD5" | "MD5-sess";

/** A challenge this client can answer. */
export interface DigestChallenge {
    realm: string;
    nonce: string;
    qop: "auth" | null;
    opaque: string | null;
    algorithm: DigestAlgorithm;
    stale: boolean;
}

const TOKEN = "[!#$%&'*+.^_`|~\\w-]+";

/** Split an authentication header on commas outside quoted strings. */
export function splitHeaderFields(header: string): string[] {
    const fields: string[] = [];
    let start = 0;
    let quoted = false;
    let escaped = false;

    for (let index = 0; index < header.length; index++) {
        const character = header[index];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (quoted && character === "\\") {
            escaped = true;
            continue;
        }
        if (character === '"') {
            quoted = !quoted;
            continue;
        }
        if (!quoted && character === ",") {
            fields.push(header.slice(start, index).trim());
            start = index + 1;
        }
    }
    fields.push(header.slice(start).trim());
    return fields.filter(Boolean);
}

/** `name=value` and `name="quoted value"` fields, names lower-cased. */
export function parseParameters(fields: string[]): Map<string, string> {
    const parameters = new Map<string, string>();
    const pattern = new RegExp(
        `^(${TOKEN})\\s*=\\s*(?:"((?:\\\\.|[^"])*)"|(.+))$`,
    );
    for (const field of fields) {
        const match = pattern.exec(field);
        const name = match?.[1];
        const rawValue = match?.[2] ?? match?.[3];
        if (name === undefined || rawValue === undefined) continue;
        parameters.set(
            name.toLowerCase(),
            rawValue.replace(/\\(["\\])/g, "$1").trim(),
        );
    }
    return parameters;
}

/**
 * The first Digest challenge in a `WWW-Authenticate` header this client can
 * answer: MD5 or MD5-sess, without qop or offering qop=auth. `null` when
 * there is none (no header, Basic only, SHA-256 only).
 */
export function parseDigestChallenge(
    header: string | null,
): DigestChallenge | null {
    if (header === null || header === "") return null;

    const groups: string[][] = [];
    let current: string[] | null = null;
    const scheme = new RegExp(`^(${TOKEN})\\s+(.+)$`);
    for (const field of splitHeaderFields(header)) {
        const match = scheme.exec(field);
        if (match !== null) {
            if (current !== null) groups.push(current);
            current =
                match[1]?.toLowerCase() === "digest" ? [match[2] ?? ""] : null;
        } else if (current !== null) {
            current.push(field);
        }
    }
    if (current !== null) groups.push(current);

    for (const fields of groups) {
        const parameters = parseParameters(fields);
        const realm = parameters.get("realm");
        const nonce = parameters.get("nonce");
        if (!realm || !nonce) continue;

        const rawAlgorithm = parameters.get("algorithm")?.toLowerCase();
        let algorithm: DigestAlgorithm;
        if (rawAlgorithm === undefined || rawAlgorithm === "md5") {
            algorithm = "MD5";
        } else if (rawAlgorithm === "md5-sess") {
            algorithm = "MD5-sess";
        } else {
            continue;
        }

        const qopOptions = parameters
            .get("qop")
            ?.split(",")
            .map((option) => option.trim().toLowerCase());
        if (qopOptions !== undefined && !qopOptions.includes("auth")) continue;

        return {
            realm,
            nonce,
            qop: qopOptions === undefined ? null : "auth",
            opaque: parameters.get("opaque") ?? null,
            algorithm,
            stale: parameters.get("stale")?.toLowerCase() === "true",
        };
    }
    return null;
}

/** A value for a quoted-string in the answer. */
export function escapeQuoted(value: string): string {
    return value.replace(/["\\]/g, "\\$&");
}

/** `base` joined to `path` with exactly one slash between them. */
export function joinUrl(base: string, path: string): string {
    return `${base.endsWith("/") ? base : `${base}/`}${path.replace(/^\/+/, "")}`;
}
