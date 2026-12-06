/**
 * SHA-256 of an API key, hex: ties the account kept on this device to the
 * key it was verified with, without keeping the key outside SecretStorage.
 */
export async function hashApiKey(apiKey: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(apiKey),
    );
    return Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
    ).join("");
}
