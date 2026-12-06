/**
 * Host functions that both runtimes have but plain ES2022 does not declare.
 * src/common, src/app/shared and every module's shared/ compile against
 * ES2022 alone (tsconfig.shared.json), so a global they may use is declared
 * here, with the signature the DOM and WebWorker libs give it.
 */

/** Deep copy by the structured clone algorithm (window and worker alike). */
declare function structuredClone<T = unknown>(
    value: T,
    options?: { transfer?: unknown[] },
): T;

/** Timers (window and worker alike), as the DOM and WebWorker libs declare them. */
declare function setTimeout(
    handler: (...args: unknown[]) => void,
    timeout?: number,
): number;
declare function clearTimeout(id: number | undefined): void;

/** The parts of AbortSignal shared code uses; the runtimes' libs declare the rest. */
interface AbortSignal {
    readonly aborted: boolean;
    addEventListener(
        type: "abort",
        listener: () => void,
        options?: { once?: boolean },
    ): void;
    removeEventListener(type: "abort", listener: () => void): void;
}
