/**
 * The convert module's worker side: Zotero note HTML ↔ Markdown, annotation
 * comments, and the note-link and citation-span rewriting the note and
 * template code uses. See README.md for the rules.
 */
export { Converter } from "modules/convert/worker/convert";
export type { Html2MdOptions } from "modules/convert/worker/html-to-md";
export type { ConvertOptions } from "modules/convert/worker/md-to-html";
export { stripLeadingNoteMeta } from "modules/convert/worker/note-meta";
