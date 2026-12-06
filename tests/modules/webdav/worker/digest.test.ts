import { describe, expect, test } from "vitest";

import {
    escapeQuoted,
    joinUrl,
    parseDigestChallenge,
    splitHeaderFields,
} from "modules/webdav/worker/digest";

describe("splitHeaderFields", () => {
    test("splits on commas outside quotes, escapes included", () => {
        expect(
            splitHeaderFields('a="x, y", b=1, c="q\\"uote, d", , e'),
        ).toEqual(['a="x, y"', "b=1", 'c="q\\"uote, d"', "e"]);
    });
});

describe("parseDigestChallenge", () => {
    test("takes the Digest challenge among others, unquoting values", () => {
        expect(
            parseDigestChallenge(
                'Basic realm="x", Digest realm="d\\"av", nonce="n", qop="auth-int, auth", opaque="o", stale=TRUE',
            ),
        ).toEqual({
            realm: 'd"av',
            nonce: "n",
            qop: "auth",
            opaque: "o",
            algorithm: "MD5",
            stale: true,
        });
    });

    test("MD5-sess without qop", () => {
        expect(
            parseDigestChallenge(
                'Digest realm="r", nonce="n", algorithm=md5-sess',
            ),
        ).toMatchObject({ algorithm: "MD5-sess", qop: null, opaque: null });
    });

    test("skips a challenge it cannot answer for a later one it can", () => {
        expect(
            parseDigestChallenge(
                'Digest realm="a", nonce="1", algorithm=SHA-256, Digest realm="b", nonce="2"',
            ),
        ).toMatchObject({ realm: "b", nonce: "2" });
    });

    test.each([
        ["no header", null],
        ["an empty header", ""],
        ["Basic only", 'Basic realm="x"'],
        ["SHA-256 only", 'Digest realm="r", nonce="n", algorithm=SHA-256'],
        ["qop without auth", 'Digest realm="r", nonce="n", qop="auth-int"'],
        ["no nonce", 'Digest realm="r"'],
        ["an empty realm", 'Digest realm="", nonce="n"'],
    ])("none for %s", (_name, header) => {
        expect(parseDigestChallenge(header)).toBeNull();
    });
});

describe("escapeQuoted", () => {
    test("escapes quotes and backslashes", () => {
        expect(escapeQuoted('a"b\\c')).toBe('a\\"b\\\\c');
    });
});

describe("joinUrl", () => {
    test.each([
        ["https://h/dav", "a.zip", "https://h/dav/a.zip"],
        ["https://h/dav/", "a.zip", "https://h/dav/a.zip"],
        ["https://h/dav", "//a.zip", "https://h/dav/a.zip"],
        ["https://h/dav", "", "https://h/dav/"],
    ])("%s + %s", (base, path, joined) => {
        expect(joinUrl(base, path)).toBe(joined);
    });
});
