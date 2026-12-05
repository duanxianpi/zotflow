import { Notice, setIcon } from "obsidian";

import type { Notifier, NoticeType } from "app/main/context";

interface NoticeStyle {
    /** Milliseconds on screen; 0 stays until dismissed. */
    duration: number;
    /** Lucide icon, none for plain information. */
    icon?: string;
}

const STYLES: Record<NoticeType, NoticeStyle> = {
    info: { duration: 2000 },
    success: { duration: 2000, icon: "check-circle" },
    warning: { duration: 5000, icon: "alert-triangle" },
    error: { duration: 0, icon: "alert-octagon" },
};

/**
 * Obsidian notices with an icon and a colour per type. The only place that
 * creates a `Notice`; everything else calls `ctx.notify`.
 */
export class ObsidianNotifier implements Notifier {
    notify(type: NoticeType, message: string): void {
        const style = STYLES[type];
        const fragment = createFragment();
        const container = fragment.createDiv({
            cls: "zotflow-notice-container",
        });
        if (style.icon !== undefined) {
            const icon = container.createSpan({
                cls: ["zotflow-notice-icon", `zotflow-notice-icon-${type}`],
            });
            setIcon(icon, style.icon);
        }
        container.createSpan({ text: message, cls: "zotflow-notice-message" });
        new Notice(fragment, style.duration);
    }
}
