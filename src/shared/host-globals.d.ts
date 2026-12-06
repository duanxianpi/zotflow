/**
 * Host functions that both runtimes have but plain ES2022 does not declare.
 * src/shared and every module's rules/ and contracts/ compile against
 * ES2022 alone (tsconfig.shared.json), so a global they may use is declared
 * here, with the signature the DOM and WebWorker libs give it.
 */

/** Deep copy by the structured clone algorithm (window and worker alike). */
declare function structuredClone<T = unknown>(
    value: T,
    options?: { transfer?: unknown[] },
): T;
