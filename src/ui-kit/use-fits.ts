import { useCallback, useLayoutEffect, useState } from "react";

/**
 * Whether the element is at least `width` × `height` px, followed while it is
 * there. For a layout whose parts change with its size; what only moves is
 * for a container query. Undefined until measured, before the first paint.
 */
export function useFits(
    width: number,
    height = 0,
): [ref: (el: HTMLElement | null) => void, fits: boolean | undefined] {
    const [el, setEl] = useState<HTMLElement | null>(null);
    const [fits, setFits] = useState<boolean>();
    useLayoutEffect(() => {
        if (el === null) return;
        // With its scrollbar: else a layout that needs one could be too
        // narrow for itself, and the two would take turns.
        const measure = () =>
            setFits(el.offsetWidth >= width && el.offsetHeight >= height);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [el, width, height]);
    return [useCallback((next) => setEl(next), []), fits];
}
