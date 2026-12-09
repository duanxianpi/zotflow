/** A run of unchanged text shorter than this is shown whole. */
const FOLD_FROM = 280;
/** How much of it stays next to a change. */
const KEEP = 60;
/** How far from there a space is looked for, to cut between words. */
const REACH = 20;

/**
 * The two ends of a long run of unchanged text, so that the change next to
 * it stays in sight; undefined when it is short enough. The text before the
 * first change needs no beginning, the text after the last one no end.
 */
export function foldText(
    text: string,
    { first, last }: { first: boolean; last: boolean },
): { head: string; tail: string } | undefined {
    if (text.length < FOLD_FROM) return undefined;
    const space = text.slice(KEEP, KEEP + REACH).search(/\s/);
    const headEnd = whole(text, KEEP + Math.max(space, 0));
    const from = text.length - KEEP;
    const before = /\s\S*$/.exec(text.slice(from - REACH, from));
    const tailStart = whole(text, before ? from - REACH + before.index : from);
    return {
        head: first ? "" : text.slice(0, headEnd).trimEnd(),
        tail: last ? "" : text.slice(tailStart).trimStart(),
    };
}

/** `at`, moved so that it does not cut a character in two. */
function whole(text: string, at: number): number {
    return /[\uDC00-\uDFFF]/.test(text.charAt(at)) ? at + 1 : at;
}
