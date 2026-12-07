/** Every notice in src/, read when the review is built (scripts/ui-scan.mjs). */
declare module "virtual:notices" {
    const notices: {
        type: import("app/main/context").NoticeType;
        /** What only a run knows is in braces: "Verified as {username}." */
        message: string;
        link?: import("app/main/context").NoticeLink;
        /** "modules/sync/main/notices.ts:27", from src/. */
        places: string[];
    }[];
    export default notices;
}
