/**
 * Every notice and confirmation in src/, read when the review is built
 * (scripts/ui-scan.mjs). What only a run knows is in braces: "Verified as
 * {username}." `places`: "modules/sync/main/notices.ts:27", from src/.
 */
declare module "virtual:ui-scan" {
    export const notices: {
        type: import("app/main/context").NoticeType;
        message: string;
        link?: import("app/main/context").NoticeLink;
        places: string[];
    }[];
    export const confirmations: (Required<
        import("ui-kit/confirm").ConfirmOptions
    > & { places: string[] })[];
}
